const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { authenticateToken, isAdmin } = require('../../middleware/auth');
const { requireStoreRoles, parseBranchList, branchListCondition } = require('../../middleware/storeAuth');

const cleanName = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const cleanIdList = (raw) => (Array.isArray(raw) ? Array.from(new Set(raw.map(v => parseInt(v, 10)).filter(v => !isNaN(v)))) : null);

// The item's supplier must serve at least one of the item's branches.
async function checkVendorForBranches(db, vendorId, branches) {
  const r = await db.query('SELECT name, status, branches FROM store_vendors WHERE id = $1', [vendorId]);
  if (r.rows.length === 0) return 'Selected vendor was not found.';
  const vb = Array.isArray(r.rows[0].branches) ? r.rows[0].branches : [];
  if (!branches.some(b => vb.includes(b))) {
    return `Vendor '${r.rows[0].name}' is not assigned to any of this item's branches (${branches.join(', ')}).`;
  }
  return null;
}

// Replace the item's POS menu item links (menu_item_ids = the menu items that use it).
async function saveMenuItemLinks(db, itemId, menuItemIds) {
  await db.query('DELETE FROM store_item_menu_items WHERE store_item_id = $1', [itemId]);
  if (menuItemIds.length > 0) {
    await db.query(
      `INSERT INTO store_item_menu_items (store_item_id, menu_item_id)
       SELECT $1, i.id FROM items i WHERE i.id = ANY($2::int[])
       ON CONFLICT (store_item_id, menu_item_id) DO NOTHING`,
      [itemId, menuItemIds]
    );
  }
}

// -------------------------------------------------------------
// GET /api/store/items/menu-items (POS menu items that a store item can be linked to)
// -------------------------------------------------------------
router.get('/menu-items', authenticateToken, async (req, res) => {
  try {
    const r = await pool.query(`
      SELECT i.id, i.name, i.short_code, i.status, c.name AS category_name
      FROM items i
      LEFT JOIN categories c ON c.id = i.category_id
      WHERE COALESCE(i.status, 'Active') = 'Active'
      ORDER BY c.name NULLS LAST, i.name
    `);
    res.json(r.rows);
  } catch (err) {
    console.error('Error fetching menu items for store items:', err);
    res.status(500).json({ error: 'Failed to fetch menu items' });
  }
});

// Helper to generate next item code (e.g. STR-1001, STR-1002...)
async function generateItemCode(client) {
  const queryFn = client ? client.query.bind(client) : pool.query.bind(pool);
  const res = await queryFn(`
    SELECT item_code FROM store_items 
    WHERE item_code ~ '^STR-[0-9]+$'
    ORDER BY CAST(SUBSTRING(item_code FROM 5) AS INTEGER) DESC 
    LIMIT 1
  `);
  if (res.rows.length === 0) {
    return 'STR-1001';
  }
  const lastNum = parseInt(res.rows[0].item_code.split('-')[1], 10);
  return `STR-${lastNum + 1}`;
}

// -------------------------------------------------------------
// GET /api/store/items (List with search, category & vendor info)
// -------------------------------------------------------------
router.get('/', authenticateToken, async (req, res) => {
  try {
    const { category_id, search, status, vendor_id, branch } = req.query;
    let query = `
      SELECT 
        si.*,
        sc.name as category_name,
        sc.icon as category_icon,
        sv.name as default_vendor_name,
        sv.phone as default_vendor_phone,
        COALESCE(
          (SELECT json_agg(DISTINCT vi.vendor_id) FROM store_vendor_items vi WHERE vi.item_id = si.id),
          '[]'::json
        ) as vendor_ids,
        COALESCE(
          (SELECT json_agg(DISTINCT v2.name) FROM store_vendor_items vi2 JOIN store_vendors v2 ON vi2.vendor_id = v2.id WHERE vi2.item_id = si.id),
          '[]'::json
        ) as vendor_names,
        COALESCE(
          (SELECT json_agg(mi.menu_item_id ORDER BY mi.menu_item_id) FROM store_item_menu_items mi WHERE mi.store_item_id = si.id),
          '[]'::json
        ) as menu_item_ids
      FROM store_items si
      LEFT JOIN store_categories sc ON si.category_id = sc.id
      LEFT JOIN store_vendors sv ON si.default_vendor_id = sv.id
      WHERE 1=1
    `;
    const params = [];
    // Only items assigned to the user's branches (and to ?branch= when given)
    query += branchListCondition('si.branches', req.user, branch, params);

    if (category_id && category_id !== 'All') {
      params.push(parseInt(category_id, 10));
      query += ` AND si.category_id = $${params.length}`;
    }

    if (vendor_id && vendor_id !== 'All') {
      params.push(parseInt(vendor_id, 10));
      query += ` AND si.default_vendor_id = $${params.length}`;
    }

    if (status && status !== 'All') {
      params.push(status);
      query += ` AND si.status = $${params.length}`;
    } else {
      query += ` AND si.status != 'Archived'`;
    }

    if (search && search.trim()) {
      params.push(`%${search.trim().toLowerCase()}%`);
      query += ` AND (LOWER(si.name) LIKE $${params.length} OR LOWER(si.item_code) LIKE $${params.length} OR LOWER(COALESCE(si.arabic_name, '')) LIKE $${params.length} OR LOWER(COALESCE(si.urdu_name, '')) LIKE $${params.length})`;
    }

    query += ' ORDER BY sc.sort_order ASC, si.name ASC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching store items:', err);
    res.status(500).json({ error: 'Failed to fetch store items' });
  }
});

