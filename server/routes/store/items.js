const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { authenticateToken, isAdmin } = require('../../middleware/auth');
const { requireStoreRoles, parseBranchList, branchListCondition } = require('../../middleware/storeAuth');

const { num, r4, sameUnit, fixedFactor } = require('./stockMath');
const { sameMeaningUnit } = require('./masterLists');

// Purchase, pack and consumption units of an item, checked against the central unit list.
// Returns null when the request does not send them (they stay as they are), { error } or the
// values to save.
async function parseItemUnits(db, body, stockUnit) {
  if (body.convert_purchases === undefined && body.consumption_unit === undefined) return null;
  const units = (await db.query('SELECT short_code, sub_unit, sub_unit_factor FROM store_units')).rows;
  const codeOf = (v) => units.find(u => sameUnit(u.short_code, v))?.short_code;
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  const out = {
    convert: false, none: body.purchase_unit_none === true, secondary: null, ratio: 1, packUnit: null, packQuantity: null, packSize: null,
    useUnit: null, useFactor: null
  };
  const bad = (error) => ({ error });

  if (body.convert_purchases === true) {
    out.convert = true;
    out.none = false;
    out.secondary = codeOf(text(body.secondary_unit));
    if (!out.secondary) return bad('Choose the purchase unit from the unit list.');
    if (sameUnit(out.secondary, stockUnit)) return bad('The purchase unit is the same as the stock unit: choose "Same as stock unit".');
    const fixed = fixedFactor(units, out.secondary, stockUnit);
    if (fixed) {
      out.ratio = r4(fixed);
    } else if (text(body.pack_unit)) {
      out.packUnit = codeOf(text(body.pack_unit));
      if (!out.packUnit) return bad('Choose the pack unit from the unit list.');
      if (sameUnit(out.packUnit, out.secondary)) return bad('The pack unit must be different from the purchase unit.');
      out.packQuantity = r4(body.pack_quantity);
      out.packSize = r4(sameUnit(out.packUnit, stockUnit) ? 1 : (fixedFactor(units, out.packUnit, stockUnit) || body.pack_size));
      if (!(out.packQuantity > 0)) return bad(`Enter how many ${out.packUnit} are in one ${out.secondary}.`);
      if (!(out.packSize > 0)) return bad(`Enter how many ${stockUnit} are in one ${out.packUnit}.`);
      out.ratio = r4(out.packQuantity * out.packSize);
    } else {
      out.ratio = r4(body.unit_conversion_ratio);
    }
    if (!(out.ratio > 0)) return bad(`Enter how many ${stockUnit} are in one ${out.secondary} (at least 0.0001).`);
  }

  if (text(body.consumption_unit) && !sameUnit(body.consumption_unit, stockUnit)) {
    out.useUnit = codeOf(text(body.consumption_unit));
    if (!out.useUnit) return bad('Choose the consumption unit from the unit list.');
    out.useFactor = r4(fixedFactor(units, stockUnit, out.useUnit) || num(body.consumption_factor));
    if (!(out.useFactor > 0)) return bad(`Enter how many ${out.useUnit} are in one ${stockUnit}.`);
  }
  return out;
}

