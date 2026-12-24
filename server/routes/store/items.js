const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { authenticateToken, isAdmin } = require('../../middleware/auth');
const { requireStoreRoles, parseBranchList, branchListCondition } = require('../../middleware/storeAuth');

const { sameMeaningUnit } = require('./masterLists');
const { pageOf, queryPage } = require('./paging');
const { PRIMARY_STORES_SQL } = require('./stockLedger');
const { optionalNumber, parseLevels, updateLevels } = require('./stockLevels');
const { checkItemUnits, unitList, codeKey, nextItemCode, lockItemCreation, createItems } = require('./itemRecords');
const { canAddItems, requireAddItems } = require('./itemPermission');
const { recordActivityLog } = require('../activityLogs');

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

// -------------------------------------------------------------
// GET /api/store/items (List with search, category & vendor info)
// -------------------------------------------------------------
router.get('/', authenticateToken, async (req, res) => {
  try {
    const { category_id, search, status, vendor_id, branch } = req.query;
    const select = `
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
        ) as menu_item_ids,
        COALESCE(
          (SELECT json_object_agg(ps.branch, json_build_object('min', inv.min_stock_level, 'max', inv.max_stock_level))
             FROM (${PRIMARY_STORES_SQL}) ps JOIN store_inventory inv ON inv.store_id = ps.id AND inv.item_id = si.id),
          '{}'::json
        ) as branch_levels`;
    const from = `
      FROM store_items si
      LEFT JOIN store_categories sc ON si.category_id = sc.id
      LEFT JOIN store_vendors sv ON si.default_vendor_id = sv.id`;
    let query = 'WHERE 1=1';
    const params = [];
    // Only items assigned to the user's branches (and to ?branch= when given)
    query += branchListCondition('si.branches', req.user, branch, params);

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
      query += ` AND (LOWER(si.name) LIKE $${params.length} OR LOWER(si.item_code) LIKE $${params.length} OR LOWER(COALESCE(si.arabic_name, '')) LIKE $${params.length} OR LOWER(COALESCE(si.urdu_name, '')) LIKE $${params.length} OR LOWER(COALESCE(sc.name, '')) LIKE $${params.length})`;
    }

    // Per category: how many items match every other filter
    const paging = pageOf(req.query);
    const counts = paging
      ? (await pool.query(`SELECT si.category_id, COUNT(*)::int AS n ${from} ${query} GROUP BY si.category_id`, params)).rows : [];

    if (category_id && category_id !== 'All') {
      params.push(parseInt(category_id, 10));
      query += ` AND si.category_id = $${params.length}`;
    }

    const order = 'ORDER BY sc.sort_order ASC NULLS LAST, si.name ASC, si.id ASC';
    if (paging) {
      const page = await queryPage(pool, { select, from, where: query, order, params, paging });
      return res.json({
        ...page, all_count: counts.reduce((s, c) => s + c.n, 0),
        category_counts: Object.fromEntries(counts.filter(c => c.category_id !== null).map(c => [c.category_id, c.n]))
      });
    }
    const result = await pool.query(`${select} ${from} ${query} ${order}`, params);
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching store items:', err);
    res.status(500).json({ error: 'Failed to fetch store items' });
  }
});

// GET /api/store/items/next-code (Preview auto-generated code)
router.get('/next-code', authenticateToken, async (req, res) => {
  try {
    const nextCode = await nextItemCode(pool);
    res.json({ nextCode });
  } catch (err) {
    res.status(500).json({ error: 'Failed to generate code' });
  }
});

// -------------------------------------------------------------
// POST /api/store/items (Create new Store Item)
// -------------------------------------------------------------
// -------------------------------------------------------------
// GET /api/store/items/permissions (what the signed-in user may do on the Items list)
// -------------------------------------------------------------
router.get('/permissions', authenticateToken, async (req, res) => {
  try {
    const role = String(req.user?.role || '').trim().toLowerCase();
    res.json({ can_add_items: await canAddItems(req), can_delete_items: role === 'admin' || role === 'developer' });
  } catch (err) {
    console.error('Error reading item permissions:', err);
    res.status(500).json({ error: 'Could not read your permissions' });
  }
});

