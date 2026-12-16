const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { authenticateToken } = require('../../middleware/auth');
const { requireStoreRoles, enforceBranchAccess, getSaudiTodayAndYesterday, getRole } = require('../../middleware/storeAuth');
const { recordActivityLog } = require('../activityLogs');
const { num, r3 } = require('./stockMath');
const { attachmentsOf } = require('./purchaseFiles');
const { PRIMARY_STORES_SQL, BUSINESS_DATE_SQL, NET_CHANGE_SQL, IS_STOCK_ADD_SQL, latestPricesSql, latestPrices, monthlyStock, periodStock, receivingEvents, itemStatement, lockInventory, setStock, writeHistory } = require('./stockLedger');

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
        si.consumption_unit,
        si.consumption_factor,
        si.last_purchase_price,
        -- the latest purchase price in this branch (no purchase here yet: the item's cost price)
        COALESCE(pr.unit_price, si.last_purchase_price, 0) as purchase_price,
        ROUND(GREATEST(inv.current_stock, 0) * COALESCE(pr.unit_price, si.last_purchase_price, 0), 2) as stock_value,
        -- the stock before the last day on which it changed
        inv.current_stock - COALESCE(lm.net, 0) as previous_stock,
        to_char(lm.day, 'YYYY-MM-DD') as last_movement_date,
        sc.name as category_name,
        sc.icon as category_icon,
        sl.name as store_name,
        sl.branch as store_branch,
        COALESCE(inv.current_stock <= inv.min_stock_level, FALSE) as is_low_stock,
        GREATEST(0, COALESCE(inv.min_stock_level - inv.current_stock, 0)) as replenishment_needed,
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
        -- received without a purchase: Stock Add Entries and older deliveries typed in a count
        COALESCE((
          SELECT SUM(sh.quantity_change) FROM store_stock_history sh
          WHERE sh.item_id = si.id AND sh.store_id = inv.store_id AND ${IS_STOCK_ADD_SQL}
        ), 0) + COALESCE((
          SELECT SUM(sei.manual_received) FROM store_stock_entry_items sei
          JOIN store_stock_entries se ON se.id = sei.entry_id
          WHERE sei.item_id = si.id AND se.store_id = inv.store_id AND sei.stock_applied = TRUE
        ), 0) as total_added,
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
      LEFT JOIN (${latestPricesSql()}) pr ON pr.store_id = inv.store_id AND pr.item_id = inv.item_id
      LEFT JOIN LATERAL (
        SELECT ${BUSINESS_DATE_SQL} AS day, SUM(${NET_CHANGE_SQL}) AS net FROM store_stock_history sh
        WHERE sh.store_id = inv.store_id AND sh.item_id = inv.item_id
        GROUP BY 1 HAVING SUM(${NET_CHANGE_SQL}) <> 0 ORDER BY 1 DESC LIMIT 1
      ) lm ON TRUE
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
        GREATEST(0, COALESCE(inv.min_stock_level - inv.current_stock, 0)) as replenishment_needed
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

// The active items of each branch store the user may see, with the figures of one period.
async function stockRows(req, access, figuresOf) {
  const { branch, vendor_id, category_id, search } = req.query;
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
             si.primary_unit, si.consumption_unit, si.consumption_factor, sc.name AS category_name, dv.name AS default_vendor_name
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
    const figures = await figuresOf(st.id, ids);
    const byItem = {};
    figures.forEach(f => { byItem[f.item_id] = f; });
    itemsRes.rows.forEach(it => {
      const f = byItem[it.item_id] || {
        opening_stock: 0, purchased: 0, available: 0, consumed: 0, consumed_value: 0, adjustment: 0, remaining: 0, min_stock_level: null
      };
      rows.push({ ...it, store_id: st.id, store_branch: st.branch, ...f, is_low_stock: f.min_stock_level !== null && f.remaining <= f.min_stock_level });
    });
  }
  return rows;
}