// An optional number of an item: empty is null (not entered), never 0. { value } or { error }.
const optionalNumber = (raw, label) => {
  if (raw === undefined || raw === null || String(raw).trim() === '') return { value: null };
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? { value } : { error: `${label} must be a number of 0 or more, or left empty.` };
};
const optionalVendor = (raw) => {
  if (raw === undefined || raw === null || String(raw).trim() === '') return { value: null };
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? { value } : { error: 'Selected vendor was not found.' };
};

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
    secondary_unit, unit_conversion_ratio, vendor_ids, reorder_quantity, notes
  } = req.body;

  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Item name is required' });
  }
  if (!primary_unit) {
    return res.status(400).json({ error: 'Primary measurement unit is required' });
  }
  // Vendor, minimum stock and cost price are optional; empty stays empty.
  const vendor = optionalVendor(req.body.default_vendor_id);
  const minStock = optionalNumber(req.body.min_stock_level, 'Minimum stock');
  const costPrice = optionalNumber(req.body.last_purchase_price, 'Cost price');
  const invalid = vendor.error || minStock.error || costPrice.error;
  if (invalid) return res.status(400).json({ error: invalid });
  const branchList = parseBranchList(req.body.branches);
  if (branchList.error) return res.status(400).json({ error: branchList.error });
  const menuItemIds = cleanIdList(req.body.menu_item_ids) || [];

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const vendorError = vendor.value ? await checkVendorForBranches(client, vendor.value, branchList.branches) : null;
    if (vendorError) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: vendorError });
    }

    const itemUnits = await parseItemUnits(client, req.body, primary_unit.trim());
    if (itemUnits?.error) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: itemUnits.error });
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
        urdu_name, branches, convert_purchases, pack_unit, pack_quantity, pack_size,
        consumption_unit, consumption_factor, purchase_unit_none
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'Active', $13, $14::jsonb,
        $15, $16, $17, $18, $19, $20, $21)
      RETURNING *
    `, [
      finalCode,
      name.trim(),
      arabic_name?.trim() || null,
      category_id ? parseInt(category_id, 10) : null,
      primary_unit.trim(),
      itemUnits ? itemUnits.secondary : (secondary_unit?.trim() || null),
      itemUnits ? itemUnits.ratio : (parseFloat(unit_conversion_ratio) || 1.0),
      vendor.value,
      minStock.value,
      parseFloat(reorder_quantity) || 10.0,
      costPrice.value,
      notes || null,
      cleanName(req.body.urdu_name),
      JSON.stringify(branchList.branches),
      itemUnits?.convert || false, itemUnits?.packUnit || null, itemUnits?.packQuantity || null,
      itemUnits?.packSize || null, itemUnits?.useUnit || null, itemUnits?.useFactor || null,
      itemUnits?.none || false
    ]);

    const newItem = insertRes.rows[0];
    await saveMenuItemLinks(client, newItem.id, menuItemIds);

    // Link multiple vendors if vendor_ids or default_vendor_id provided
    const vIds = Array.isArray(vendor_ids) ? vendor_ids.map(v => parseInt(v, 10)).filter(v => !isNaN(v)) : [];
    if (vendor.value && !vIds.includes(vendor.value)) vIds.push(vendor.value);
    for (const vid of vIds) {
      await client.query(
        `INSERT INTO store_vendor_items (vendor_id, item_id, last_quoted_price)
         VALUES ($1, $2, $3) ON CONFLICT (vendor_id, item_id) DO NOTHING`,
        [vid, newItem.id, costPrice.value]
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
    secondary_unit, unit_conversion_ratio, vendor_ids, reorder_quantity, notes, status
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
  // Vendor, minimum stock and cost price: not sent = unchanged, sent empty = cleared.
  const sendsVendor = req.body.default_vendor_id !== undefined;
  const sendsMin = req.body.min_stock_level !== undefined;
  const sendsCost = req.body.last_purchase_price !== undefined;
  const vendor = optionalVendor(req.body.default_vendor_id);
  const minStock = optionalNumber(req.body.min_stock_level, 'Minimum stock');
  const costPrice = optionalNumber(req.body.last_purchase_price, 'Cost price');
  const invalid = vendor.error || minStock.error || costPrice.error;
  if (invalid) return res.status(400).json({ error: invalid });
  const menuItemIds = cleanIdList(req.body.menu_item_ids);
  const sendsUrdu = Object.prototype.hasOwnProperty.call(req.body, 'urdu_name');

  try {
    if (vendor.value || branches) {
      const cur = (await pool.query('SELECT default_vendor_id, branches FROM store_items WHERE id = $1', [id])).rows[0];
      if (!cur) return res.status(404).json({ error: 'Store item not found' });
      const vid = sendsVendor ? vendor.value : cur.default_vendor_id;
      if (vid) {
        const vendorError = await checkVendorForBranches(pool, vid, branches || cur.branches || []);
        if (vendorError) return res.status(400).json({ error: vendorError });
      }
    }
    const current = (await pool.query('SELECT primary_unit FROM store_items WHERE id = $1', [id])).rows[0];
    if (!current) return res.status(404).json({ error: 'Store item not found' });
    // The stock unit of an item with stock movements cannot become another measure: every saved
    // quantity would change its meaning. A new spelling of the same unit (L → LTR) is fine.
    if (primary_unit && !sameMeaningUnit(primary_unit, current.primary_unit)) {
      const used = await pool.query(`SELECT
        EXISTS (SELECT 1 FROM store_stock_history WHERE item_id = $1)
        OR EXISTS (SELECT 1 FROM store_inventory WHERE item_id = $1 AND current_stock <> 0) AS used`, [id]);
      if (used.rows[0].used) {
        return res.status(400).json({
          error: `The stock unit cannot change from ${current.primary_unit} to ${primary_unit}: this item already has stock records in ${current.primary_unit}. Use the purchase or consumption unit instead.`
        });
      }
    }
    const itemUnits = await parseItemUnits(pool, req.body, primary_unit || current.primary_unit);
    if (itemUnits?.error) return res.status(400).json({ error: itemUnits.error });

    const updateRes = await pool.query(`
      UPDATE store_items
      SET name = COALESCE($1, name),
          arabic_name = COALESCE($2, arabic_name),
          item_code = COALESCE($3, item_code),
          category_id = COALESCE($4, category_id),
          primary_unit = COALESCE($5, primary_unit),
          -- Turning a conversion off clears it; an old one that was never used stays as a note
          secondary_unit = CASE WHEN $18 THEN $6 WHEN $19 AND convert_purchases THEN NULL
                                WHEN $19 THEN secondary_unit ELSE COALESCE($6, secondary_unit) END,
          unit_conversion_ratio = CASE WHEN $18 THEN $7::numeric WHEN $19 AND convert_purchases THEN 1
                                WHEN $19 THEN unit_conversion_ratio ELSE COALESCE($7::numeric, unit_conversion_ratio) END,
          convert_purchases = CASE WHEN $19 THEN $18 ELSE convert_purchases END,
          pack_unit = CASE WHEN $19 THEN $20 ELSE pack_unit END,
          pack_quantity = CASE WHEN $19 THEN $21::numeric ELSE pack_quantity END,
          pack_size = CASE WHEN $19 THEN $22::numeric ELSE pack_size END,
          consumption_unit = CASE WHEN $19 THEN $23 ELSE consumption_unit END,
          consumption_factor = CASE WHEN $19 THEN $24::numeric ELSE consumption_factor END,
          purchase_unit_none = CASE WHEN $19 THEN $28 ELSE purchase_unit_none END,
          default_vendor_id = CASE WHEN $25 THEN $8::int ELSE default_vendor_id END,
          min_stock_level = CASE WHEN $26 THEN $9::numeric ELSE min_stock_level END,
          reorder_quantity = COALESCE($10, reorder_quantity),
          last_purchase_price = CASE WHEN $27 THEN $11::numeric ELSE last_purchase_price END,
          notes = COALESCE($12, notes),
          status = COALESCE($13, status),
          branches = COALESCE($15::jsonb, branches),
          urdu_name = CASE WHEN $16 THEN $17 ELSE urdu_name END,
          updated_at = NOW()
      WHERE id = $14 RETURNING *
    `, [
      name, arabic_name, item_code, category_id ? parseInt(category_id, 10) : null,
      primary_unit, itemUnits?.convert ? itemUnits.secondary : secondary_unit,
      itemUnits?.convert ? itemUnits.ratio : unit_conversion_ratio,
      vendor.value,
      minStock.value, reorder_quantity, costPrice.value, notes, status, id,
      branchJson, sendsUrdu, cleanName(req.body.urdu_name),
      itemUnits?.convert || false, !!itemUnits, itemUnits?.packUnit || null, itemUnits?.packQuantity || null,
      itemUnits?.packSize || null, itemUnits?.useUnit || null, itemUnits?.useFactor || null,
      sendsVendor, sendsMin, sendsCost, itemUnits?.none || false
    ]);

    if (updateRes.rows.length === 0) {
      return res.status(404).json({ error: 'Store item not found' });
    }

    if (menuItemIds) await saveMenuItemLinks(pool, id, menuItemIds);

    // Update min_stock_level on store_inventory
    if (sendsMin) {
      await pool.query('UPDATE store_inventory SET min_stock_level = $1 WHERE item_id = $2', [minStock.value, id]);
    }

    // Sync multiple vendors if vendor_ids provided
    if (Array.isArray(vendor_ids)) {
      const cleanIds = vendor_ids.map(v => parseInt(v, 10)).filter(v => !isNaN(v));
      if (vendor.value && !cleanIds.includes(vendor.value)) cleanIds.push(vendor.value);
      // Suppliers that stay keep their last price
      await pool.query('DELETE FROM store_vendor_items WHERE item_id = $1 AND NOT (vendor_id = ANY($2::int[]))', [id, cleanIds]);
      for (const vid of cleanIds) {
        await pool.query(
          `INSERT INTO store_vendor_items (vendor_id, item_id, last_quoted_price)
           VALUES ($1, $2, $3) ON CONFLICT (vendor_id, item_id) DO NOTHING`,
          [vid, id, costPrice.value]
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
            min_stock_level = COALESCE(EXCLUDED.min_stock_level, store_items.min_stock_level),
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
        optionalNumber(raw.min_stock_level).value ?? null,
        parseFloat(raw.reorder_quantity) || 10.0,
        optionalNumber(raw.last_purchase_price).value ?? null,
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