router.post('/', authenticateToken, requireAddItems, async (req, res) => {
  const {
    name, arabic_name, item_code, category_id, primary_unit,
    secondary_unit, unit_conversion_ratio, vendor_ids, reorder_quantity, notes
  } = req.body;

  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Item name is required' });
  }
  if (!primary_unit) {
    return res.status(400).json({ error: 'Primary measurement unit is required' });
  }
  // Vendor, stock levels and cost price are optional; empty stays empty.
  const vendor = optionalVendor(req.body.default_vendor_id);
  const levels = parseLevels(req.body);
  const costPrice = optionalNumber(req.body.last_purchase_price, 'Cost price');
  const invalid = vendor.error || levels.error || costPrice.error;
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

    const units = checkItemUnits(await unitList(client), req.body, primary_unit.trim());
    if (units?.error) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: units.error });
    }

    await lockItemCreation(client);
    const [newItem] = await createItems(client, [{
      item_code, name: name.trim(), arabic_name: cleanName(arabic_name), urdu_name: cleanName(req.body.urdu_name),
      category_id: category_id ? parseInt(category_id, 10) : null, primary_unit: primary_unit.trim(),
      secondary_unit: cleanName(secondary_unit), unit_conversion_ratio, units, levels, branches: branchList.branches,
      status: req.body.status === 'Inactive' ? 'Inactive' : 'Active',
      default_vendor_id: vendor.value, last_purchase_price: costPrice.value, reorder_quantity, notes
    }]);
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

    await client.query('COMMIT');
    res.status(201).json({ ...newItem, menu_item_ids: menuItemIds });
  } catch (err) {
    await client.query('ROLLBACK');
    if (!err.status) console.error('Error creating store item:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Failed to create store item: ' + err.message });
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
  // Vendor, stock levels and cost price: not sent = unchanged, sent empty = cleared.
  const sendsVendor = req.body.default_vendor_id !== undefined;
  const sendsCost = req.body.last_purchase_price !== undefined;
  const vendor = optionalVendor(req.body.default_vendor_id);
  const levels = parseLevels(req.body);
  const costPrice = optionalNumber(req.body.last_purchase_price, 'Cost price');
  const invalid = vendor.error || levels.error || costPrice.error;
  if (invalid) return res.status(400).json({ error: invalid });
  const menuItemIds = cleanIdList(req.body.menu_item_ids);
  const sendsUrdu = Object.prototype.hasOwnProperty.call(req.body, 'urdu_name');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const stop = async (status, error) => { await client.query('ROLLBACK'); return res.status(status).json({ error }); };
    if (vendor.value || branches) {
      const cur = (await client.query('SELECT default_vendor_id, branches FROM store_items WHERE id = $1', [id])).rows[0];
      if (!cur) return stop(404, 'Store item not found');
      const vid = sendsVendor ? vendor.value : cur.default_vendor_id;
      if (vid) {
        const vendorError = await checkVendorForBranches(client, vid, branches || cur.branches || []);
        if (vendorError) return stop(400, vendorError);
      }
    }
    const current = (await client.query('SELECT primary_unit FROM store_items WHERE id = $1', [id])).rows[0];
    if (!current) return stop(404, 'Store item not found');
    // The stock unit of an item with stock movements cannot become another measure: every saved
    // quantity would change its meaning. A new spelling of the same unit (L → LTR) is fine.
    if (primary_unit && !sameMeaningUnit(primary_unit, current.primary_unit)) {
      const used = await client.query(`SELECT
        EXISTS (SELECT 1 FROM store_stock_history WHERE item_id = $1)
        OR EXISTS (SELECT 1 FROM store_inventory WHERE item_id = $1 AND current_stock <> 0) AS used`, [id]);
      if (used.rows[0].used) {
        return stop(400, `The stock unit cannot change from ${current.primary_unit} to ${primary_unit}: this item already has stock records in ${current.primary_unit}. Use the purchase or consumption unit instead.`);
      }
    }
    const itemUnits = checkItemUnits(await unitList(client), req.body, primary_unit || current.primary_unit);
    if (itemUnits?.error) return stop(400, itemUnits.error);
    if (item_code !== undefined && item_code !== null) {
      if (!String(item_code).trim()) return stop(400, 'Item code is required.');
      const same = (await client.query('SELECT item_code FROM store_items WHERE LOWER(item_code) = $1 AND id <> $2', [codeKey(item_code), id])).rows[0];
      if (same) return stop(400, `Item code '${same.item_code}' is already in use.`);
    }

    const updateRes = await client.query(`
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
          max_stock_level = CASE WHEN $29 THEN $30::numeric ELSE max_stock_level END,
          reorder_quantity = COALESCE($10, reorder_quantity),
          last_purchase_price = CASE WHEN $27 THEN $11::numeric ELSE last_purchase_price END,
          notes = COALESCE($12, notes),
          status = COALESCE($13, status),
          branches = COALESCE($15::jsonb, branches),
          urdu_name = CASE WHEN $16 THEN $17 ELSE urdu_name END,
          updated_at = NOW()
      WHERE id = $14 RETURNING *
    `, [
      name, arabic_name, item_code?.trim(), category_id ? parseInt(category_id, 10) : null,
      primary_unit, itemUnits?.convert ? itemUnits.secondary : secondary_unit,
      itemUnits?.convert ? itemUnits.ratio : unit_conversion_ratio,
      vendor.value,
      levels.item.min ?? null, reorder_quantity, costPrice.value, notes, status, id,
      branchJson, sendsUrdu, cleanName(req.body.urdu_name),
      itemUnits?.convert || false, !!itemUnits, itemUnits?.packUnit || null, itemUnits?.packQuantity || null,
      itemUnits?.packSize || null, itemUnits?.useUnit || null, itemUnits?.useFactor || null,
      sendsVendor, levels.item.min !== undefined, sendsCost, itemUnits?.none || false,
      levels.item.max !== undefined, levels.item.max ?? null
    ]);

    if (updateRes.rows.length === 0) {
      return stop(404, 'Store item not found');
    }

    if (menuItemIds) await saveMenuItemLinks(client, id, menuItemIds);

    await updateLevels(client, id, levels);

    // Sync multiple vendors if vendor_ids provided
    if (Array.isArray(vendor_ids)) {
      const cleanIds = vendor_ids.map(v => parseInt(v, 10)).filter(v => !isNaN(v));
      if (vendor.value && !cleanIds.includes(vendor.value)) cleanIds.push(vendor.value);
      // Suppliers that stay keep their last price
      await client.query('DELETE FROM store_vendor_items WHERE item_id = $1 AND NOT (vendor_id = ANY($2::int[]))', [id, cleanIds]);
      for (const vid of cleanIds) {
        await client.query(
          `INSERT INTO store_vendor_items (vendor_id, item_id, last_quoted_price)
           VALUES ($1, $2, $3) ON CONFLICT (vendor_id, item_id) DO NOTHING`,
          [vid, id, costPrice.value]
        );
      }
    }

    await client.query('COMMIT');
    res.json(updateRes.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (!err.status) console.error('Error updating store item:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Failed to update store item' });
  } finally {
    client.release();
  }
});