// -------------------------------------------------------------
// GET /api/store/inventory/summary?branch=&period=total|today|week|month|custom
//   week / month: the one containing `date` (default today); custom: from, to
// Per item: Opening, Received, Consumed (inside the period only), Adjustment, Remaining.
// Total also splits Received into the latest delivery and everything before it.
// -------------------------------------------------------------
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''))
  && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

const LEDGER_LIMIT = 500;

function periodRange({ period, date, from, to }, today) {
  const day = date || today;
  if (period === 'total') return { from: '0001-01-01', to: '9999-12-30' };
  if (period === 'today') return { from: today, to: today };
  if (period === 'custom') {
    if (!isDate(from) || !isDate(to)) return { error: 'Choose a start and an end date' };
    if (from > to) return { error: 'The start date is after the end date' };
    return { from, to };
  }
  if (!isDate(day)) return { error: 'Invalid date' };
  if (day > today) return { error: 'The period cannot be in the future' };
  const d = new Date(`${day}T00:00:00Z`);
  const iso = (x) => x.toISOString().slice(0, 10);
  if (period === 'week') {
    // Sunday to Saturday
    const start = new Date(d);
    start.setUTCDate(d.getUTCDate() - d.getUTCDay());
    const end = new Date(start);
    end.setUTCDate(start.getUTCDate() + 6);
    return { from: iso(start), to: iso(end) };
  }
  if (period === 'month') {
    return { from: `${day.slice(0, 7)}-01`, to: iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))) };
  }
  return { error: 'Unknown period' };
}

// -------------------------------------------------------------
// GET /api/store/inventory/transactions?branch=&type=&item_id=&search=&from=&to=&before=
// The audit trail: every stock movement exactly as it was recorded, newest first. Nothing in
// it is ever changed; an edit or a delete is a movement of its own.
// -------------------------------------------------------------
const TRANSACTION_GROUP_SQL = `(CASE
  WHEN sh.movement_type LIKE '%\\_DELETED' THEN 'deleted'
  WHEN sh.movement_type LIKE '%\\_EDIT' OR sh.movement_type = 'STOCK_COUNT_RECALC' THEN 'edited'
  WHEN sh.movement_type LIKE '%\\_RECEIPT' OR sh.movement_type = 'TRANSFER_IN' THEN 'receiving'
  WHEN sh.movement_type IN ('STOCK_COUNT', 'SHIFT_CONSUMPTION') AND ${NET_CHANGE_SQL} < 0 THEN 'consumption'
  ELSE 'adjustment' END)`;
const TRANSACTION_PAGE = 50;
const TRANSACTION_SQL = `
  SELECT sh.id, sh.item_id, si.name AS item_name, si.item_code, si.primary_unit AS unit, sl.branch, sh.store_id,
         sh.movement_type, ${TRANSACTION_GROUP_SQL} AS type_group, sh.reference_id, ${NET_CHANGE_SQL} AS change,
         sh.stock_before, sh.stock_after, sh.unit_price, sh.total_value, sh.reason, sh.performed_by_name, sh.created_at, sh.origin_id,
         to_char(${BUSINESS_DATE_SQL}, 'YYYY-MM-DD') AS stock_date
  FROM store_stock_history sh
  JOIN store_items si ON si.id = sh.item_id
  JOIN store_locations sl ON sl.id = sh.store_id`;
const transactionRow = (r) => ({
  ...r, change: r3(r.change), stock_before: r3(r.stock_before), stock_after: r3(r.stock_after),
  unit_price: num(r.unit_price), total_value: num(r.total_value)
});

