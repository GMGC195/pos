const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { authenticateToken } = require('../../middleware/auth');
const { requireStoreRoles, enforceBranchAccess, getSaudiTodayAndYesterday } = require('../../middleware/storeAuth');
const { recordActivityLog } = require('../activityLogs');
const { r3 } = require('./stockMath');
const { PRIMARY_STORES_SQL, monthlyStock, itemStatement, lockInventory, setStock, writeHistory } = require('./stockLedger');

// Branch 1/2/3 rows come only from each branch's own store (the one Stock Entry and
// Purchases post to); other locations labelled with the same branch are left out.
const PRIMARY_STORE_FILTER = `(sl.branch NOT IN ('Branch 1', 'Branch 2', 'Branch 3') OR inv.store_id IN (SELECT id FROM (${PRIMARY_STORES_SQL}) ps))`;

// -------------------------------------------------------------
// GET /api/store/inventory (List stock levels per location)
// -------------------------------------------------------------
router.get('/', authenticateToken, requireStoreRoles(['admin', 'developer', 'management', 'management store', 'store man', 'data entry']), async (req, res) => {
  try {
    const { store_id, branch, category_id, search, low_stock_only, vendor_id } = req.query;
    const access = await enforceBranchAccess(req, res, { branch, store_id });
    if (!access.ok) return;

    let query = `
      SELECT 
        inv.*,
        si.name as item_name,
        si.arabic_name,
        si.item_code,
        si.primary_unit,
        si.last_purchase_price,
        sc.name as category_name,
        sc.icon as category_icon,
        sl.name as store_name,
        sl.branch as store_branch,
        (inv.current_stock <= inv.min_stock_level) as is_low_stock,
        GREATEST(0, inv.min_stock_level - inv.current_stock) as replenishment_needed,
        si.urdu_name,
        si.default_vendor_id,
        dv.name as default_vendor_name,
        COALESCE(
          (SELECT json_agg(DISTINCT v2.name) FROM store_vendor_items vi2
             JOIN store_vendors v2 ON v2.id = vi2.vendor_id WHERE vi2.item_id = si.id),
          '[]'::json
        ) as vendor_names,
        -- Everything received into this store (purchases), for Stock History
        COALESCE((
          SELECT SUM(pi.quantity) FROM store_purchase_items pi
          JOIN store_purchases p ON p.id = pi.purchase_id
          WHERE pi.item_id = si.id AND p.store_id = inv.store_id AND p.status = 'Received'
        ), 0) as total_purchased,
        COALESCE((
          SELECT SUM(pi.quantity) FROM store_purchase_items pi
          JOIN store_purchases p ON p.id = pi.purchase_id
          WHERE pi.item_id = si.id AND p.store_id = inv.store_id AND p.status = 'Received'
            AND ($VENDOR::int IS NULL OR p.vendor_id = $VENDOR::int)
        ), 0) as vendor_purchased,
        COALESCE((
          SELECT SUM(sei.calculated_consumption) FROM store_stock_entry_items sei
          JOIN store_stock_entries se ON se.id = sei.entry_id
          WHERE sei.item_id = si.id AND se.store_id = inv.store_id AND sei.stock_applied = TRUE
        ), 0) as total_consumed
      FROM store_inventory inv
      JOIN store_items si ON inv.item_id = si.id
      JOIN store_locations sl ON inv.store_id = sl.id
      LEFT JOIN store_categories sc ON si.category_id = sc.id
      LEFT JOIN store_vendors dv ON dv.id = si.default_vendor_id
      WHERE si.status = 'Active'
        -- an item is listed only in the branches it is assigned to
        AND (sl.branch NOT IN ('Branch 1', 'Branch 2', 'Branch 3') OR si.branches ? sl.branch)
        AND ${PRIMARY_STORE_FILTER}
    `;
    const vendorFilter = vendor_id && vendor_id !== 'All' ? parseInt(vendor_id, 10) : null;
    const params = [Number.isFinite(vendorFilter) ? vendorFilter : null];
    query = query.replace(/\$VENDOR/g, '$1');

    if (params[0] !== null) {
      // Items of this vendor: its default vendor, a linked supplier, or bought from it
      query += ` AND (si.default_vendor_id = $1
        OR EXISTS (SELECT 1 FROM store_vendor_items vi WHERE vi.item_id = si.id AND vi.vendor_id = $1)
        OR EXISTS (SELECT 1 FROM store_purchase_items pi JOIN store_purchases p ON p.id = pi.purchase_id
                   WHERE pi.item_id = si.id AND p.vendor_id = $1 AND p.store_id = inv.store_id))`;
    }

    if (access.allowedBranches) {
      params.push(access.allowedBranches);
      query += ` AND sl.branch = ANY($${params.length})`;
    }

    if (store_id && store_id !== 'All') {
      params.push(parseInt(store_id, 10));
      query += ` AND inv.store_id = $${params.length}`;
    }

    if (branch && branch !== 'All') {
      params.push(branch);
      query += ` AND sl.branch = $${params.length}`;
    }

    if (category_id && category_id !== 'All') {
      params.push(parseInt(category_id, 10));
      query += ` AND si.category_id = $${params.length}`;
    }

    if (search && search.trim()) {
      params.push(`%${search.trim().toLowerCase()}%`);
      query += ` AND (LOWER(si.name) LIKE $${params.length} OR LOWER(si.item_code) LIKE $${params.length} OR LOWER(COALESCE(si.arabic_name, '')) LIKE $${params.length})`;
    }

    if (low_stock_only === 'true') {
      query += ` AND inv.current_stock <= inv.min_stock_level`;
    }

    query += ' ORDER BY sl.branch ASC, sc.sort_order ASC, si.name ASC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching store inventory:', err);
    res.status(500).json({ error: 'Failed to fetch inventory' });
  }
});

