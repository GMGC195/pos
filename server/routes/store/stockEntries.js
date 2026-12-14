const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { authenticateToken } = require('../../middleware/auth');
const { requireStoreRoles, enforceBranchAccess, resolveBranchStoreId, isTodayOrYesterday, isOperationalStoreRole, getRole } = require('../../middleware/storeAuth');
const { recordActivityLog } = require('../activityLogs');
const { applyStockCount, sheetOpenings } = require('./stockLedger');

// Helper to generate unique entry number (e.g. ENT-20261117-001)
async function generateEntryNumber(client) {
  const queryFn = client ? client.query.bind(client) : pool.query.bind(pool);
  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `ENT-${dateStr}-`;

  const res = await queryFn(
    `SELECT entry_number FROM store_stock_entries 
     WHERE entry_number LIKE $1 
     ORDER BY entry_number DESC LIMIT 1`,
    [`${prefix}%`]
  );

  let seq = 1;
  if (res.rows.length > 0) {
    const lastNum = parseInt(res.rows[0].entry_number.split('-')[2], 10);
    seq = lastNum + 1;
  }
  return `${prefix}${String(seq).padStart(3, '0')}`;
}

// -------------------------------------------------------------
// GET /api/store/entries/sheet-data (Get counting sheet with previous stock)
// -------------------------------------------------------------
router.get('/sheet-data', authenticateToken, requireStoreRoles(['admin', 'developer', 'store man', 'data entry']), async (req, res) => {
  const { store_id, branch, entry_date, shift } = req.query;

  if ((!store_id || store_id === 'All' || store_id === 'undefined') && (!branch || branch === 'All')) {
    return res.status(400).json({ error: 'A specific branch (Branch 1, Branch 2, or Branch 3), entry date, and shift are required' });
  }
  if (!entry_date || !shift) {
    return res.status(400).json({ error: 'Entry date and shift are required' });
  }

  let parsedStoreId = store_id && store_id !== 'All' && store_id !== 'undefined' ? parseInt(store_id, 10) : null;
  if (!parsedStoreId || isNaN(parsedStoreId)) {
    parsedStoreId = await resolveBranchStoreId(pool, branch);
  }
  if (!parsedStoreId) {
    return res.status(400).json({ error: 'Invalid branch or store location ID' });
  }

  try {
    const access = await enforceBranchAccess(req, res, { branch, store_id: parsedStoreId });
    if (!access.ok) return;
    const storeLocRes = await pool.query('SELECT * FROM store_locations WHERE id = $1', [parsedStoreId]);
    if (storeLocRes.rows.length === 0) {
      return res.status(404).json({ error: 'Store location not found' });
    }
    const store = storeLocRes.rows[0];

    // 1. Check if an existing entry already exists for this date and shift
    const existingEntryRes = await pool.query(`
      SELECT * FROM store_stock_entries 
      WHERE store_id = $1 AND entry_date = $2 AND shift = $3
    `, [parsedStoreId, entry_date, shift]);

    let existingEntry = existingEntryRes.rows[0] || null;
    let savedItemsMap = {};

    if (existingEntry) {
      const itemsRes = await pool.query(`
        SELECT sei.*, si.name as item_name, si.item_code, sc.name as category_name
        FROM store_stock_entry_items sei
        JOIN store_items si ON sei.item_id = si.id
        LEFT JOIN store_categories sc ON si.category_id = sc.id
        WHERE sei.entry_id = $1
      `, [existingEntry.id]);

      itemsRes.rows.forEach(row => {
        savedItemsMap[row.item_id] = row;
      });
    }

    // 2. Query the active store items assigned to this branch
    const allItemsRes = await pool.query(`
      SELECT 
        si.id as item_id,
        si.name as item_name,
        si.arabic_name,
        si.item_code,
        si.primary_unit as unit,
        si.min_stock_level,
        si.last_purchase_price,
        sc.name as category_name,
        sc.icon as category_icon,
        COALESCE(inv.current_stock, 0) as current_inv_stock
      FROM store_items si
      LEFT JOIN store_categories sc ON si.category_id = sc.id
      LEFT JOIN store_inventory inv ON (inv.item_id = si.id AND inv.store_id = $1)
      WHERE si.status = 'Active'
        AND ($2::text IS NULL OR si.branches ? $2::text)
      ORDER BY sc.sort_order ASC, si.name ASC
    `, [parsedStoreId, ['Branch 1', 'Branch 2', 'Branch 3'].includes(store.branch) ? store.branch : null]);
    const entryDateStr = String(entry_date).slice(0, 10);

    // 3. For each item, resolve Previous Stock from last valid closing
    // If Day shift: previous is yesterday Night shift or last submitted entry
    // If Night shift: previous is today Day shift
    const sheetItems = [];
    const openings = await sheetOpenings(pool, {
      storeId: parsedStoreId,
      entryDate: entryDateStr,
      shift,
      items: allItemsRes.rows
        .filter(it => !savedItemsMap[it.item_id])
        .map(it => ({ item_id: it.item_id, current_stock: parseFloat(it.current_inv_stock) || 0 }))
    });

    for (const item of allItemsRes.rows) {
      if (savedItemsMap[item.item_id]) {
        // Use saved values from draft or submitted entry
        const saved = savedItemsMap[item.item_id];
        const prev = parseFloat(saved.previous_stock) || 0;
        const recv = parseFloat(saved.received_stock) || 0;
        const handover = parseFloat(saved.calculated_consumption ?? saved.handover_stock) || 0;
        const totalAvail = prev + recv;
        const remaining = parseFloat(saved.in_hand_stock) || 0;
        const excess = parseFloat(saved.excess_consumption) || 0;

        sheetItems.push({
          item_id: item.item_id,
          item_name: item.item_name,
          arabic_name: item.arabic_name,
          item_code: item.item_code,
          unit: saved.unit || item.unit,
          category_name: item.category_name,
          category_icon: item.category_icon,
          previous_stock: prev,
          received_stock: recv,
          purchased_received: recv,
          handover_stock: handover,
          in_hand_stock: remaining,
          // Counted In-Hand quantity as saved (the input of the Overhead / In-Hand column)
          in_hand_count: parseFloat(saved.in_hand_stock) || 0,
          is_saved: true,
          stock_applied: !!saved.stock_applied,
          base_available: totalAvail,
          current_stock: parseFloat(item.current_inv_stock) || 0,
          calculated_consumption: handover,
          excess_consumption: excess,
          unit_cost: parseFloat(saved.unit_cost || item.last_purchase_price) || 0,
          notes: saved.notes || ''
        });
      } else {
        // Previous Available = stock at the last count, Received = purchases recorded since,
        // Available = current stock of this branch store (Purchases shows the same figure).
        const opening = openings[item.item_id] || { previous: 0, received: 0, available: 0 };
        const prevStock = opening.previous;
        const autoReceived = opening.received;

        // Handover is NEVER autofilled — starts empty ('') for manual entry
        sheetItems.push({
          item_id: item.item_id,
          item_name: item.item_name,
          arabic_name: item.arabic_name,
          item_code: item.item_code,
          unit: item.unit,
          category_name: item.category_name,
          category_icon: item.category_icon,
          previous_stock: prevStock,
          received_stock: autoReceived,
          purchased_received: autoReceived,
          handover_stock: '',
          in_hand_stock: prevStock + autoReceived,
          in_hand_count: '',
          is_saved: false,
          stock_applied: false,
          base_available: opening.available,
          current_stock: parseFloat(item.current_inv_stock) || 0,
          calculated_consumption: 0,
          excess_consumption: 0,
          unit_cost: parseFloat(item.last_purchase_price) || 0,
          notes: ''
        });
      }
    }

    res.json({
      store,
      entry: existingEntry,
      is_submitted: existingEntry?.status === 'Submitted',
      items: sheetItems
    });
  } catch (err) {
    console.error('Error fetching sheet data:', err);
    res.status(500).json({ error: 'Failed to fetch sheet data: ' + err.message });
  }
});