router.get('/transactions', authenticateToken, requireStoreRoles(['admin', 'developer', 'management', 'management store', 'store man', 'data entry']), async (req, res) => {
  try {
    const { branch, type, item_id, search, from, to, before } = req.query;
    const access = await enforceBranchAccess(req, res, { branch });
    if (!access.ok) return;
    if ([from, to].some(d => d && !isDate(d))) return res.status(400).json({ error: 'Invalid date' });
    const params = [];
    const where = [];
    const add = (sql, value) => { params.push(value); where.push(sql.replace(/\?/g, `$${params.length}`)); };
    const createdDate = "(sh.created_at AT TIME ZONE 'Asia/Riyadh')::date";
    if (access.allowedBranches) add('sl.branch = ANY(?)', access.allowedBranches);
    if (branch && branch !== 'All') add('sl.branch = ?', branch);
    if (type && type !== 'all') add(`${TRANSACTION_GROUP_SQL} = ?`, type);
    if (Number.isFinite(parseInt(item_id, 10))) add('sh.item_id = ?', parseInt(item_id, 10));
    if (from) add(`${createdDate} >= ?`, from);
    if (to) add(`${createdDate} <= ?`, to);
    if (Number.isFinite(parseInt(before, 10))) add('sh.id < ?', parseInt(before, 10));
    if (search && search.trim()) {
      add(`(LOWER(si.name) LIKE ? OR LOWER(si.item_code) LIKE ? OR LOWER(COALESCE(si.arabic_name, '')) LIKE ?
        OR LOWER(COALESCE(sh.reference_id, '')) LIKE ? OR LOWER(COALESCE(sh.performed_by_name, '')) LIKE ?)`, `%${search.trim().toLowerCase()}%`);
    }
    const result = await pool.query(`
      ${TRANSACTION_SQL}
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY sh.id DESC LIMIT ${TRANSACTION_PAGE + 1}
    `, params);
    const rows = result.rows.slice(0, TRANSACTION_PAGE).map(transactionRow);
    res.json({ rows, has_more: result.rows.length > TRANSACTION_PAGE });
  } catch (err) {
    console.error('Error fetching stock transactions:', err);
    res.status(500).json({ error: 'Failed to fetch stock transactions' });
  }
});

// -------------------------------------------------------------
// GET /api/store/inventory/transactions/:id (one movement with the purchase or count behind it)
// -------------------------------------------------------------
const PURCHASE_ROLES = ['admin', 'developer', 'management', 'store man', 'data entry'];

router.get('/transactions/:id', authenticateToken, requireStoreRoles(['admin', 'developer', 'management', 'management store', 'store man', 'data entry']), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const found = Number.isFinite(id) ? (await pool.query(`${TRANSACTION_SQL} WHERE sh.id = $1`, [id])).rows[0] : null;
    if (!found) return res.status(404).json({ error: 'Record not found' });
    const access = await enforceBranchAccess(req, res, { branch: found.branch, store_id: found.store_id });
    if (!access.ok) return undefined;

    let purchase = null;
    let count = null;
    if (found.movement_type.startsWith('PURCHASE_')) {
      purchase = (await pool.query(`
        SELECT p.id, p.purchase_number, p.invoice_number, to_char(p.invoice_date, 'YYYY-MM-DD') AS invoice_date,
               p.total_amount, p.payment_method, p.payment_status, p.status,
               COALESCE(v.name, p.vendor_name, 'Deleted supplier') AS vendor_name
        FROM store_purchases p LEFT JOIN store_vendors v ON v.id = p.vendor_id
        WHERE p.store_id = $1 AND p.purchase_number = $2
      `, [found.store_id, found.reference_id])).rows[0] || null;
      // Only roles that can open a purchase see its invoice files
      if (purchase) purchase.attachments = PURCHASE_ROLES.includes(getRole(req)) ? await attachmentsOf(pool, purchase.id) : [];
    } else if (found.reference_id) {
      count = (await pool.query(`
        SELECT se.id, se.entry_number, to_char(se.entry_date, 'YYYY-MM-DD') AS entry_date, se.shift, se.status,
               sei.previous_stock, sei.received_stock, sei.in_hand_stock, sei.calculated_consumption, sei.surplus_stock
        FROM store_stock_entries se
        JOIN store_stock_entry_items sei ON sei.entry_id = se.id AND sei.item_id = $3
        WHERE se.store_id = $1 AND se.entry_number = $2
      `, [found.store_id, found.reference_id, found.item_id])).rows[0] || null;
    }
    // Later corrections of this receipt, or the receipt this row corrects
    const related = (await pool.query(`
      ${TRANSACTION_SQL} WHERE sh.store_id = $1 AND sh.item_id = $2 AND sh.id <> $3
        AND COALESCE(sh.origin_id, sh.id) = $4 ORDER BY sh.id ASC
    `, [found.store_id, found.item_id, id, found.origin_id || id])).rows.map(transactionRow);
    return res.json({ record: transactionRow(found), purchase, count, related });
  } catch (err) {
    console.error('Error fetching stock transaction:', err);
    return res.status(500).json({ error: 'Failed to fetch the record' });
  }
});