// -------------------------------------------------------------
// GET /api/store/inventory/alerts (Low-stock items requiring reorder)
// -------------------------------------------------------------
router.get('/alerts', authenticateToken, requireStoreRoles(['admin', 'developer', 'management', 'management store', 'store man', 'data entry']), async (req, res) => {
  try {
    const { branch } = req.query;
    const access = await enforceBranchAccess(req, res, { branch });
    if (!access.ok) return;

    let query = `
      SELECT 
        inv.*,
        si.name as item_name,
        si.arabic_name,
        si.item_code,
        si.primary_unit,
        si.reorder_quantity,
        si.last_purchase_price,
        sl.name as store_name,
        sl.branch as store_branch,
        sc.name as category_name,
        GREATEST(0, inv.min_stock_level - inv.current_stock) as replenishment_needed
      FROM store_inventory inv
      JOIN store_items si ON inv.item_id = si.id
      JOIN store_locations sl ON inv.store_id = sl.id
      LEFT JOIN store_categories sc ON si.category_id = sc.id
      WHERE si.status = 'Active' AND inv.current_stock <= inv.min_stock_level
        AND ${PRIMARY_STORE_FILTER}
    `;
    const params = [];

    if (access.allowedBranches) {
      params.push(access.allowedBranches);
      query += ` AND sl.branch = ANY($${params.length})`;
    }

    if (branch && branch !== 'All') {
      params.push(branch);
      query += ` AND sl.branch = $${params.length}`;
    }

    query += ' ORDER BY replenishment_needed DESC, sl.branch ASC, si.name ASC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching inventory alerts:', err);
    res.status(500).json({ error: 'Failed to fetch alerts' });
  }
});