// -------------------------------------------------------------
// POST /api/store/entries/save (Save Draft or Submit Shift)
// -------------------------------------------------------------
router.post('/save', authenticateToken, requireStoreRoles(['admin', 'developer', 'store man', 'data entry']), async (req, res) => {
  const { store_id: rawStoreId, branch, entry_date, shift, action, items, notes } = req.body;
  // partial: Save Item / Save Category / Save as Draft of the edited rows only — the rows
  // sent are saved and every other saved row of the sheet is kept as it is.
  const partial = req.body.partial === true || req.body.partial === 'true';

  if ((!rawStoreId && (!branch || branch === 'All')) || !entry_date || !shift) {
    return res.status(400).json({ error: 'Branch, entry date, and shift are required' });
  }

  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'At least one item row is required' });
  }

  const store_id = rawStoreId && rawStoreId !== 'All' ? parseInt(rawStoreId, 10) : await resolveBranchStoreId(pool, branch);
  if (!store_id) {
    return res.status(400).json({ error: 'Valid branch (Branch 1, Branch 2, or Branch 3) is required' });
  }

  const access = await enforceBranchAccess(req, res, { branch, store_id });
  if (!access.ok) return;

  const role = getRole(req);
  if (isOperationalStoreRole(role) && !isTodayOrYesterday(entry_date)) {
    return res.status(403).json({
      error: 'Entries older than yesterday are read-only for your role. You can only edit or submit today\'s and yesterday\'s entries.'
    });
  }

  const isSubmit = action?.toString().toUpperCase() === 'SUBMIT';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Check existing entry
    const existingCheck = await client.query(`
      SELECT * FROM store_stock_entries 
      WHERE store_id = $1 AND entry_date = $2 AND shift = $3
      FOR UPDATE
    `, [store_id, entry_date, shift]);

    let entry = existingCheck.rows[0];

    if (entry && entry.status === 'Submitted' && isSubmit) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This shift has already been submitted and finalized.' });
    }
    if (entry && entry.status === 'Submitted' && partial) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This shift has already been submitted. Reopen it before changing quantities.' });
    }
    if (partial && isSubmit) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Submit the whole sheet, not part of it.' });
    }

    const userName = req.user?.username || req.user?.name || 'Store Staff';
    const finalBranch = branch || req.user?.branch || 'Branch 1';

    let totalConsumptionVal = 0;

    if (!entry) {
      const entryNum = await generateEntryNumber(client);
      const insRes = await client.query(`
        INSERT INTO store_stock_entries (
          entry_number, store_id, branch, entry_date, shift, status,
          submitted_by_user_id, submitted_by_name, submitted_at, notes
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING *
      `, [
        entryNum, store_id, finalBranch, entry_date, shift,
        isSubmit ? 'Submitted' : 'Draft',
        req.user?.id || null, userName,
        isSubmit ? new Date() : null,
        notes || null
      ]);
      entry = insRes.rows[0];
    } else {
      const updRes = await client.query(`
        UPDATE store_stock_entries
        SET status = $1,
            submitted_by_user_id = CASE WHEN $2 = 'Submitted' THEN $3 ELSE submitted_by_user_id END,
            submitted_by_name = CASE WHEN $2 = 'Submitted' THEN $4 ELSE submitted_by_name END,
            submitted_at = CASE WHEN $2 = 'Submitted' THEN NOW() ELSE submitted_at END,
            notes = COALESCE($5, notes),
            updated_at = NOW()
        WHERE id = $6
        RETURNING *
      `, [
        isSubmit ? 'Submitted' : 'Draft',
        isSubmit ? 'Submitted' : 'Draft',
        req.user?.id || null, userName,
        notes || null,
        entry.id
      ]);
      entry = updRes.rows[0];
    }

    // 2. Rows already saved on this sheet (their old In-Hand is needed to apply edits as a
    //    difference). A full save drops only unsent rows that never moved the stock.
    const entryDateStr = String(entry_date).slice(0, 10);
    const oldRowsRes = await client.query(
      'SELECT * FROM store_stock_entry_items WHERE entry_id = $1 FOR UPDATE',
      [entry.id]
    );
    const oldRows = {};
    oldRowsRes.rows.forEach(r => { oldRows[r.item_id] = r; });
    if (!partial) {
      const sentIds = items.map(it => parseInt(it.item_id, 10)).filter(Number.isFinite);
      await client.query(
        'DELETE FROM store_stock_entry_items WHERE entry_id = $1 AND stock_applied = FALSE AND NOT (item_id = ANY($2::int[]))',
        [entry.id, sentIds]
      );
    }

    // 3. Insert fresh items and calculate remaining / consumed stock
    for (const it of items) {
      const oldRow = oldRows[it.item_id] || null;
      // A row that already moved the stock keeps the server's Previous Available (an earlier
      // count edit may have recalculated it since the sheet was loaded).
      const prev = oldRow && oldRow.stock_applied
        ? Math.max(0, parseFloat(oldRow.previous_stock) || 0)
        : Math.max(0, parseFloat(it.previous_stock) || 0);
      const recv = Math.max(0, parseFloat(it.received_stock) || 0);
      const totalAvailable = prev + recv;
      // Overhead / In-Hand: the quantity counted in hand is entered and
      //   Consumed = Total Available (previous + received) − In-Hand   (e.g. 10 − 9 = 1).
      // Older clients send the consumed (handover) quantity instead; both are accepted.
      const hasInHandCount = it.in_hand_count !== undefined && it.in_hand_count !== null && it.in_hand_count !== '';
      let inHand;
      let consumption;
      let excessConsumption;
      let handover;
      if (hasInHandCount) {
        inHand = Math.max(0, parseFloat(it.in_hand_count) || 0);
        consumption = Math.max(0, Math.round((totalAvailable - inHand) * 1000) / 1000);
        handover = consumption;
        excessConsumption = 0;
      } else {
        handover = Math.max(0, parseFloat(it.handover_stock !== undefined && it.handover_stock !== '' ? it.handover_stock : it.calculated_consumption) || 0);
        // Remaining Stock = Total Available - Handover (never negative)
        inHand = Math.max(0, totalAvailable - handover);
        consumption = handover;
        excessConsumption = Math.max(0, handover - totalAvailable);
      }
      const unitCost = parseFloat(it.unit_cost) || 0;
      const totalCost = Math.round(consumption * unitCost * 100) / 100;
      totalConsumptionVal += totalCost;

      // Move the inventory (first save: stock = In-Hand; edit: by the difference only)
      await applyStockCount(client, {
        storeId: store_id,
        itemId: it.item_id,
        entryNumber: entry.entry_number,
        entryDate: entryDateStr,
        shift,
        oldRow,
        inHand,
        received: recv,
        consumption,
        baseAvailable: it.base_available,
        unitCost,
        userName
      });

      await client.query(`
        INSERT INTO store_stock_entry_items (
          entry_id, item_id, unit, previous_stock, received_stock,
          in_hand_stock, calculated_consumption, handover_stock, excess_consumption, unit_cost, total_cost, notes,
          stock_applied, applied_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, TRUE, clock_timestamp())
        ON CONFLICT (entry_id, item_id) DO UPDATE SET
          stock_applied = TRUE, applied_at = COALESCE(store_stock_entry_items.applied_at, EXCLUDED.applied_at),
          unit = EXCLUDED.unit, previous_stock = EXCLUDED.previous_stock,
          received_stock = EXCLUDED.received_stock, in_hand_stock = EXCLUDED.in_hand_stock,
          calculated_consumption = EXCLUDED.calculated_consumption,
          handover_stock = EXCLUDED.handover_stock, excess_consumption = EXCLUDED.excess_consumption,
          unit_cost = EXCLUDED.unit_cost, total_cost = EXCLUDED.total_cost, notes = EXCLUDED.notes
      `, [
        entry.id, it.item_id, it.unit || 'KG',
        prev, recv, inHand, consumption, handover, excessConsumption, unitCost, totalCost, it.notes || null
      ]);

    }

    // Update totals on entry (from every saved row, so partial saves add up)
    const totalsRes = await client.query(`
      UPDATE store_stock_entries
      SET total_items = t.cnt,
          total_consumption_value = t.val
      FROM (SELECT COUNT(*)::int AS cnt, COALESCE(SUM(total_cost), 0) AS val
            FROM store_stock_entry_items WHERE entry_id = $1) t
      WHERE id = $1
      RETURNING total_items, total_consumption_value
    `, [entry.id]);
    totalConsumptionVal = parseFloat(totalsRes.rows[0]?.total_consumption_value) || totalConsumptionVal;

    await recordActivityLog(client, {
      module: 'Store',
      action: isSubmit ? 'STOCK_ENTRY_SUBMITTED' : 'STOCK_ENTRY_DRAFT_SAVED',
      entity_id: entry.id,
      entity_name: entry.entry_number,
      description: `${isSubmit ? 'Submitted' : 'Saved draft'} stock entry ${entry.entry_number} (${entry_date} ${shift})`,
      new_data: { store_id, branch: finalBranch, total_items: items.length, total_consumption_value: totalConsumptionVal },
      performed_by: userName,
      branch: finalBranch
    });

    await client.query('COMMIT');
    res.json({
      success: true,
      message: isSubmit
        ? 'Shift entry submitted. Stock is updated.'
        : (partial ? `${items.length} item(s) saved. Stock is updated.` : 'Saved. Stock is updated.'),
      entry_id: entry.id,
      saved_item_ids: items.map(it => it.item_id),
      status: isSubmit ? 'Submitted' : 'Draft'
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error saving shift entry:', err);
    res.status(500).json({ error: 'Failed to save shift entry: ' + err.message });
  } finally {
    client.release();
  }
});