// Total: the latest delivery apart from everything received before it
function withLatestReceipt(figures, receipts) {
  const latest = (receipts[figures.item_id] || []).at(-1)?.quantity || 0;
  return { ...figures, new_receiving: latest, previous_receiving: r3(figures.purchased - latest) };
}

router.get('/summary', authenticateToken, requireStoreRoles(['admin', 'developer', 'management', 'management store', 'store man', 'data entry']), async (req, res) => {
  try {
    const access = await enforceBranchAccess(req, res, { branch: req.query.branch });
    if (!access.ok) return;
    const period = String(req.query.period || 'total');
    const { today } = getSaudiTodayAndYesterday();
    const range = periodRange({ ...req.query, period }, today);
    if (range.error) return res.status(400).json({ error: range.error });

    const isTotal = period === 'total';
    const rows = await stockRows(req, access, async (storeId, itemIds) => {
      const figures = await periodStock(pool, { storeId, from: range.from, to: range.to, itemIds });
      if (!isTotal) return figures;
      const receipts = await receivingEvents(pool, { storeId, itemIds });
      return figures.map(f => withLatestReceipt(f, receipts));
    });
    res.json({ period, today, from: isTotal ? null : range.from, to: isTotal ? null : range.to, rows });
  } catch (err) {
    console.error('Error fetching stock summary:', err);
    res.status(500).json({ error: 'Failed to fetch stock summary' });
  }
});