// -------------------------------------------------------------
// Removing an item. An item with any history (purchases, stock counts, stock movements, internal
// item requests) is archived, never deleted: deleting it would remove that history with it
// (stock movements and counts are linked ON DELETE CASCADE). Only an item without any history is
// deleted. Returns { id, name, item_code, result: 'deleted' | 'archived' | 'not_found' | 'failed', reason }.
// -------------------------------------------------------------
const HISTORY_SQL = `
  SELECT
    (SELECT COUNT(*) FROM store_purchase_items WHERE item_id = $1)::int AS purchases,
    (SELECT COUNT(*) FROM store_stock_entry_items WHERE item_id = $1)::int AS entries,
    (SELECT COUNT(*) FROM store_stock_history WHERE item_id = $1)::int AS movements,
    (SELECT COUNT(*) FROM store_item_requests WHERE approved_item_id = $1)::int AS requests
`;

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

async function removeItem(client, id) {
  const found = await client.query('SELECT id, name, item_code, status FROM store_items WHERE id = $1 FOR UPDATE', [id]);
  if (found.rows.length === 0) return { id, result: 'not_found', reason: 'This item no longer exists (it may have been removed already).' };
  const item = found.rows[0];
  const h = (await client.query(HISTORY_SQL, [id])).rows[0];
  const links = [
    h.purchases && plural(h.purchases, 'purchase line'),
    h.entries && plural(h.entries, 'stock count'),
    h.movements && plural(h.movements, 'stock movement'),
    h.requests && plural(h.requests, 'item request')
  ].filter(Boolean);
  const base = { id: item.id, name: item.name, item_code: item.item_code };
  if (links.length > 0) {
    if (item.status !== 'Archived') {
      await client.query("UPDATE store_items SET status = 'Archived', updated_at = NOW() WHERE id = $1", [id]);
    }
    return { ...base, result: 'archived', reason: `Linked to ${links.join(', ')}. Archived instead of deleted so its history is kept.` };
  }
  await client.query('SAVEPOINT remove_item');
  try {
    await client.query('DELETE FROM store_items WHERE id = $1', [id]);
    await client.query('RELEASE SAVEPOINT remove_item');
    return { ...base, result: 'deleted' };
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT remove_item');
    if (err.code === '23503') {
      return { ...base, result: 'failed', reason: `Still linked to other records (${err.table || 'another table'}), so it was not deleted.` };
    }
    throw err;
  }
}