// -------------------------------------------------------------
// GET /api/store/entries/history (List past submissions)
// -------------------------------------------------------------
router.get('/history', authenticateToken, requireStoreRoles(['admin', 'developer', 'management', 'management store', 'store man', 'data entry']), async (req, res) => {
  try {
    const { store_id, branch, from_date, to_date, status, shift } = req.query;
    const access = await enforceBranchAccess(req, res, { branch, store_id });
    if (!access.ok) return;

    let query = `
      SELECT 
        se.*,
        sl.name as store_name,
        sl.branch as store_branch
      FROM store_stock_entries se
      JOIN store_locations sl ON se.store_id = sl.id
      WHERE 1=1
    `;
    const params = [];

    if (access.allowedBranches) {
      params.push(access.allowedBranches);
      query += ` AND sl.branch = ANY($${params.length})`;
    }

    if (store_id && store_id !== 'All') {
      params.push(parseInt(store_id, 10));
      query += ` AND se.store_id = $${params.length}`;
    }

    if (branch && branch !== 'All') {
      params.push(branch);
      query += ` AND se.branch = $${params.length}`;
    }

    if (shift && shift !== 'All') {
      params.push(shift);
      query += ` AND se.shift = $${params.length}`;
    }

    if (status && status !== 'All') {
      params.push(status);
      query += ` AND se.status = $${params.length}`;
    }

    if (from_date) {
      params.push(from_date);
      query += ` AND se.entry_date >= $${params.length}`;
    }

    if (to_date) {
      params.push(to_date);
      query += ` AND se.entry_date <= $${params.length}`;
    }

    query += ' ORDER BY se.entry_date DESC, (CASE WHEN se.shift = \'Night\' THEN 2 ELSE 1 END) DESC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching entries history:', err);
    res.status(500).json({ error: 'Failed to fetch entries history' });
  }
});