// -------------------------------------------------------------
// GET /api/store/inventory/monthly?branch=Branch 1&month=YYYY-MM
// Month-wise stock per item: Opening (previous month's Remaining, carried forward),
// Purchased, Available, Consumed (this month only), Adjustment and Remaining.
// -------------------------------------------------------------
router.get('/monthly', authenticateToken, requireStoreRoles(['admin', 'developer', 'management', 'management store', 'store man', 'data entry']), async (req, res) => {
  try {
    const { branch } = req.query;
    const access = await enforceBranchAccess(req, res, { branch });
    if (!access.ok) return;

    const nowMonthRes = await pool.query("SELECT to_char((NOW() AT TIME ZONE 'Asia/Riyadh')::date, 'YYYY-MM') AS m");
    const currentMonth = nowMonthRes.rows[0].m;
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.month || '')) ? req.query.month : currentMonth;
    if (month > currentMonth) {
      return res.status(400).json({ error: 'Month cannot be in the future' });
    }

    const rows = await stockRows(req, access, (storeId, itemIds) => monthlyStock(pool, { storeId, month, itemIds }));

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
// GET /api/store/inventory/version (changes whenever any stock or item changes)
// Open screens poll this small value and reload their quantities when it moves.
// -------------------------------------------------------------
router.get('/version', async (req, res) => {
  try {
    const r = await pool.query(`
      SELECT (SELECT COALESCE(MAX(id), 0) FROM store_stock_history) || '-' ||
             (SELECT COUNT(*) || '.' || COALESCE(MAX(id), 0) FROM store_items WHERE status = 'Active') || '-' ||
             (SELECT COALESCE(EXTRACT(EPOCH FROM MAX(updated_at)), 0) FROM store_stock_entries) || '-' ||
             (SELECT COALESCE(EXTRACT(EPOCH FROM MAX(updated_at)), 0) FROM store_items) || '-' || $1::text AS version
    `, [getSaudiTodayAndYesterday().today]); // item settings such as stock levels, and a new day, count too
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
// GET /api/store/inventory/:itemId/ledger?store_id=&period=total|today|week|month|custom&date=&from=&to=
// Every movement of one item in the period (by the date it counts for), newest first, with the
// period's Opening / Received / Consumed / Adjustment / Remaining and the months that have any.
// -------------------------------------------------------------
router.get('/:itemId/ledger', requireStoreRoles(['admin', 'developer', 'management', 'management store', 'store man', 'data entry']), async (req, res) => {
  const itemId = parseInt(req.params.itemId, 10);
  const storeId = parseInt(req.query.store_id, 10);
  const { today } = getSaudiTodayAndYesterday();
  const currentMonth = today.slice(0, 7);
  const period = String(req.query.period || 'month');
  if (!Number.isFinite(itemId) || !Number.isFinite(storeId)) return res.status(400).json({ error: 'Item and store are required' });
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? `${req.query.month}-01` : undefined;
  const range = periodRange({ ...req.query, period, date: req.query.date || month }, today);
  if (range.error) return res.status(400).json({ error: range.error });
  const isTotal = period === 'total';
  try {
    const access = await enforceBranchAccess(req, res, { store_id: storeId });
    if (!access.ok) return undefined;
    const item = (await pool.query(`
      SELECT si.id AS item_id, si.name AS item_name, si.item_code, si.primary_unit, si.last_purchase_price, sc.name AS category_name,
             sl.id AS store_id, sl.branch AS store_branch
      FROM store_items si LEFT JOIN store_categories sc ON sc.id = si.category_id JOIN store_locations sl ON sl.id = $2
      WHERE si.id = $1
    `, [itemId, storeId])).rows[0];
    if (!item) return res.status(404).json({ error: 'Item not found' });
    item.last_purchase_price = (await latestPrices(pool, storeId, itemId))[itemId] ?? item.last_purchase_price;
    const rows = (await pool.query(`
      ${TRANSACTION_SQL}
      WHERE sh.item_id = $1 AND sh.store_id = $2 AND ${BUSINESS_DATE_SQL} BETWEEN $3::date AND $4::date
      ORDER BY ${BUSINESS_DATE_SQL} DESC, sh.id DESC LIMIT ${LEDGER_LIMIT + 1}
    `, [itemId, storeId, range.from, range.to])).rows.map(transactionRow);
    const months = (await pool.query(`
      SELECT DISTINCT to_char(${BUSINESS_DATE_SQL}, 'YYYY-MM') AS m FROM store_stock_history sh
      WHERE sh.item_id = $1 AND sh.store_id = $2 ORDER BY 1 DESC
    `, [itemId, storeId])).rows.map(r => r.m);
    const [figures] = await periodStock(pool, { storeId, from: range.from, to: range.to, itemIds: [itemId] });
    let summary = figures ? { ...item, ...figures } : null;
    if (summary && isTotal) summary = withLatestReceipt(summary, await receivingEvents(pool, { storeId, itemIds: [itemId] }));
    return res.json({
      item, period, month: period === 'month' ? range.from.slice(0, 7) : null, today, from: isTotal ? null : range.from, to: isTotal ? null : range.to, current_month: currentMonth, months,
      summary, rows: rows.slice(0, LEDGER_LIMIT), has_more: rows.length > LEDGER_LIMIT
    });
  } catch (err) {
    console.error('Error fetching item ledger:', err);
    return res.status(500).json({ error: 'Failed to fetch item history' });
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