// GET /api/store/items/next-code (Preview auto-generated code)
router.get('/next-code', authenticateToken, async (req, res) => {
  try {
    const nextCode = await generateItemCode();
    res.json({ nextCode });
  } catch (err) {
    res.status(500).json({ error: 'Failed to generate code' });
  }
});

// -------------------------------------------------------------
// POST /api/store/items (Create new Store Item)
// -------------------------------------------------------------
router.post('/', authenticateToken, requireStoreRoles(['admin', 'developer']), async (req, res) => {
  const {
    name, arabic_name, item_code, category_id, primary_unit,
    secondary_unit, unit_conversion_ratio, default_vendor_id, vendor_ids,
    min_stock_level, reorder_quantity, last_purchase_price, notes
  } = req.body;

  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Item name is required' });
  }
  if (!primary_unit) {
    return res.status(400).json({ error: 'Primary measurement unit is required' });
  }
  // A new item needs a vendor, chosen by hand (never defaulted).
  if (!default_vendor_id || isNaN(parseInt(default_vendor_id, 10))) {
    return res.status(400).json({ error: 'Vendor is required: select the vendor that supplies this item.' });
  }
  const branchList = parseBranchList(req.body.branches);
  if (branchList.error) return res.status(400).json({ error: branchList.error });
  const menuItemIds = cleanIdList(req.body.menu_item_ids) || [];

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const vendorError = await checkVendorForBranches(client, parseInt(default_vendor_id, 10), branchList.branches);
    if (vendorError) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: vendorError });
    }

    let finalCode = item_code?.trim();
    if (!finalCode) {
      finalCode = await generateItemCode(client);
    }

    // Check duplicate code
    const codeCheck = await client.query('SELECT id FROM store_items WHERE LOWER(item_code) = LOWER($1)', [finalCode]);
    if (codeCheck.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Item code '${finalCode}' is already in use.` });
    }

    const insertRes = await client.query(`
      INSERT INTO store_items (
        item_code, name, arabic_name, category_id, primary_unit,
        secondary_unit, unit_conversion_ratio, default_vendor_id,
        min_stock_level, reorder_quantity, last_purchase_price, notes, status,
        urdu_name, branches
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'Active', $13, $14::jsonb)
      RETURNING *
    `, [
      finalCode,
      name.trim(),
      arabic_name?.trim() || null,
      category_id ? parseInt(category_id, 10) : null,
      primary_unit.trim(),
      secondary_unit?.trim() || null,
      parseFloat(unit_conversion_ratio) || 1.0,
      default_vendor_id ? parseInt(default_vendor_id, 10) : null,
      parseFloat(min_stock_level) || 5.0,
      parseFloat(reorder_quantity) || 10.0,
      parseFloat(last_purchase_price) || 0,
      notes || null,
      cleanName(req.body.urdu_name),
      JSON.stringify(branchList.branches)
    ]);

    const newItem = insertRes.rows[0];
    await saveMenuItemLinks(client, newItem.id, menuItemIds);

    // Link multiple vendors if vendor_ids or default_vendor_id provided
    const vIds = Array.isArray(vendor_ids) ? vendor_ids.map(v => parseInt(v, 10)).filter(v => !isNaN(v)) : [];
    if (default_vendor_id && !vIds.includes(parseInt(default_vendor_id, 10))) {
      vIds.push(parseInt(default_vendor_id, 10));
    }
    for (const vid of vIds) {
      await client.query(
        `INSERT INTO store_vendor_items (vendor_id, item_id, last_quoted_price)
         VALUES ($1, $2, $3) ON CONFLICT (vendor_id, item_id) DO NOTHING`,
        [vid, newItem.id, parseFloat(last_purchase_price) || 0]
      );
    }

    // Auto-initialize inventory rows (0 stock) in the active store locations of its branches
    const storesRes = await client.query(
      `SELECT id FROM store_locations WHERE is_active = true
         AND (branch = ANY($1::text[]) OR branch NOT IN ('Branch 1', 'Branch 2', 'Branch 3'))`,
      [branchList.branches]
    );
    for (const store of storesRes.rows) {
      await client.query(`
        INSERT INTO store_inventory (store_id, item_id, current_stock, min_stock_level)
        VALUES ($1, $2, 0, $3)
        ON CONFLICT (store_id, item_id) DO NOTHING
      `, [store.id, newItem.id, newItem.min_stock_level]);
    }

    await client.query('COMMIT');
    res.status(201).json({ ...newItem, menu_item_ids: menuItemIds });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error creating store item:', err);
    res.status(500).json({ error: 'Failed to create store item: ' + err.message });
  } finally {
    client.release();
  }
});

// -------------------------------------------------------------
// PUT /api/store/items/:id (Update Store Item)
// -------------------------------------------------------------
router.put('/:id', authenticateToken, requireStoreRoles(['admin', 'developer']), async (req, res) => {
  const { id } = req.params;
  const {
    name, arabic_name, item_code, category_id, primary_unit,
    secondary_unit, unit_conversion_ratio, default_vendor_id, vendor_ids,
    min_stock_level, reorder_quantity, last_purchase_price, notes, status
  } = req.body;

  // Branches, Urdu name and menu items change only when sent.
  let branchJson = null;
  let branches = null;
  if (req.body.branches !== undefined) {
    const branchList = parseBranchList(req.body.branches);
    if (branchList.error) return res.status(400).json({ error: branchList.error });
    branches = branchList.branches;
    branchJson = JSON.stringify(branches);
  }
  if (default_vendor_id !== undefined && (default_vendor_id === '' || default_vendor_id === null)) {
    return res.status(400).json({ error: 'Vendor is required: select the vendor that supplies this item.' });
  }
  const menuItemIds = cleanIdList(req.body.menu_item_ids);
  const sendsUrdu = Object.prototype.hasOwnProperty.call(req.body, 'urdu_name');

  try {
    if (default_vendor_id || branches) {
      const cur = (await pool.query('SELECT default_vendor_id, branches FROM store_items WHERE id = $1', [id])).rows[0];
      if (!cur) return res.status(404).json({ error: 'Store item not found' });
      const vid = default_vendor_id ? parseInt(default_vendor_id, 10) : cur.default_vendor_id;
      if (vid) {
        const vendorError = await checkVendorForBranches(pool, vid, branches || cur.branches || []);
        if (vendorError) return res.status(400).json({ error: vendorError });
      }
    }
    const updateRes = await pool.query(`
      UPDATE store_items
      SET name = COALESCE($1, name),
          arabic_name = COALESCE($2, arabic_name),
          item_code = COALESCE($3, item_code),
          category_id = COALESCE($4, category_id),
          primary_unit = COALESCE($5, primary_unit),
          secondary_unit = COALESCE($6, secondary_unit),
          unit_conversion_ratio = COALESCE($7, unit_conversion_ratio),
          default_vendor_id = COALESCE($8, default_vendor_id),
          min_stock_level = COALESCE($9, min_stock_level),
          reorder_quantity = COALESCE($10, reorder_quantity),
          last_purchase_price = COALESCE($11, last_purchase_price),
          notes = COALESCE($12, notes),
          status = COALESCE($13, status),
          branches = COALESCE($15::jsonb, branches),
          urdu_name = CASE WHEN $16 THEN $17 ELSE urdu_name END,
          updated_at = NOW()
      WHERE id = $14 RETURNING *
    `, [
      name, arabic_name, item_code, category_id ? parseInt(category_id, 10) : null,
      primary_unit, secondary_unit, unit_conversion_ratio,
      default_vendor_id ? parseInt(default_vendor_id, 10) : null,
      min_stock_level, reorder_quantity, last_purchase_price, notes, status, id,
      branchJson, sendsUrdu, cleanName(req.body.urdu_name)
    ]);

    if (updateRes.rows.length === 0) {
      return res.status(404).json({ error: 'Store item not found' });
    }

    if (menuItemIds) await saveMenuItemLinks(pool, id, menuItemIds);

    // Update min_stock_level on store_inventory
    if (min_stock_level !== undefined) {
      await pool.query('UPDATE store_inventory SET min_stock_level = $1 WHERE item_id = $2', [min_stock_level, id]);
    }

    // Sync multiple vendors if vendor_ids provided
    if (Array.isArray(vendor_ids)) {
      const cleanIds = vendor_ids.map(v => parseInt(v, 10)).filter(v => !isNaN(v));
      if (default_vendor_id && !cleanIds.includes(parseInt(default_vendor_id, 10))) {
        cleanIds.push(parseInt(default_vendor_id, 10));
      }
      await pool.query('DELETE FROM store_vendor_items WHERE item_id = $1', [id]);
      for (const vid of cleanIds) {
        await pool.query(
          `INSERT INTO store_vendor_items (vendor_id, item_id, last_quoted_price)
           VALUES ($1, $2, $3) ON CONFLICT (vendor_id, item_id) DO NOTHING`,
          [vid, id, parseFloat(last_purchase_price) || 0]
        );
      }
    }

    res.json(updateRes.rows[0]);
  } catch (err) {
    console.error('Error updating store item:', err);
    res.status(500).json({ error: 'Failed to update store item' });
  }
});

// -------------------------------------------------------------
// DELETE /api/store/items/:id (Safe archive or delete)
// -------------------------------------------------------------
router.delete('/:id', authenticateToken, isAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    // Check if item has transactions
    const txCheck = await pool.query(`
      SELECT 
        (SELECT COUNT(*) FROM store_purchase_items WHERE item_id = $1) as purchases,
        (SELECT COUNT(*) FROM store_stock_entry_items WHERE item_id = $1) as entries
    `, [id]);

    const hasPurchases = parseInt(txCheck.rows[0].purchases) > 0;
    const hasEntries = parseInt(txCheck.rows[0].entries) > 0;

    if (hasPurchases || hasEntries) {
      // Soft-archive to preserve audit trails
      await pool.query("UPDATE store_items SET status = 'Archived', updated_at = NOW() WHERE id = $1", [id]);
      return res.json({ message: 'Item has historical transactions. It has been safely archived instead of deleted.' });
    }

    await pool.query('DELETE FROM store_items WHERE id = $1', [id]);
    res.json({ message: 'Store item deleted successfully' });
  } catch (err) {
    console.error('Error deleting store item:', err);
    res.status(500).json({ error: 'Failed to delete store item' });
  }
});

// -------------------------------------------------------------
// POST /api/store/items/bulk (Excel / Batch import)
// -------------------------------------------------------------
router.post('/bulk', authenticateToken, requireStoreRoles(['admin', 'developer']), async (req, res) => {
  const { items } = req.body;
  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Valid items array required' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const created = [];

    // Pre-load categories for name lookup
    const catRes = await client.query('SELECT id, LOWER(name) as name_lower FROM store_categories');
    const catMap = {};
    catRes.rows.forEach(r => { catMap[r.name_lower] = r.id; });

    for (const raw of items) {
      if (!raw.name || !raw.name.trim()) continue;

      let code = raw.item_code?.trim();
      if (!code) {
        code = await generateItemCode(client);
      }

      let categoryId = null;
      if (raw.category_name) {
        categoryId = catMap[raw.category_name.trim().toLowerCase()] || null;
      }

      const resInsert = await client.query(`
        INSERT INTO store_items (
          item_code, name, arabic_name, category_id, primary_unit,
          secondary_unit, unit_conversion_ratio, min_stock_level, reorder_quantity,
          last_purchase_price, notes, status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'Active')
        ON CONFLICT (item_code) DO UPDATE
        SET name = EXCLUDED.name,
            min_stock_level = EXCLUDED.min_stock_level,
            updated_at = NOW()
        RETURNING *
      `, [
        code,
        raw.name.trim(),
        raw.arabic_name?.trim() || null,
        categoryId,
        raw.primary_unit?.trim() || 'KG',
        raw.secondary_unit?.trim() || null,
        parseFloat(raw.unit_conversion_ratio) || 1.0,
        parseFloat(raw.min_stock_level) || 5.0,
        parseFloat(raw.reorder_quantity) || 10.0,
        parseFloat(raw.last_purchase_price) || 0,
        raw.notes || null
      ]);

      created.push(resInsert.rows[0]);
    }

    await client.query('COMMIT');
    res.status(201).json({ success: true, count: created.length, items: created });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error bulk importing store items:', err);
    res.status(500).json({ error: 'Failed to bulk import store items: ' + err.message });
  } finally {
    client.release();
  }
});

module.exports = router;