// -------------------------------------------------------------
// GET /api/store/inventory/monthly?branch=Branch 1&month=YYYY-MM
// Month-wise stock per item: Opening (previous month's Remaining, carried forward),
// Purchased, Available, Consumed (this month only), Adjustment and Remaining.
// -------------------------------------------------------------
router.get('/monthly', authenticateToken, requireStoreRoles(['admin', 'developer', 'management', 'management store', 'store man', 'data entry']), async (req, res) => {
  try {
    const { branch, vendor_id, category_id, search } = req.query;
    const access = await enforceBranchAccess(req, res, { branch });
    if (!access.ok) return;

    const nowMonthRes = await pool.query("SELECT to_char((NOW() AT TIME ZONE 'Asia/Riyadh')::date, 'YYYY-MM') AS m");
    const currentMonth = nowMonthRes.rows[0].m;
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.month || '')) ? req.query.month : currentMonth;
    if (month > currentMonth) {
      return res.status(400).json({ error: 'Month cannot be in the future' });
    }

    const storesRes = await pool.query(PRIMARY_STORES_SQL);
    let stores = storesRes.rows;
    if (branch && branch !== 'All') stores = stores.filter(st => st.branch === branch);
    if (access.allowedBranches) stores = stores.filter(st => access.allowedBranches.includes(st.branch));

    const vendorId = vendor_id && vendor_id !== 'All' ? parseInt(vendor_id, 10) : null;
    const catId = category_id && category_id !== 'All' ? parseInt(category_id, 10) : null;
    const term = search && search.trim() ? `%${search.trim().toLowerCase()}%` : null;

    const rows = [];
    for (const st of stores) {
      const itemsRes = await pool.query(`
        SELECT si.id AS item_id, si.name AS item_name, si.item_code, si.arabic_name, si.urdu_name,
               si.primary_unit, sc.name AS category_name, dv.name AS default_vendor_name
        FROM store_items si
        LEFT JOIN store_categories sc ON sc.id = si.category_id
        LEFT JOIN store_vendors dv ON dv.id = si.default_vendor_id
        WHERE si.status = 'Active' AND si.branches ? $1
          AND ($2::int IS NULL OR si.category_id = $2)
          AND ($3::int IS NULL OR si.default_vendor_id = $3
               OR EXISTS (SELECT 1 FROM store_vendor_items vi WHERE vi.item_id = si.id AND vi.vendor_id = $3))
          AND ($4::text IS NULL OR LOWER(si.name) LIKE $4 OR LOWER(si.item_code) LIKE $4
               OR LOWER(COALESCE(si.arabic_name, '')) LIKE $4 OR LOWER(COALESCE(si.urdu_name, '')) LIKE $4)
        ORDER BY sc.sort_order ASC NULLS LAST, si.name ASC
      `, [st.branch, Number.isFinite(catId) ? catId : null, Number.isFinite(vendorId) ? vendorId : null, term]);
      if (itemsRes.rows.length === 0) continue;

      const ids = itemsRes.rows.map(r => r.item_id);
      const figures = await monthlyStock(pool, { storeId: st.id, month, itemIds: ids });
      const byItem = {};
      figures.forEach(f => { byItem[f.item_id] = f; });
      itemsRes.rows.forEach(it => {
        const f = byItem[it.item_id] || {
          opening_stock: 0, purchased: 0, available: 0, consumed: 0, consumed_value: 0, adjustment: 0, remaining: 0, min_stock_level: 0
        };
        rows.push({ ...it, store_id: st.id, store_branch: st.branch, ...f, is_low_stock: f.remaining <= f.min_stock_level });
      });
    }

    // Months with stock activity, oldest first, up to the current month
    const monthsRes = await pool.query(`
      SELECT to_char(gs, 'YYYY-MM') AS m
      FROM generate_series(
        date_trunc('month', COALESCE(
          (SELECT MIN(COALESCE(business_date, (created_at AT TIME ZONE 'Asia/Riyadh')::date)) FROM store_stock_history),
          (NOW() AT TIME ZONE 'Asia/Riyadh')::date)),
        date_trunc('month', (NOW() AT TIME ZONE 'Asia/Riyadh')::date),
        INTERVAL '1 month') gs
      ORDER BY 1 DESC
    `);

    res.json({ month, current_month: currentMonth, months: monthsRes.rows.map(r => r.m), rows });
  } catch (err) {
    console.error('Error fetching monthly stock:', err);
    res.status(500).json({ error: 'Failed to fetch monthly stock' });
  }
});