const resultMessage = (r) => (r.result === 'deleted' ? 'Store item deleted successfully'
  : r.result === 'archived' ? 'Item has historical transactions. It has been safely archived instead of deleted.'
    : r.reason);

// -------------------------------------------------------------
// DELETE /api/store/items/:id (Safe archive or delete)
// -------------------------------------------------------------
router.delete('/:id', authenticateToken, isAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Valid item ID is required' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await removeItem(client, id);
    await client.query('COMMIT');
    if (r.result === 'deleted' || r.result === 'archived') {
      // After the commit: a failed log line can never undo the delete
      await recordActivityLog(pool, {
        module: 'Store', action: r.result === 'deleted' ? 'ITEM_DELETED' : 'ITEM_ARCHIVED', entity_id: id, entity_name: r.name,
        description: `${r.result === 'deleted' ? 'Deleted' : 'Archived'} item ${r.item_code} ${r.name}${r.reason ? ` (${r.reason})` : ''}`,
        performed_by: req.user?.username || 'Admin', branch: 'All'
      });
    }
    if (r.result === 'not_found') return res.status(404).json({ error: r.reason, ...r });
    if (r.result === 'failed') return res.status(409).json({ error: r.reason, ...r });
    res.json({ message: resultMessage(r), ...r });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error deleting store item:', err);
    res.status(500).json({ error: 'Failed to delete store item' });
  } finally {
    client.release();
  }
});

// -------------------------------------------------------------
// POST /api/store/items/bulk-delete { ids: [] } (same rules as one delete, item by item)
// -------------------------------------------------------------
const MAX_BULK_DELETE = 200;
router.post('/bulk-delete', authenticateToken, isAdmin, async (req, res) => {
  const ids = cleanIdList(req.body?.ids) || [];
  if (ids.length === 0) return res.status(400).json({ error: 'Select at least one item' });
  if (ids.length > MAX_BULK_DELETE) return res.status(400).json({ error: `At most ${MAX_BULK_DELETE} items can be deleted at a time` });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const results = [];
    for (const id of ids) results.push(await removeItem(client, id));
    await client.query('COMMIT');
    const done = results.filter(r => r.result === 'deleted' || r.result === 'archived');
    if (done.length > 0) {
      await recordActivityLog(pool, {
        module: 'Store', action: 'ITEMS_BULK_DELETED', entity_id: done[0].id, entity_name: `${done.length} items`,
        description: `Bulk delete: ${results.filter(r => r.result === 'deleted').length} deleted, ${results.filter(r => r.result === 'archived').length} archived: ${done.slice(0, 10).map(r => r.item_code).join(', ')}${done.length > 10 ? ', …' : ''}`,
        performed_by: req.user?.username || 'Admin', branch: 'All'
      });
    }
    const count = (k) => results.filter(r => r.result === k).length;
    res.json({ results, deleted: count('deleted'), archived: count('archived'), failed: count('failed') + count('not_found') });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error deleting store items:', err);
    res.status(500).json({ error: 'Failed to delete the selected items. Nothing was changed.' });
  } finally {
    client.release();
  }
});

module.exports = router;