// -------------------------------------------------------------
// GET /api/store/entries/:id (Detail view of single entry)
// -------------------------------------------------------------
router.get('/:id', authenticateToken, requireStoreRoles(['admin', 'developer', 'management', 'management store', 'store man', 'data entry']), async (req, res) => {
  const { id } = req.params;
  try {
    const entryRes = await pool.query(`
      SELECT se.*, sl.name as store_name, sl.branch as store_branch
      FROM store_stock_entries se
      JOIN store_locations sl ON se.store_id = sl.id
      WHERE se.id = $1
    `, [id]);

    if (entryRes.rows.length === 0) {
      return res.status(404).json({ error: 'Entry not found' });
    }

    const access = await enforceBranchAccess(req, res, { branch: entryRes.rows[0].store_branch, store_id: entryRes.rows[0].store_id });
    if (!access.ok) return;

    const itemsRes = await pool.query(`
      SELECT 
        sei.*,
        si.name as item_name,
        si.arabic_name,
        si.item_code,
        sc.name as category_name
      FROM store_stock_entry_items sei
      JOIN store_items si ON sei.item_id = si.id
      LEFT JOIN store_categories sc ON si.category_id = sc.id
      WHERE sei.entry_id = $1
      ORDER BY sc.sort_order ASC, si.name ASC
    `, [id]);

    res.json({
      entry: entryRes.rows[0],
      items: itemsRes.rows
    });
  } catch (err) {
    console.error('Error fetching entry details:', err);
    res.status(500).json({ error: 'Failed to fetch entry details' });
  }
});

