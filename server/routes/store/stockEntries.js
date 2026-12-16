const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { authenticateToken } = require('../../middleware/auth');
const { requireStoreRoles, enforceBranchAccess, resolveBranchStoreId, isTodayOrYesterday, getSaudiTodayAndYesterday, isOperationalStoreRole, getRole } = require('../../middleware/storeAuth');
const { recordActivityLog } = require('../activityLogs');
const { num, r3, stockMath } = require('./stockMath');
const { stockPositions, countBasis, saveCount, deleteCount, lockItems, latestPrices, withPurchasePrices, receivingEvents, refreshEntryTotals } = require('./stockLedger');

// Newly received items of an entry: what came in, at what price, and what became of it.
async function receivedBreakdown(db, { storeId, entryId, entryDate, shift }) {
  const res = await db.query(`
    SELECT sei.*, si.name AS item_name, si.item_code, si.arabic_name, si.consumption_unit, si.consumption_factor, sc.name AS category_name
    FROM store_stock_entry_items sei
    JOIN store_items si ON si.id = sei.item_id
    LEFT JOIN store_categories sc ON sc.id = si.category_id
    WHERE sei.entry_id = $1 AND sei.received_stock > 0
    ORDER BY sc.sort_order ASC NULLS LAST, si.name ASC
  `, [entryId]);
  return withPurchasePrices(db, { storeId, entryDate, shift, rows: res.rows });
}

const userNameOf = (req) => req.user?.username || req.user?.name || 'Store Staff';
const isBlank = (v) => v === '' || v === null;

// The user's unsaved rows of this sheet, and their other unfinished sheets of today / yesterday
async function draftsOf(db, { storeId, entryDate, shift, userName }) {
  const { today, yesterday } = getSaudiTodayAndYesterday();
  const res = await db.query(`
    SELECT d.data, d.unfinished, d.shift, to_char(d.entry_date, 'YYYY-MM-DD') AS entry_date,
           (d.entry_date = $2::date AND d.shift = $3) AS is_this
    FROM store_stock_entry_drafts d
    LEFT JOIN store_stock_entries se ON se.store_id = d.store_id AND se.entry_date = d.entry_date AND se.shift = d.shift
    WHERE d.store_id = $1 AND d.user_name = $4 AND COALESCE(se.status, 'Draft') <> 'Submitted'
      AND d.entry_date IN ($2::date, $5::date, $6::date)
    ORDER BY d.updated_at DESC
  `, [storeId, entryDate, shift, userName, today, yesterday]);
  return {
    draft: res.rows.find(r => r.is_this)?.data || null,
    unfinished: res.rows.filter(r => !r.is_this && r.unfinished).map(r => ({ entry_date: r.entry_date, shift: r.shift }))
  };
}

const badQuantity = (v) => v !== undefined && v !== null && v !== '' && !(Number.isFinite(Number(v)) && Number(v) >= 0);