// -------------------------------------------------------------
// POST /api/store/inventory/adjust (Manual Stock Adjustment with Audit Reason)
// -------------------------------------------------------------
router.post('/adjust', authenticateToken, requireStoreRoles(['admin', 'developer']), async (req, res) => {
  const { store_id, item_id, adjusted_quantity, reason, notes } = req.body;

  if (!store_id || !item_id || adjusted_quantity === undefined) {
    return res.status(400).json({ error: 'Store ID, Item ID, and new adjusted quantity are required' });
  }

  if (!reason || !reason.trim()) {
    return res.status(400).json({ error: 'A mandatory reason is required for manual stock adjustments (e.g. Spoilage, Damage, Physical Audit).' });
  }

  const targetQty = Math.max(0, r3(adjusted_quantity));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const stockBefore = await lockInventory(client, store_id, item_id);
    await setStock(client, store_id, item_id, targetQty);
    const qtyDiff = r3(targetQty - stockBefore);
    const userName = req.user?.username || req.user?.name || 'Store Manager';

    // Record audit movement
    await writeHistory(client, {
      storeId: store_id, itemId: item_id, type: 'MANUAL_ADJUSTMENT', reference: `ADJ-${Date.now().toString().slice(-6)}`,
      change: qtyDiff, before: stockBefore, after: targetQty, userName,
      reason: `${reason.trim()} ${notes ? '(' + notes.trim() + ')' : ''}`.trim(),
      businessDate: getSaudiTodayAndYesterday().today
    });

    await recordActivityLog(client, {
      module: 'Store',
      action: 'STOCK_ADJUSTMENT',
      entity_id: item_id,
      entity_name: `Store #${store_id} Item #${item_id}`,
      description: `Adjusted stock from ${stockBefore} to ${targetQty} (${qtyDiff >= 0 ? '+' : ''}${qtyDiff})`,
      reason: reason.trim(),
      old_data: { current_stock: stockBefore },
      new_data: { current_stock: targetQty },
      performed_by: userName,
      branch: 'All'
    });

    await client.query('COMMIT');
    res.json({
      success: true,
      message: 'Stock adjusted successfully.',
      stock_before: stockBefore,
      current_stock: targetQty,
      difference: qtyDiff
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error adjusting inventory:', err);
    res.status(500).json({ error: 'Failed to adjust inventory: ' + err.message });
  } finally {
    client.release();
  }
});

// -------------------------------------------------------------
// GET /api/store/inventory/version (changes whenever any stock changes)
// Open screens poll this small value and reload their quantities when it moves.
// -------------------------------------------------------------
router.get('/version', async (req, res) => {
  try {
    const r = await pool.query(`
      SELECT (SELECT COALESCE(MAX(id), 0) FROM store_stock_history) || '-' ||
             (SELECT COALESCE(EXTRACT(EPOCH FROM MAX(updated_at)), 0) FROM store_stock_entries) AS version
    `);
    res.json({ version: r.rows[0].version });
  } catch (err) {
    console.error('Error fetching stock version:', err);
    res.status(500).json({ error: 'Failed to fetch stock version' });
  }
});

// -------------------------------------------------------------
// GET /api/store/inventory/:itemId/statement?store_id= (Item history with running balance)
// -------------------------------------------------------------
router.get('/:itemId/statement', requireStoreRoles(['admin', 'developer', 'management', 'management store', 'store man', 'data entry']), async (req, res) => {
  const itemId = parseInt(req.params.itemId, 10);
  const storeId = parseInt(req.query.store_id, 10);
  if (!Number.isFinite(itemId) || !Number.isFinite(storeId)) {
    return res.status(400).json({ error: 'Item and store are required' });
  }
  try {
    const access = await enforceBranchAccess(req, res, { store_id: storeId });
    if (!access.ok) return;
    res.json(await itemStatement(pool, { storeId, itemId }));
  } catch (err) {
    console.error('Error fetching item statement:', err);
    res.status(500).json({ error: 'Failed to fetch item history' });
  }
});

// -------------------------------------------------------------
// GET /api/store/inventory/:itemId/history (Item movement audit trail)
// -------------------------------------------------------------
router.get('/:itemId/history', authenticateToken, requireStoreRoles(['admin', 'developer', 'management', 'management store', 'store man', 'data entry']), async (req, res) => {
  const { itemId } = req.params;
  const { store_id } = req.query;

  try {
    const access = await enforceBranchAccess(req, res, { store_id });
    if (!access.ok) return;

    let query = `
      SELECT sh.*, sl.name as store_name, sl.branch as store_branch
      FROM store_stock_history sh
      JOIN store_locations sl ON sh.store_id = sl.id
      WHERE sh.item_id = $1`;
    const params = [itemId];
    if (access.allowedBranches) {
      params.push(access.allowedBranches);
      query += ` AND sl.branch = ANY($${params.length})`;
    }
    if (store_id && store_id !== 'All') {
      params.push(parseInt(store_id, 10));
      query += ` AND sh.store_id = $${params.length}`;
    }
    query += ' ORDER BY sh.created_at DESC LIMIT 100';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching item stock history:', err);
    res.status(500).json({ error: 'Failed to fetch item history' });
  }
});

module.exports = router;