// -------------------------------------------------------------
// POST /api/store/entries/:id/reopen (Admin / Manager Reopen with Audit Reason)
// -------------------------------------------------------------
router.post('/:id/reopen', authenticateToken, requireStoreRoles(['admin', 'developer', 'store man', 'data entry']), async (req, res) => {
  const { id } = req.params;
  const { reason } = req.body;

  if (!reason || !reason.trim()) {
    return res.status(400).json({ error: 'A mandatory reason is required to reopen a finalized shift' });
  }

  const userName = req.user?.username || req.user?.name || 'Staff';
  const role = getRole(req);

  try {
    const existingRes = await pool.query(
      'SELECT se.*, sl.branch as store_branch FROM store_stock_entries se JOIN store_locations sl ON se.store_id = sl.id WHERE se.id = $1',
      [id]
    );
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ error: 'Entry not found' });
    }
    const existing = existingRes.rows[0];

    const access = await enforceBranchAccess(req, res, { branch: existing.store_branch, store_id: existing.store_id });
    if (!access.ok) return;

    if (isOperationalStoreRole(role) && !isTodayOrYesterday(existing.entry_date)) {
      return res.status(403).json({
        error: 'You can only reopen today\'s and yesterday\'s entries. Entries older than yesterday are read-only.'
      });
    }

    if (existing.status !== 'Submitted') {
      return res.status(400).json({ error: 'Entry is not in Submitted status' });
    }

    const result = await pool.query(`
      UPDATE store_stock_entries
      SET status = 'Reopened',
          reopened_by_name = $1,
          reopened_at = NOW(),
          reopen_reason = $2,
          updated_at = NOW()
      WHERE id = $3 AND status = 'Submitted'
      RETURNING *
    `, [userName, reason.trim(), id]);

    await recordActivityLog(pool, {
      module: 'Store',
      action: 'STOCK_ENTRY_REOPENED',
      entity_id: id,
      entity_name: existing.entry_number,
      description: `Reopened stock entry ${existing.entry_number} (${existing.entry_date} ${existing.shift})`,
      reason: reason.trim(),
      performed_by: userName,
      branch: existing.store_branch
    });

    res.json({
      success: true,
      message: 'Shift entry reopened for corrections.',
      entry: result.rows[0]
    });
  } catch (err) {
    console.error('Error reopening entry:', err);
    res.status(500).json({ error: 'Failed to reopen entry' });
  }
});

module.exports = router;