// Helper to generate unique entry number (e.g. ENT-20261117-001)
async function generateEntryNumber(client) {
  const queryFn = client ? client.query.bind(client) : pool.query.bind(pool);
  // Two saves at the same moment take turns, so they never get the same number
  if (client) await queryFn("SELECT pg_advisory_xact_lock(hashtext('store_entry_number'))");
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
        si.consumption_unit,
        si.consumption_factor,
        si.min_stock_level,
        si.last_purchase_price,
        sc.name as category_name,
        sc.icon as category_icon,
        COALESCE(inv.current_stock, 0) as current_inv_stock,
        ARRAY(
          SELECT v.id FROM store_vendors v
          WHERE v.id = si.default_vendor_id OR EXISTS (SELECT 1 FROM store_vendor_items vi WHERE vi.item_id = si.id AND vi.vendor_id = v.id)
        ) as vendor_ids
      FROM store_items si
      LEFT JOIN store_categories sc ON si.category_id = sc.id
      LEFT JOIN store_inventory inv ON (inv.item_id = si.id AND inv.store_id = $1)
      WHERE si.status = 'Active'
        AND ($2::text IS NULL OR si.branches ? $2::text)
      ORDER BY sc.sort_order ASC NULLS LAST, sc.name ASC, si.name ASC
    `, [parsedStoreId, ['Branch 1', 'Branch 2', 'Branch 3'].includes(store.branch) ? store.branch : null]);
    const entryDateStr = String(entry_date).slice(0, 10);

    // 3. Previous / Received / Available of every item come from the stock ledger
    const sheetItems = [];
    const openings = await stockPositions(pool, {
      storeId: parsedStoreId,
      entryDate: entryDateStr,
      shift,
      items: allItemsRes.rows.map(it => ({
        item_id: it.item_id,
        seen: savedItemsMap[it.item_id]?.stock_applied ? savedItemsMap[it.item_id].covered_history_id : null
      }))
    });

    // The separate deliveries typed on this sheet (800, then 90), shown under Received
    const savedIds = Object.keys(savedItemsMap).map(Number);
    const receiving = savedIds.length > 0 ? await receivingEvents(pool, { storeId: parsedStoreId, itemIds: savedIds }) : {};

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
          consumption_unit: item.consumption_unit,
          consumption_factor: num(item.consumption_factor),
          category_name: item.category_name,
          vendor_ids: item.vendor_ids,
          category_icon: item.category_icon,
          previous_stock: prev,
          received_stock: recv,
          purchased_received: Math.max(0, r3(recv - num(saved.manual_received))),
          saved_received: recv,
          receipts: (receiving[item.item_id] || [])
            .filter(e => e.source === 'STOCK_ENTRY' && e.reference === existingEntry.entry_number)
            .map(({ quantity, at, user }) => ({ quantity, at, user })),
          handover_stock: handover,
          in_hand_stock: remaining,
          // Counted In-Hand quantity as saved (the input of the Overhead / In-Hand column)
          in_hand_count: parseFloat(saved.in_hand_stock) || 0,
          is_saved: true,
          stock_applied: !!saved.stock_applied,
          base_available: totalAvail,
          previous_manual: !!saved.previous_manual,
          surplus_stock: num(saved.surplus_stock),
          // Purchases recorded after this count was saved (on top of it until recounted)
          new_received: saved.stock_applied ? (openings[item.item_id]?.unseen || 0) : 0,
          ledger_seq: openings[item.item_id]?.ledger_seq || 0,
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
          consumption_unit: item.consumption_unit,
          consumption_factor: num(item.consumption_factor),
          category_name: item.category_name,
          vendor_ids: item.vendor_ids,
          category_icon: item.category_icon,
          previous_stock: prevStock,
          received_stock: autoReceived,
          purchased_received: autoReceived,
          saved_received: null,
          receipts: [],
          handover_stock: '',
          in_hand_stock: prevStock + autoReceived,
          in_hand_count: '',
          is_saved: false,
          stock_applied: false,
          base_available: opening.available,
          previous_manual: false,
          surplus_stock: 0,
          new_received: 0,
          ledger_seq: opening.ledger_seq || 0,
          current_stock: parseFloat(item.current_inv_stock) || 0,
          calculated_consumption: 0,
          excess_consumption: 0,
          unit_cost: parseFloat(item.last_purchase_price) || 0,
          notes: ''
        });
      }
    }

    // Prices of this branch only
    const prices = await latestPrices(pool, parsedStoreId);
    sheetItems.forEach(it => {
      it.last_price = prices[it.item_id] || null;
      if (!it.is_saved && it.last_price) it.unit_cost = it.last_price;
    });

    const vendorsRes = await pool.query(
      'SELECT id, name FROM store_vendors WHERE id = ANY($1::int[]) ORDER BY name ASC', [[...new Set(allItemsRes.rows.flatMap(r => r.vendor_ids))]]);

    res.json({
      store,
      vendors: vendorsRes.rows,
      ...await draftsOf(pool, { storeId: parsedStoreId, entryDate: entryDateStr, shift, userName: userNameOf(req) }),
      entry: existingEntry,
      is_submitted: existingEntry?.status === 'Submitted',
      items: sheetItems,
      received_breakdown: existingEntry
        ? await receivedBreakdown(pool, { storeId: parsedStoreId, entryId: existingEntry.id, entryDate: entryDateStr, shift })
        : []
    });
  } catch (err) {
    console.error('Error fetching sheet data:', err);
    res.status(500).json({ error: 'Failed to fetch sheet data: ' + err.message });
  }
});

// -------------------------------------------------------------
// PUT /api/store/entries/draft { branch, entry_date, shift, data: { rows, vendor, category }, unfinished }
// Keeps what the user typed but did not save yet. Never changes stock.
// -------------------------------------------------------------
router.put('/draft', authenticateToken, requireStoreRoles(['admin', 'developer', 'store man', 'data entry']), async (req, res) => {
  const { branch, entry_date: entryDate, shift, data } = req.body;
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(entryDate || '') && !Number.isNaN(Date.parse(entryDate));
  if (!branch || branch === 'All' || !validDate || !['Day', 'Night'].includes(shift)) {
    return res.status(400).json({ error: 'Branch, entry date, and shift are required' });
  }
  if (!data || !Array.isArray(data.rows) || JSON.stringify(data).length > 1024 * 1024) return res.status(400).json({ error: 'Invalid draft' });
  try {
    const access = await enforceBranchAccess(req, res, { branch });
    if (!access.ok) return undefined;
    if (isOperationalStoreRole(getRole(req)) && !isTodayOrYesterday(entryDate)) {
      return res.status(403).json({ error: 'Entries older than yesterday are read-only for your role.' });
    }
    const storeId = await resolveBranchStoreId(pool, branch);
    if (!storeId) return res.status(400).json({ error: 'Choose a branch' });
    await pool.query(`
      INSERT INTO store_stock_entry_drafts (store_id, entry_date, shift, user_name, data, unfinished)
      SELECT $1::int, $2::date, $3::varchar, $4::varchar, $5::jsonb, $6::boolean
      WHERE NOT EXISTS (SELECT 1 FROM store_stock_entries WHERE store_id = $1::int AND entry_date = $2::date AND shift = $3::varchar AND status = 'Submitted')
      ON CONFLICT (store_id, entry_date, shift, user_name)
      DO UPDATE SET data = EXCLUDED.data, unfinished = EXCLUDED.unfinished, updated_at = NOW()
    `, [storeId, entryDate, shift, userNameOf(req), JSON.stringify({ rows: data.rows, vendor: data.vendor ?? null, category: data.category ?? null }), req.body.unfinished === true]);
    return res.json({ success: true });
  } catch (err) {
    console.error('Error keeping the unsaved stock entry:', err);
    return res.status(500).json({ error: 'The unsaved quantities could not be kept' });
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

  const isSubmit = action?.toString().toUpperCase() === 'SUBMIT';
  // Submitting may send no rows when everything counted is already saved
  if (!Array.isArray(items) || (items.length === 0 && !isSubmit)) {
    return res.status(400).json({ error: 'At least one item row is required' });
  }
  if (!['Day', 'Night'].includes(shift)) {
    return res.status(400).json({ error: 'Shift must be Day or Night' });
  }
  if (String(entry_date).slice(0, 10) > getSaudiTodayAndYesterday().today) {
    return res.status(400).json({ error: 'Entry date cannot be in the future' });
  }
  if (items.some(it => !Number.isFinite(parseInt(it.item_id, 10))
      || [it.previous_stock, it.received_stock, it.in_hand_count, it.handover_stock].some(badQuantity))) {
    return res.status(400).json({ error: 'Quantities must be numbers of 0 or more' });
  }
  // Previous and In Hand are mandatory; an empty Receive is zero
  const nameOf = (it) => it.item_name || `Item #${it.item_id}`;
  const noPrevious = items.filter(it => isBlank(it.previous_stock) || (it.previous_manual === true && it.previous_stock === undefined));
  if (noPrevious.length > 0) return res.status(400).json({ error: `Enter Previous for: ${noPrevious.map(nameOf).join(', ')}` });
  const noInHand = items.filter(it => [it.in_hand_count, it.handover_stock, it.calculated_consumption].every(v => isBlank(v) || v === undefined));
  if (noInHand.length > 0) return res.status(400).json({ error: `Enter In Hand for: ${noInHand.map(nameOf).join(', ')}` });
  if (new Set(items.map(it => parseInt(it.item_id, 10))).size !== items.length) {
    return res.status(400).json({ error: 'The same item was sent twice' });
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
    if (entry && entry.status === 'Submitted') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This shift has already been submitted. Reopen it before changing quantities.' });
    }
    if (partial && isSubmit) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Submit the whole sheet, not part of it.' });
    }

    if (!entry && items.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Enter the In-Hand quantity of at least one item before submitting.' });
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

    // 3. Work out every row first: nothing is written while a surplus is unconfirmed
    // Received is sent as the new total of the shift. When the saved total is no longer the one
    // the sheet showed (another device added a delivery), saving would overwrite that delivery.
    // Sending the same total again (a retry after a lost reply) is fine.
    // No received_stock: Received comes from the receipts (Stock Add Entries and Purchases)
    const fromReceipts = (it) => it.received_stock === undefined || it.received_stock === null;
    const changedElsewhere = items.filter(it => {
      if (it.saved_received === undefined || fromReceipts(it)) return false;
      const old = oldRows[parseInt(it.item_id, 10)];
      if (!old || !old.stock_applied) return false;
      const seen = it.saved_received === null ? null : r3(it.saved_received);
      return r3(old.received_stock) !== seen && r3(old.received_stock) !== r3(it.received_stock);
    });
    if (changedElsewhere.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        code: 'RECEIVED_CHANGED',
        error: `Received was changed on another screen for: ${changedElsewhere.map(it => it.item_name || `Item #${it.item_id}`).join(', ')}. Reload the sheet and enter it again.`
      });
    }

    const rows = items.map(it => {
      const itemId = parseInt(it.item_id, 10);
      const oldRow = oldRows[itemId] || null;
      // Previous is what the user typed. Untouched on a saved row, the server's value is kept
      // (an earlier count edit may have recalculated it since the sheet was loaded).
      const previousManual = it.previous_manual === true;
      const previous = oldRow && oldRow.stock_applied && !previousManual ? num(oldRow.previous_stock) : num(it.previous_stock);
      const received = num(it.received_stock);
      const counted = it.in_hand_count !== undefined && it.in_hand_count !== null && it.in_hand_count !== '';
      let inHand;
      let excess = 0;
      if (counted) {
        inHand = num(it.in_hand_count);
      } else {
        // Older clients send the consumed (handover) quantity instead of In-Hand
        const handover = num(it.handover_stock !== undefined && it.handover_stock !== '' ? it.handover_stock : it.calculated_consumption);
        inHand = Math.max(0, r3(previous + received - handover));
        excess = Math.max(0, r3(handover - previous - received));
      }
      const ledgerSeq = it.ledger_seq === undefined || it.ledger_seq === null ? NaN : Number(it.ledger_seq);
      return {
        itemId, auto: fromReceipts(it), oldRow, previous, previousManual, received, receivedCorrection: it.received_correction === true, inHand, excess, ledgerSeq,
        unit: it.unit, unitCost: num(it.unit_cost), notes: it.notes,
        itemName: it.item_name || `Item #${itemId}`,
        // Every new delivery is saved with the price the user confirmed for it
        priceRequired: true, receivePrice: it.receive_price,
        surplus: stockMath({ previous, received, inHand }).surplus
      };
    });

    await lockItems(client, store_id, rows.map(r => r.itemId));
    for (const row of rows.filter(r => r.auto)) {
      const basis = await countBasis(client, { storeId: store_id, entryDate: entryDateStr, shift, row, oldRow: row.oldRow });
      if (!row.previousManual) row.previous = basis.previous;
      row.received = basis.received;
      row.surplus = stockMath(row).surplus;
    }

    // In-Hand above Previous + Received is either a typing mistake or a real surplus: the user
    // has to say so, and it is then recorded as a stock adjustment, never as consumption.
    const surplusRows = rows.filter(r => r.surplus > 0 && !(r.oldRow && num(r.oldRow.surplus_stock) >= r.surplus));
    if (surplusRows.length > 0 && req.body.accept_surplus !== true) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        code: 'SURPLUS_CONFIRM',
        error: `In-Hand is more than Previous + Received for: ${surplusRows.map(r => `${r.itemName} (+${r.surplus})`).join(', ')}. Correct it or confirm a stock adjustment.`,
        items: surplusRows.map(r => ({ item_id: r.itemId, item_name: r.itemName, surplus: r.surplus }))
      });
    }

    for (const row of rows) {
      await saveCount(client, {
        storeId: store_id, entry, entryDate: entryDateStr, shift, row, oldRow: row.oldRow, userName
      });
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

    if (isSubmit) {
      await client.query(
        'DELETE FROM store_stock_entry_drafts WHERE store_id = $1 AND entry_date = $2 AND shift = $3 AND user_name = $4',
        [store_id, entryDateStr, shift, userName]
      );
    }

    const breakdown = await receivedBreakdown(client, { storeId: store_id, entryId: entry.id, entryDate: entryDateStr, shift });
    await client.query('COMMIT');
    res.json({
      success: true,
      received_breakdown: breakdown,
      message: isSubmit
        ? 'Shift entry submitted. Stock is updated.'
        : (partial ? `${items.length} item(s) saved. Stock is updated.` : 'Saved. Stock is updated.'),
      entry_id: entry.id,
      saved_item_ids: items.map(it => it.item_id),
      status: isSubmit ? 'Submitted' : 'Draft'
    });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.status === 400) return res.status(400).json({ error: err.message, code: err.code });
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
        to_char(se.entry_date, 'YYYY-MM-DD') as entry_date,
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
      SELECT se.*, to_char(se.entry_date, 'YYYY-MM-DD') as entry_date, sl.name as store_name, sl.branch as store_branch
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
        si.consumption_unit,
        si.consumption_factor,
        si.name as item_name,
        si.arabic_name,
        si.item_code,
        sc.name as category_name
      FROM store_stock_entry_items sei
      JOIN store_items si ON sei.item_id = si.id
      LEFT JOIN store_categories sc ON si.category_id = sc.id
      WHERE sei.entry_id = $1
      ORDER BY sc.sort_order ASC NULLS LAST, sc.name ASC, si.name ASC
    `, [id]);

    res.json({
      entry: entryRes.rows[0],
      items: await withPurchasePrices(pool, {
        storeId: entryRes.rows[0].store_id,
        entryDate: entryRes.rows[0].entry_date,
        shift: entryRes.rows[0].shift,
        rows: itemsRes.rows
      })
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
      "SELECT se.*, to_char(se.entry_date, 'YYYY-MM-DD') as entry_date, sl.branch as store_branch FROM store_stock_entries se JOIN store_locations sl ON se.store_id = sl.id WHERE se.id = $1",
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

// -------------------------------------------------------------
// DELETE /api/store/entries/:id              (whole stock entry)
// DELETE /api/store/entries/:id/items/:itemId (one counted item)
// The stock, the next count and the monthly figures return to what they would be without it.
// Store users: not-submitted entries of today / yesterday only. Admin: any entry.
// -------------------------------------------------------------
async function removeCounts(req, res, itemId) {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || (itemId !== null && !Number.isFinite(itemId))) {
    return res.status(400).json({ error: 'Invalid stock entry' });
  }
  const userName = req.user?.username || req.user?.name || 'Staff';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const entryRes = await client.query(`
      SELECT se.*, to_char(se.entry_date, 'YYYY-MM-DD') AS entry_date, sl.branch AS store_branch
      FROM store_stock_entries se JOIN store_locations sl ON sl.id = se.store_id
      WHERE se.id = $1 FOR UPDATE OF se
    `, [id]);
    const entry = entryRes.rows[0];
    if (!entry) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Entry not found' });
    }
    const access = await enforceBranchAccess(req, res, { branch: entry.store_branch, store_id: entry.store_id });
    if (!access.ok) {
      await client.query('ROLLBACK');
      return undefined;
    }
    const operational = isOperationalStoreRole(getRole(req));
    if (operational && !isTodayOrYesterday(entry.entry_date)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Entries older than yesterday are read-only for your role.' });
    }
    if (entry.status === 'Submitted' && (operational || itemId !== null)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This shift has been submitted. Reopen it before deleting.' });
    }

    const rowsRes = await client.query(
      'SELECT * FROM store_stock_entry_items WHERE entry_id = $1 AND ($2::int IS NULL OR item_id = $2) ORDER BY item_id FOR UPDATE',
      [id, itemId]
    );
    if (itemId !== null && rowsRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'This item is not saved on the entry' });
    }
    await lockItems(client, entry.store_id, rowsRes.rows.map(r => r.item_id));
    for (const row of rowsRes.rows) {
      await deleteCount(client, {
        storeId: entry.store_id, entry, entryDate: entry.entry_date, shift: entry.shift, row, userName
      });
    }
    if (itemId === null) {
      await client.query('DELETE FROM store_stock_entries WHERE id = $1', [id]);
      await client.query(
        'DELETE FROM store_stock_entry_drafts WHERE store_id = $1 AND entry_date = $2 AND shift = $3 AND user_name = $4',
        [entry.store_id, entry.entry_date, entry.shift, userNameOf(req)]
      );
    } else await refreshEntryTotals(client, id);

    await recordActivityLog(client, {
      module: 'Store',
      action: itemId === null ? 'STOCK_ENTRY_DELETED' : 'STOCK_ENTRY_ITEM_DELETED',
      entity_id: id,
      entity_name: entry.entry_number,
      description: `Deleted ${itemId === null ? 'stock entry' : `item #${itemId} from stock entry`} ${entry.entry_number} (${entry.entry_date} ${entry.shift})`,
      old_data: rowsRes.rows.map(r => ({
        item_id: r.item_id, previous: r.previous_stock, received: r.received_stock, in_hand: r.in_hand_stock, consumed: r.calculated_consumption
      })),
      performed_by: userName,
      branch: entry.store_branch
    });
    await client.query('COMMIT');
    return res.json({ success: true, message: itemId === null ? 'Stock entry deleted. Stock is recalculated.' : 'Item count deleted. Stock is recalculated.' });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error deleting stock entry:', err);
    return res.status(500).json({ error: 'Failed to delete: ' + err.message });
  } finally {
    client.release();
  }
}
router.delete('/:id/items/:itemId', authenticateToken, requireStoreRoles(['admin', 'developer', 'store man', 'data entry']),
  (req, res) => removeCounts(req, res, parseInt(req.params.itemId, 10)));
router.delete('/:id', authenticateToken, requireStoreRoles(['admin', 'developer', 'store man', 'data entry']),
  (req, res) => removeCounts(req, res, null));

module.exports = router;
