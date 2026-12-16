// Store stock ledger: the only place that moves store_inventory for purchases and stock
// counts, and the only place that works out Previous / Received / Available.
//
// Rules
//   Total Available = Previous + Received
//   Consumed        = Total Available − In-Hand (never negative; a surplus is an adjustment)
//   Current stock   = In-Hand of the latest count + movements that count did not include
//
// Every stock change is one row of store_stock_history, so current_stock is always the sum
// of the history. A count remembers the last history row it included (covered_history_id):
// a purchase recorded later stays on top of it until the item is counted again, and then
// it is included once. This is what stops received stock being counted twice on an edit.
//
// Changing, adding or deleting a count that has a later count does not change current stock
// (the later count is still the truth); it only moves consumption between the two counts.

// Goods typed into Received without a purchase are receipts of their own: each one is a
// MANUAL_RECEIPT row of its count's entry, and a correction is a MANUAL_RECEIPT_EDIT row.
// A second delivery is added to the first one; no receipt is ever overwritten.
// Stock added outside a count (STOCK_RECEIPT) works exactly like a purchase (PURCHASE_RECEIPT).
// Editing or deleting a receipt writes a correction row (…_EDIT / …_DELETED) whose origin_id is
// the receipt: it belongs to the same date and to the same count as the receipt itself.

const { num, r2, r3, r4, stockMath, confirmedPrice } = require('./stockMath');

const SHIFT_ORDER_SQL = "(CASE WHEN se.shift = 'Night' THEN 2 ELSE 1 END)";
const shiftOrder = (shift) => (String(shift) === 'Night' ? 2 : 1);
const MAX_ID = '9223372036854775807';

// The store each canonical branch works with (same choice as resolveBranchStoreId).
const PRIMARY_STORES_SQL = `
  SELECT DISTINCT ON (branch) id, branch
  FROM store_locations
  WHERE branch IN ('Branch 1', 'Branch 2', 'Branch 3')
  ORDER BY branch, is_active DESC, id ASC
`;

// Net stock change of a history row. Older SHIFT_CONSUMPTION rows stored −consumption as
// quantity_change while the stock was set to the counted quantity, so before/after is used.
const NET_CHANGE_SQL = `(CASE WHEN sh.movement_type = 'SHIFT_CONSUMPTION' THEN sh.stock_after - sh.stock_before ELSE sh.quantity_change END)`;
const BUSINESS_DATE_SQL = `COALESCE(sh.business_date, (sh.created_at AT TIME ZONE 'Asia/Riyadh')::date)`;
// Movements written by stock counts (reference_id = entry number); everything else is a
// purchase receipt, manual adjustment or transfer.
const IS_COUNT_SQL = `(sh.movement_type IN ('SHIFT_CONSUMPTION', 'STOCK_COUNT', 'STOCK_COUNT_EDIT', 'STOCK_COUNT_RECALC', 'STOCK_COUNT_DELETED', 'MANUAL_RECEIPT', 'MANUAL_RECEIPT_EDIT', 'MANUAL_RECEIPT_DELETED'))`;
// Receipts that are not part of a count, with their corrections.
const IS_RECEIPT_SQL = `(sh.movement_type IN ('PURCHASE_RECEIPT', 'PURCHASE_EDIT', 'PURCHASE_DELETED', 'STOCK_RECEIPT', 'STOCK_RECEIPT_EDIT', 'STOCK_RECEIPT_DELETED'))`;
const IS_STOCK_ADD_SQL = `(sh.movement_type IN ('STOCK_RECEIPT', 'STOCK_RECEIPT_EDIT', 'STOCK_RECEIPT_DELETED'))`;

// Locks the item's stock row (created at 0 if missing) and returns the current stock.
async function lockInventory(client, storeId, itemId) {
  await client.query(
    `INSERT INTO store_inventory (store_id, item_id, current_stock, min_stock_level, updated_at)
     VALUES ($1, $2, 0, (SELECT min_stock_level FROM store_items WHERE id = $2), NOW()) ON CONFLICT (store_id, item_id) DO NOTHING`,
    [storeId, itemId]
  );
  const res = await client.query(
    'SELECT current_stock FROM store_inventory WHERE store_id = $1 AND item_id = $2 FOR UPDATE',
    [storeId, itemId]
  );
  return num(res.rows[0].current_stock);
}

// Lock several items in one fixed order, so two saves can never deadlock each other.
async function lockItems(client, storeId, itemIds) {
  const ids = Array.from(new Set(itemIds.map(Number))).sort((a, b) => a - b);
  for (const id of ids) await lockInventory(client, storeId, id);
}

async function setStock(client, storeId, itemId, quantity) {
  await client.query(
    'UPDATE store_inventory SET current_stock = $1, updated_at = NOW() WHERE store_id = $2 AND item_id = $3',
    [quantity, storeId, itemId]
  );
}

async function writeHistory(client, h) {
  await client.query(`
    INSERT INTO store_stock_history (
      store_id, item_id, movement_type, reference_id, quantity_change,
      stock_before, stock_after, unit_price, total_value, performed_by_name, reason, business_date, origin_id, request_key, price_confirmed
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
  `, [
    h.storeId, h.itemId, h.type, h.reference || null, r3(h.change),
    r3(h.before), r3(h.after), h.unitPrice || 0, r2(h.value || 0), h.userName || 'System', h.reason || null, h.businessDate, h.originId || null, h.requestKey || null, h.priceConfirmed === true
  ]);
}

/**
 * Purchase prices per stock unit (a select): every delivery that still exists and whose price is
 * known: a purchase line, or a delivery priced by the user. Corrections change the price and
 * quantity of their delivery. Columns: id, store_id, item_id, bdate, unit_price.
 * `where` limits the deliveries (alias sh).
 */
const priceEventsSql = (where = 'TRUE') => `
  SELECT sh.id, sh.store_id, sh.item_id, ${BUSINESS_DATE_SQL} AS bdate, COALESCE(c.price, sh.unit_price) AS unit_price
  FROM store_stock_history sh
  LEFT JOIN LATERAL (
    SELECT SUM(x.quantity_change) AS quantity, BOOL_OR(x.price_confirmed) AS confirmed,
           (ARRAY_AGG(x.unit_price ORDER BY x.id DESC) FILTER (WHERE x.unit_price > 0 AND x.movement_type LIKE '%EDIT'))[1] AS price
    FROM store_stock_history x WHERE x.origin_id = sh.id
  ) c ON TRUE
  WHERE ${where} AND sh.origin_id IS NULL
    AND (sh.movement_type = 'PURCHASE_RECEIPT'
      OR (sh.movement_type IN ('STOCK_RECEIPT', 'MANUAL_RECEIPT') AND (sh.price_confirmed OR c.confirmed)))
    AND sh.quantity_change + COALESCE(c.quantity, 0) > 0 AND COALESCE(c.price, sh.unit_price) > 0
    AND (sh.movement_type <> 'MANUAL_RECEIPT' OR EXISTS (
      SELECT 1 FROM store_stock_entry_items sei JOIN store_stock_entries se ON se.id = sei.entry_id
      WHERE se.entry_number = sh.reference_id AND sei.item_id = sh.item_id AND sei.manual_received > 0))`;

/** The latest price of every item in every store: store_id, item_id, unit_price (a select). */
const latestPricesSql = (where) => `
  SELECT DISTINCT ON (pe.store_id, pe.item_id) pe.store_id, pe.item_id, pe.unit_price
  FROM (${priceEventsSql(where)}) pe ORDER BY pe.store_id, pe.item_id, pe.bdate DESC, pe.id DESC`;

/** { [item_id]: latest purchase price per stock unit in this store } */
async function latestPrices(db, storeId, itemId = null) {
  const res = await db.query(latestPricesSql('sh.store_id = $1 AND ($2::int IS NULL OR sh.item_id = $2)'), [storeId, itemId]);
  return Object.fromEntries(res.rows.map(r => [r.item_id, num(r.unit_price)]));
}

/** The item's own cost price = its newest recorded price that still exists (any branch). */
async function refreshLastPrice(client, itemId) {
  await client.query(`
    UPDATE store_items si SET last_purchase_price = l.unit_price, updated_at = NOW()
    FROM (SELECT pe.unit_price FROM (${priceEventsSql('sh.item_id = $1')}) pe ORDER BY pe.id DESC LIMIT 1) l
    WHERE si.id = $1
  `, [itemId]);
}

/**
 * Stock position of items just before the count of (entryDate, shift).
 * items: [{ item_id, seen }] — seen = last history id to include (null = everything so far).
 * Per item returns:
 *   book        stock on the books just before this count (never from this count itself)
 *   received    purchases since the previous count (no previous count: on this date)
 *   previous    book − received
 *   available   previous + received
 *   pending     movements this count does not include (recorded after `seen` or dated later)
 *   unseen      purchases dated up to entryDate but recorded after `seen`
 *   ledger_seq  last history id of the item
 */
async function stockPositions(db, { storeId, entryDate, shift, items }) {
  const result = {};
  if (!items || items.length === 0) return result;
  const res = await db.query(`
    WITH req AS (
      SELECT DISTINCT ON (x.item_id) x.item_id, COALESCE(x.seen, ${MAX_ID}) AS seen
      FROM jsonb_to_recordset($2::jsonb) AS x(item_id int, seen bigint)
    ),
    prev AS (
      SELECT DISTINCT ON (sei.item_id) sei.item_id, se.entry_date,
             COALESCE(sei.covered_history_id, ${MAX_ID}) AS covered
      FROM store_stock_entry_items sei
      JOIN store_stock_entries se ON se.id = sei.entry_id
      JOIN req ON req.item_id = sei.item_id
      WHERE se.store_id = $1 AND sei.stock_applied = TRUE
        AND (se.entry_date < $3::date OR (se.entry_date = $3::date AND ${SHIFT_ORDER_SQL} < $4))
      ORDER BY sei.item_id, se.entry_date DESC, ${SHIFT_ORDER_SQL} DESC
    ),
    later AS (
      SELECT DISTINCT sei.item_id
      FROM store_stock_entry_items sei
      JOIN store_stock_entries se ON se.id = sei.entry_id
      JOIN req ON req.item_id = sei.item_id
      WHERE se.store_id = $1 AND sei.stock_applied = TRUE
        AND (se.entry_date > $3::date OR (se.entry_date = $3::date AND ${SHIFT_ORDER_SQL} > $4))
    ),
    h AS (
      SELECT sh.item_id, sh.id AS row_id, COALESCE(sh.origin_id, sh.id) AS id, ${IS_RECEIPT_SQL} AS is_receipt, sh.total_value, ${NET_CHANGE_SQL} AS net,
             ${BUSINESS_DATE_SQL} AS bdate, ${IS_COUNT_SQL} AS is_count, ${SHIFT_ORDER_SQL} AS ord
      FROM store_stock_history sh
      JOIN req ON req.item_id = sh.item_id
      LEFT JOIN store_stock_entries se ON ${IS_COUNT_SQL} AND se.entry_number = sh.reference_id
      WHERE sh.store_id = $1
    ),
    marks AS (
      SELECT h.*,
        (NOT h.is_count AND (h.id > req.seen OR h.bdate > $3::date)) AS is_pending,
        (h.is_count AND (h.bdate > $3::date OR (h.bdate = $3::date AND h.ord >= $4))) AS is_after,
        (h.is_receipt AND h.bdate <= $3::date AND h.id <= req.seen
          AND (p.item_id IS NULL OR h.id > p.covered OR h.bdate > p.entry_date)) AS is_new_receipt,
        (h.is_receipt AND h.bdate <= $3::date AND h.id > req.seen) AS is_unseen,
        (p.item_id IS NULL) AS no_prev
      FROM h
      JOIN req ON req.item_id = h.item_id
      LEFT JOIN prev p ON p.item_id = h.item_id
    ),
    agg AS (
      SELECT item_id, MAX(row_id) AS ledger_seq,
        SUM(net) FILTER (WHERE is_pending) AS pending,
        SUM(net) FILTER (WHERE is_after) AS after_counts,
        SUM(net) FILTER (WHERE is_new_receipt AND (NOT no_prev OR bdate = $3::date)) AS received,
        SUM(total_value) FILTER (WHERE is_new_receipt AND (NOT no_prev OR bdate = $3::date)) AS received_value,
        SUM(net) FILTER (WHERE is_new_receipt) AS received_any,
        SUM(net) FILTER (WHERE is_unseen) AS unseen
      FROM marks GROUP BY item_id
    )
    SELECT req.item_id, COALESCE(inv.current_stock, 0) AS current_stock,
           a.ledger_seq, a.pending, a.after_counts, a.received, a.received_value, a.received_any, a.unseen,
           (l.item_id IS NOT NULL) AS has_later
    FROM req
    LEFT JOIN store_inventory inv ON inv.store_id = $1 AND inv.item_id = req.item_id
    LEFT JOIN agg a ON a.item_id = req.item_id
    LEFT JOIN later l ON l.item_id = req.item_id
  `, [storeId, JSON.stringify(items.map(i => ({ item_id: i.item_id, seen: i.seen ?? null }))), entryDate, shiftOrder(shift)]);

  for (const row of res.rows) {
    const pending = r3(row.pending);
    const book = r3(num(row.current_stock) - pending - num(row.after_counts));
    const available = Math.max(0, book);
    const received = Math.min(available, Math.max(0, r3(row.received)));
    result[row.item_id] = {
      book,
      available,
      received,
      previous: r3(available - received),
      purchased: r3(row.received),
      purchased_value: r2(row.received_value),
      purchased_any: r3(row.received_any),
      pending,
      unseen: row.has_later ? 0 : r3(row.unseen),
      has_later: row.has_later,
      ledger_seq: num(row.ledger_seq)
    };
  }
  return result;
}

async function positionOf(db, { storeId, itemId, entryDate, shift, seen }) {
  const map = await stockPositions(db, { storeId, entryDate, shift, items: [{ item_id: itemId, seen }] });
  return map[itemId];
}

// First applied count of the same item after (entryDate, shift), if any.
async function findLaterRow(client, storeId, itemId, entryDate, shift) {
  const res = await client.query(`
    SELECT sei.*, se.entry_number, to_char(se.entry_date, 'YYYY-MM-DD') AS entry_date_str, se.shift AS entry_shift
    FROM store_stock_entry_items sei
    JOIN store_stock_entries se ON se.id = sei.entry_id
    WHERE se.store_id = $1 AND sei.item_id = $2 AND sei.stock_applied = TRUE
      AND (se.entry_date > $3::date OR (se.entry_date = $3::date AND ${SHIFT_ORDER_SQL} > $4))
    ORDER BY se.entry_date ASC, ${SHIFT_ORDER_SQL} ASC
    LIMIT 1
    FOR UPDATE OF sei
  `, [storeId, itemId, entryDate, shiftOrder(shift)]);
  return res.rows[0] || null;
}

async function refreshEntryTotals(client, entryId) {
  await client.query(`
    UPDATE store_stock_entries
    SET total_items = t.cnt, total_consumption_value = t.val, updated_at = NOW()
    FROM (SELECT COUNT(*)::int AS cnt, COALESCE(SUM(total_cost), 0) AS val
          FROM store_stock_entry_items WHERE entry_id = $1) t
    WHERE id = $1
  `, [entryId]);
}

// Re-derive a later count. Its In-Hand stays as it was counted.
async function updateLaterRow(client, later, { previous, received, keepManual = false }) {
  const m = stockMath({ previous, received, inHand: later.in_hand_stock });
  await client.query(`
    UPDATE store_stock_entry_items
    SET previous_stock = $1, received_stock = $2, calculated_consumption = $3, handover_stock = $3,
        excess_consumption = 0, surplus_stock = $4, total_cost = $5, previous_manual = (previous_manual AND $7)
    WHERE id = $6
  `, [m.previous, m.received, m.consumed, m.surplus, r2(m.consumed * num(later.unit_cost)), later.id, keepManual]);
  await refreshEntryTotals(client, later.entry_id);
}

// A count was added before, or removed from before, `later`: its Previous and Received are
// worked out again from the books.
async function relinkLaterRow(client, storeId, later) {
  const pos = await positionOf(client, {
    storeId, itemId: later.item_id, entryDate: later.entry_date_str, shift: later.entry_shift, seen: later.covered_history_id
  });
  await updateLaterRow(client, later, {
    previous: pos.previous, received: r3(pos.received + num(later.manual_received))
  });
}

async function writeLaterRecalc(client, { storeId, itemId, later, change, stockNow, userName, reason }) {
  if (change === 0) return;
  await writeHistory(client, {
    storeId, itemId, type: 'STOCK_COUNT_RECALC', reference: later.entry_number, change: -change,
    before: stockNow, after: stockNow, userName, businessDate: later.entry_date_str, reason
  });
}

// "Last count" columns of the stock row = the latest count that exists.
async function refreshLastCount(client, storeId, itemId) {
  await client.query(`
    UPDATE store_inventory inv
    SET last_closing_stock = COALESCE(l.in_hand_stock, 0), last_consumption = COALESCE(l.calculated_consumption, 0),
        last_entry_date = l.entry_date, last_entry_shift = l.shift, updated_at = NOW()
    FROM (SELECT 1) one
    LEFT JOIN LATERAL (
      SELECT sei.in_hand_stock, sei.calculated_consumption, se.entry_date, se.shift
      FROM store_stock_entry_items sei JOIN store_stock_entries se ON se.id = sei.entry_id
      WHERE se.store_id = $1 AND sei.item_id = $2 AND sei.stock_applied = TRUE
      ORDER BY se.entry_date DESC, ${SHIFT_ORDER_SQL} DESC LIMIT 1
    ) l ON TRUE
    WHERE inv.store_id = $1 AND inv.item_id = $2
  `, [storeId, itemId]);
}

// The history rows of one count: what was received without a purchase, and the rest (consumed,
// surplus, corrections). Together they are exactly `change`. The order keeps the balance from
// passing below zero in between. moved = false when a later count already sets the stock.
async function writeCountMoves(client, { base, change, receipt, isNewReceipt, receiptRow = {}, count, stockNow, moved, alwaysCount }) {
  let balance = stockNow;
  const write = async (row) => {
    const before = balance;
    if (moved) balance = r3(balance + row.change);
    await writeHistory(client, { ...base, ...row, before, after: balance });
  };
  const rest = r3(change - receipt);
  const writeReceipt = () => (receipt === 0 ? null : write({
    type: isNewReceipt ? 'MANUAL_RECEIPT' : 'MANUAL_RECEIPT_EDIT', change: receipt, unitPrice: count.unitPrice,
    value: receipt * num(count.unitPrice),
    reason: isNewReceipt ? `Received ${receipt} (typed in Stock Entry)` : `Received corrected by ${receipt > 0 ? '+' : ''}${receipt}`,
    ...receiptRow
  }));
  if (receipt > 0) await writeReceipt();
  if (rest !== 0 || alwaysCount) await write({ ...count, change: rest });
  if (receipt < 0) await writeReceipt();
}

/**
 * What a count includes and what the books say just before it. A new In-Hand includes what the
 * sheet had loaded when it was counted; saving without a new count keeps what it included.
 * previous / received: the figures of this count from the books (no typed values).
 */
async function countBasis(client, { storeId, entryDate, shift, row, oldRow }) {
  const applied = oldRow && oldRow.stock_applied ? oldRow : null;
  const maxRes = await client.query(
    'SELECT COALESCE(MAX(id), 0) AS id FROM store_stock_history WHERE store_id = $1 AND item_id = $2',
    [storeId, row.itemId]
  );
  const maxId = num(maxRes.rows[0].id);
  let covered = maxId;
  if (Number.isFinite(row.ledgerSeq)) {
    covered = Math.min(maxId, Math.max(0, row.ledgerSeq));
  } else if (applied && num(applied.in_hand_stock) === r3(row.inHand) && applied.covered_history_id !== null) {
    covered = num(applied.covered_history_id);
  }
  const pos = await positionOf(client, { storeId, itemId: row.itemId, entryDate, shift, seen: covered });
  return { covered, pos, previous: pos.previous, received: r3(pos.received + (applied ? num(applied.manual_received) : 0)) };
}

/**
 * Save one counted row and bring the stock in line with it (create and edit are the same
 * operation). entry: { id, entry_number }, row: { itemId, unit, previous, previousManual,
 * received, receivedCorrection, inHand, unitCost, notes, excess, ledgerSeq }, oldRow: the saved
 * row or null.
 */
async function saveCount(client, { storeId, entry, entryDate, shift, row, oldRow, userName }) {
  const { itemId } = row;
  const m = stockMath({ previous: row.previous, received: row.received, inHand: row.inHand });
  const stockNow = await lockInventory(client, storeId, itemId);
  const oldInHand = oldRow && oldRow.stock_applied ? num(oldRow.in_hand_stock) : null;

  const { covered, pos } = await countBasis(client, { storeId, entryDate, shift, row, oldRow });
  const later = await findLaterRow(client, storeId, itemId, entryDate, shift);

  // Purchases are already in the stock. A Received below them would turn the difference into a
  // false surplus or a false consumption.
  const receivedChanged = oldInHand === null || r3(oldRow.received_stock) !== m.received;
  if (receivedChanged && !row.previousManual && m.received < pos.received) {
    const err = new Error(`Received of ${row.itemName || `item #${itemId}`} cannot be less than the ${pos.received} already received (Purchases and Stock Add Entries).`);
    err.status = 400;
    throw err;
  }
  // Received typed above what Purchases has = goods that came without a purchase. On the first
  // count of an item, deliveries of earlier days are in Previous, unless they were typed as Received.
  const inPrevious = Math.min(m.previous, Math.max(0, r3(pos.purchased_any - pos.purchased)));
  const manualReceived = Math.max(0, r3(m.received - Math.max(0, pos.purchased_any - inPrevious)));
  const receipt = r3(manualReceived - (oldInHand !== null ? num(oldRow.manual_received) : 0));
  // A new delivery needs the price the user confirmed for it. It was typed for price.quantity; the
  // part that is really new keeps the same price per unit.
  const isNewReceipt = receipt > 0 && !row.receivedCorrection;
  let { unitCost, receiptRow } = row;
  if (isNewReceipt && row.priceRequired) {
    const typedFor = num(row.receivePrice?.quantity) > 0 ? r3(row.receivePrice.quantity) : receipt;
    const price = confirmedPrice(row.receivePrice, typedFor);
    if (!price) {
      const err = new Error(`Enter the purchase price of ${receipt} ${row.unit || ''} ${row.itemName || `item #${itemId}`} received.`);
      err.status = 400;
      err.code = 'PRICE_REQUIRED';
      throw err;
    }
    unitCost = price.unitPrice;
    receiptRow = { priceConfirmed: true, unitPrice: price.unitPrice, value: typedFor === receipt ? price.totalPrice : r2(receipt * price.unitPrice) };
  }

  let change;
  let stockAfter = stockNow;
  if (later) {
    change = r3(oldInHand !== null ? m.inHand - oldInHand : m.inHand - pos.book);
  } else {
    stockAfter = Math.max(0, r3(m.inHand + pos.pending));
    change = r3(stockAfter - stockNow);
    await setStock(client, storeId, itemId, stockAfter);
  }

  if (change !== 0 || receipt !== 0 || oldInHand === null) {
    await writeCountMoves(client, {
      base: { storeId, itemId, reference: entry.entry_number, userName, businessDate: entryDate },
      change, receipt, isNewReceipt, receiptRow, stockNow, moved: !later,
      alwaysCount: oldInHand === null,
      count: {
        type: oldInHand === null ? 'STOCK_COUNT' : 'STOCK_COUNT_EDIT', unitPrice: unitCost,
        value: m.consumed * num(unitCost),
        reason: oldInHand === null
          ? `Stock entry ${entryDate} ${shift}: In-Hand ${m.inHand}, consumed ${m.consumed}${m.surplus ? `, surplus ${m.surplus}` : ''}`
          : `Stock entry ${entryDate} ${shift} edited: In-Hand ${oldInHand} → ${m.inHand}, consumed ${num(oldRow.calculated_consumption)} → ${m.consumed}`
      }
    });
    if (later) {
      await writeLaterRecalc(client, {
        storeId, itemId, later, change, stockNow, userName, reason: `Recalculated after the ${entryDate} ${shift} count changed`
      });
    }
  }

  await client.query(`
    INSERT INTO store_stock_entry_items (
      entry_id, item_id, unit, previous_stock, received_stock, in_hand_stock, calculated_consumption,
      handover_stock, excess_consumption, surplus_stock, manual_received, previous_manual, covered_history_id,
      unit_cost, total_cost, notes, stock_applied, applied_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9, $10, $11, $12, $13, $14, $15, TRUE, clock_timestamp())
    ON CONFLICT (entry_id, item_id) DO UPDATE SET
      unit = EXCLUDED.unit, previous_stock = EXCLUDED.previous_stock, received_stock = EXCLUDED.received_stock,
      in_hand_stock = EXCLUDED.in_hand_stock, calculated_consumption = EXCLUDED.calculated_consumption,
      handover_stock = EXCLUDED.handover_stock, excess_consumption = EXCLUDED.excess_consumption,
      surplus_stock = EXCLUDED.surplus_stock, manual_received = EXCLUDED.manual_received,
      previous_manual = EXCLUDED.previous_manual, covered_history_id = EXCLUDED.covered_history_id,
      unit_cost = EXCLUDED.unit_cost, total_cost = EXCLUDED.total_cost, notes = EXCLUDED.notes,
      stock_applied = TRUE, applied_at = EXCLUDED.applied_at
  `, [
    entry.id, itemId, row.unit || 'KG', m.previous, m.received, m.inHand, m.consumed, row.excess || 0, m.surplus,
    manualReceived, !!row.previousManual, covered,
    num(unitCost), r2(m.consumed * num(unitCost)), row.notes || null
  ]);
  if (receiptRow?.priceConfirmed) await refreshLastPrice(client, itemId);

  if (later) {
    if (oldInHand === null) {
      await relinkLaterRow(client, storeId, later);
    } else if (change !== 0 && !later.previous_manual) {
      await updateLaterRow(client, later, {
        previous: r3(num(later.previous_stock) + change), received: later.received_stock
      });
    }
  }
  await refreshLastCount(client, storeId, itemId);
  return { stockBefore: stockNow, stockAfter, ...m };
}

/** Delete one counted row: the stock returns to what it was without this count. */
async function deleteCount(client, { storeId, entry, entryDate, shift, row, userName }) {
  const itemId = row.item_id;
  const stockNow = await lockInventory(client, storeId, itemId);
  await client.query('DELETE FROM store_stock_entry_items WHERE id = $1', [row.id]);
  if (!row.stock_applied) return;

  const sumRes = await client.query(`
    SELECT COALESCE(SUM(${NET_CHANGE_SQL}), 0) AS net,
           COALESCE(SUM(sh.quantity_change) FILTER (WHERE sh.movement_type IN ('MANUAL_RECEIPT', 'MANUAL_RECEIPT_EDIT', 'MANUAL_RECEIPT_DELETED')), 0) AS receipts
    FROM store_stock_history sh
    WHERE sh.store_id = $1 AND sh.item_id = $2 AND sh.reference_id = $3 AND ${IS_COUNT_SQL}
  `, [storeId, itemId, entry.entry_number]);
  let change = r3(-num(sumRes.rows[0].net));
  const later = await findLaterRow(client, storeId, itemId, entryDate, shift);
  let stockAfter = stockNow;
  if (!later) {
    stockAfter = Math.max(0, r3(stockNow + change));
    change = r3(stockAfter - stockNow);
    await setStock(client, storeId, itemId, stockAfter);
  }
  await writeCountMoves(client, {
    base: { storeId, itemId, reference: entry.entry_number, userName, businessDate: entryDate },
    change, receipt: r3(-num(sumRes.rows[0].receipts)), isNewReceipt: false, stockNow, moved: !later, alwaysCount: true,
    count: { type: 'STOCK_COUNT_DELETED', reason: `Stock entry ${entryDate} ${shift} deleted (In-Hand was ${num(row.in_hand_stock)})` }
  });
  if (later) {
    await writeLaterRecalc(client, {
      storeId, itemId, later, change, stockNow, userName, reason: `Recalculated after the ${entryDate} ${shift} count was deleted`
    });
    await relinkLaterRow(client, storeId, later);
  }
  await refreshLastCount(client, storeId, itemId);
  if (num(row.manual_received) > 0) await refreshLastPrice(client, itemId);
}

/** Add one receipt (purchase line, or stock added by hand) to the stock. Returns the quantity before it. */
async function receivePurchase(client, { type = 'PURCHASE_RECEIPT', storeId, itemId, quantity, unitPrice, totalPrice, reference, userName, reason, businessDate, requestKey, priceConfirmed }) {
  const before = await lockInventory(client, storeId, itemId);
  const after = r3(before + quantity);
  await client.query(
    'UPDATE store_inventory SET current_stock = $1, last_received_stock = $2, updated_at = NOW() WHERE store_id = $3 AND item_id = $4',
    [after, quantity, storeId, itemId]
  );
  await writeHistory(client, {
    storeId, itemId, type, reference, change: quantity, before, after,
    unitPrice, value: totalPrice, userName, reason, businessDate, requestKey, priceConfirmed
  });
  return before;
}

/** The first count that includes a receipt (it was in the store when In-Hand was counted), or null. */
async function countIncluding(db, { storeId, itemId, receipt }, lock = '') {
  const res = await db.query(`
    SELECT sei.*, se.entry_number, se.status, to_char(se.entry_date, 'YYYY-MM-DD') AS entry_date_str, se.shift AS entry_shift
    FROM store_stock_entry_items sei
    JOIN store_stock_entries se ON se.id = sei.entry_id
    WHERE se.store_id = $1 AND sei.item_id = $2 AND sei.stock_applied = TRUE
      AND se.entry_date >= $3::date AND COALESCE(sei.covered_history_id, ${MAX_ID}) >= $4
    ORDER BY se.entry_date ASC, ${SHIFT_ORDER_SQL} ASC
    LIMIT 1 ${lock}
  `, [storeId, itemId, receipt.date, receipt.id]);
  return res.rows[0] || null;
}

/**
 * Change (delta) or delete a receipt that is not part of a count. The receipt's row stays; a
 * correction row is added. Not counted yet: the stock moves by delta. Already counted: the
 * counted In-Hand is still the truth, so the stock stays and that count's Received and Consumed
 * are worked out again.
 */
async function adjustReceipt(client, { storeId, itemId, receipt, delta, valueDelta, unitPrice, priceConfirmed, deleted, userName, reason }) {
  const stockNow = await lockInventory(client, storeId, itemId);
  const count = await countIncluding(client, { storeId, itemId, receipt }, 'FOR UPDATE OF sei');
  const family = receipt.source === 'PURCHASE' ? 'PURCHASE' : 'STOCK_RECEIPT';
  const correction = {
    storeId, itemId, type: `${family}_${deleted ? 'DELETED' : 'EDIT'}`, reference: receipt.reference, change: delta,
    unitPrice, value: valueDelta, userName, reason, businessDate: receipt.date, originId: receipt.id, priceConfirmed
  };
  if (!count) {
    const after = r3(stockNow + delta);
    if (after < 0) {
      const err = new Error(`Only ${stockNow} is left in stock, so this receipt cannot be reduced by ${-delta}. Count the In-Hand quantity first.`);
      err.status = 400;
      throw err;
    }
    await setStock(client, storeId, itemId, after);
    await writeHistory(client, { ...correction, before: stockNow, after });
    return { stockAfter: after, count: null };
  }

  const recalc = {
    storeId, itemId, type: 'STOCK_COUNT_RECALC', reference: count.entry_number, change: -delta, userName,
    businessDate: count.entry_date_str,
    reason: `In-Hand was counted as ${num(count.in_hand_stock)} on ${count.entry_date_str} ${count.entry_shift}: consumption recalculated`
  };
  // Two rows that cancel out, in the order that never shows a balance below zero
  let moves = [correction];
  if (delta !== 0) moves = stockNow + delta < 0 ? [recalc, correction] : [correction, recalc];
  let balance = stockNow;
  for (const mv of moves) {
    const before = balance;
    balance = r3(balance + mv.change);
    await writeHistory(client, { ...mv, before, after: balance });
  }
  const pos = await positionOf(client, {
    storeId, itemId, entryDate: count.entry_date_str, shift: count.entry_shift, seen: count.covered_history_id
  });
  await updateLaterRow(client, count, {
    previous: count.previous_manual ? count.previous_stock : pos.previous,
    received: r3(pos.received + num(count.manual_received)),
    keepManual: true
  });
  await refreshLastCount(client, storeId, itemId);
  return { stockAfter: stockNow, count };
}

/** Change or delete one delivery that was typed inside a count (the In-Hand stays as counted). */
async function adjustTypedReceipt(client, { storeId, itemId, receipt, delta, price, deleted, userName, reason }) {
  const res = await client.query(`
    SELECT sei.*, se.entry_number, to_char(se.entry_date, 'YYYY-MM-DD') AS entry_date_str, se.shift AS entry_shift
    FROM store_stock_entry_items sei JOIN store_stock_entries se ON se.id = sei.entry_id
    WHERE se.store_id = $1 AND sei.item_id = $2 AND se.entry_number = $3 FOR UPDATE OF sei
  `, [storeId, itemId, receipt.reference]);
  const old = res.rows[0];
  const unitCost = price && num(old.unit_cost) === receipt.unit_price ? price.unitPrice : num(old.unit_cost);
  const priced = price
    ? { priceConfirmed: true, unitPrice: price.unitPrice, value: r2(price.totalPrice - receipt.value) }
    : { unitPrice: receipt.unit_price, value: r2(delta * receipt.unit_price) };
  if (price && delta === 0) {
    // Only the price changed: a correction row of its own, the stock stays
    const stock = await lockInventory(client, storeId, itemId);
    await writeHistory(client, {
      storeId, itemId, type: 'MANUAL_RECEIPT_EDIT', reference: old.entry_number, change: 0, before: stock, after: stock,
      userName, businessDate: old.entry_date_str, originId: receipt.id, reason, ...priced
    });
  }
  const saved = await saveCount(client, {
    storeId, entry: { id: old.entry_id, entry_number: old.entry_number }, entryDate: old.entry_date_str, shift: old.entry_shift,
    userName, oldRow: old,
    row: {
      itemId, unit: old.unit, previous: num(old.previous_stock), previousManual: old.previous_manual,
      received: r3(num(old.received_stock) + delta), receivedCorrection: true, inHand: num(old.in_hand_stock), ledgerSeq: NaN,
      unitCost, notes: old.notes,
      receiptRow: { type: deleted ? 'MANUAL_RECEIPT_DELETED' : 'MANUAL_RECEIPT_EDIT', originId: receipt.id, reason, ...priced }
    }
  });
  await refreshEntryTotals(client, old.entry_id);
  await refreshLastPrice(client, itemId);
  return { stockAfter: saved.stockAfter, count: old };
}

/**
 * Add total_available, purchase_total and per_item_price (of the received quantity) to saved
 * count rows, from the purchases each count included. Received stock without a purchase is
 * valued at the item's unit cost.
 */
async function withPurchasePrices(db, { storeId, entryDate, shift, rows }) {
  const positions = await stockPositions(db, {
    storeId, entryDate, shift, items: rows.map(r => ({ item_id: r.item_id, seen: r.covered_history_id }))
  });
  // Deliveries typed in this count, each at its own confirmed price
  const entries = (await db.query('SELECT id, entry_number FROM store_stock_entries WHERE id = ANY($1::int[])', [rows.map(r => r.entry_id)])).rows;
  const numbers = new Map(entries.map(e => [e.id, e.entry_number]));
  const typedRows = rows.filter(r => num(r.manual_received) > 0);
  const events = typedRows.length > 0 ? await receivingEvents(db, { storeId, itemIds: typedRows.map(r => r.item_id) }) : {};
  const typedValue = (r) => {
    const own = (events[r.item_id] || []).filter(e => e.source === 'STOCK_ENTRY' && e.reference === numbers.get(r.entry_id));
    const typed = num(r.manual_received);
    return r3(own.reduce((s, e) => s + e.quantity, 0)) === typed
      ? r2(own.reduce((s, e) => s + e.value, 0)) : r2(typed * num(r.unit_cost));
  };
  return rows.map(r => {
    const received = num(r.received_stock);
    const p = positions[r.item_id];
    const hasPurchase = !!p && p.purchased > 0;
    const unit = hasPurchase ? p.purchased_value / p.purchased : num(r.unit_cost);
    const typed = num(r.manual_received);
    let total = r2(received * unit);
    if (hasPurchase && p.purchased === received) total = p.purchased_value;
    else if (hasPurchase && typed > 0 && r3(p.purchased + typed) === received) total = r2(p.purchased_value + typedValue(r));
    else if (!hasPurchase && typed > 0 && typed === received) total = typedValue(r);
    return {
      ...r,
      total_available: r3(num(r.previous_stock) + received),
      purchase_total: total,
      per_item_price: received > 0 ? r4(total / received) : 0
    };
  });
}

/**
 * Every receipt of the items in this store, oldest first, with its date and time:
 * { [item_id]: [{ id, quantity, date, at, user, reference, source }] }, source = 'PURCHASE',
 * 'STOCK_ADD' (added by hand) or 'STOCK_ENTRY' (typed inside a count).
 * Corrections change their receipt (an older one without origin: the newest receipts of its
 * entry); deleted receipts are left out. What was typed before receipts were kept one by one is
 * the first receipt of its entry.
 */
async function receivingEvents(db, { storeId, itemIds = null, from = null, to = null }) {
  const movesRes = await db.query(`
    SELECT sh.id, sh.origin_id, sh.item_id, sh.movement_type, sh.reference_id, sh.quantity_change, sh.created_at, sh.performed_by_name,
           sh.unit_price, sh.total_value, sh.reason, sh.price_confirmed, ${IS_RECEIPT_SQL} AS is_receipt,
           to_char(${BUSINESS_DATE_SQL}, 'YYYY-MM-DD') AS date
    FROM store_stock_history sh
    WHERE sh.store_id = $1 AND ($2::int[] IS NULL OR sh.item_id = ANY($2::int[]))
      AND (${IS_RECEIPT_SQL} OR sh.movement_type IN ('MANUAL_RECEIPT', 'MANUAL_RECEIPT_EDIT', 'MANUAL_RECEIPT_DELETED'))
      AND ($3::date IS NULL OR ${BUSINESS_DATE_SQL} >= $3) AND ($4::date IS NULL OR ${BUSINESS_DATE_SQL} <= $4)
    ORDER BY sh.id ASC
  `, [storeId, itemIds, from, to]);
  const typedRes = await db.query(`
    SELECT sei.item_id, sei.manual_received, sei.unit_cost, se.entry_number, to_char(se.entry_date, 'YYYY-MM-DD') AS date,
           f.id AS first_id, f.created_at, f.performed_by_name
    FROM store_stock_entry_items sei
    JOIN store_stock_entries se ON se.id = sei.entry_id
    LEFT JOIN LATERAL (
      SELECT sh.id, sh.created_at, sh.performed_by_name FROM store_stock_history sh
      WHERE sh.store_id = $1 AND sh.item_id = sei.item_id AND sh.reference_id = se.entry_number ORDER BY sh.id ASC LIMIT 1
    ) f ON TRUE
    WHERE se.store_id = $1 AND ($2::int[] IS NULL OR sei.item_id = ANY($2::int[]))
      AND sei.stock_applied = TRUE AND sei.manual_received > 0
      AND ($3::date IS NULL OR se.entry_date >= $3) AND ($4::date IS NULL OR se.entry_date <= $4)
  `, [storeId, itemIds, from, to]);

  const result = {};
  const add = (itemId, e) => { (result[itemId] = result[itemId] || []).push(e); };
  const typed = {};
  const byId = new Map();
  const keyOf = (itemId, reference) => `${itemId}|${reference}`;
  for (const mv of movesRes.rows) {
    const e = {
      id: num(mv.id), quantity: r3(mv.quantity_change), date: mv.date, at: mv.created_at,
      user: mv.performed_by_name, reference: mv.reference_id,
      unit_price: num(mv.unit_price), value: r2(mv.total_value), note: mv.reason, edited: false,
      priced: mv.price_confirmed || mv.movement_type.startsWith('PURCHASE')
    };
    if (mv.is_receipt) {
      const receipt = mv.origin_id === null ? null : byId.get(num(mv.origin_id));
      if (receipt) {
        Object.assign(receipt, {
          quantity: r3(receipt.quantity + e.quantity), value: r2(receipt.value + e.value), unit_price: e.unit_price, edited: true, priced: receipt.priced || e.priced
        });
      } else {
        const row = { ...e, source: mv.movement_type.startsWith('PURCHASE') ? 'PURCHASE' : 'STOCK_ADD' };
        byId.set(e.id, row);
        add(mv.item_id, row);
      }
    } else {
      const key = keyOf(mv.item_id, mv.reference_id);
      (typed[key] = typed[key] || []).push({ ...e, note: null, isEdit: mv.movement_type !== 'MANUAL_RECEIPT', originId: num(mv.origin_id) });
    }
  }
  for (const row of typedRes.rows) {
    const moves = typed[keyOf(row.item_id, row.entry_number)] || [];
    const before = r3(num(row.manual_received) - moves.reduce((s, m) => s + m.quantity, 0));
    const receipts = before > 0 ? [{
      id: num(row.first_id), quantity: before, date: row.date, at: row.created_at, user: row.performed_by_name, reference: row.entry_number,
      unit_price: num(row.unit_cost), value: 0, note: null, edited: false, priced: false
    }] : [];
    for (const { isEdit, originId, ...m } of moves) {
      const target = isEdit && originId ? receipts.find(e => e.id === originId) : null;
      if (target) {
        Object.assign(target, { quantity: r3(target.quantity + m.quantity), value: r2(target.value + m.value), edited: true });
        if (m.priced) Object.assign(target, { unit_price: m.unit_price, priced: true });
      }
      else if (!isEdit) receipts.push(m);
      else if (m.quantity > 0 && receipts.length > 0) receipts.at(-1).quantity = r3(receipts.at(-1).quantity + m.quantity);
      else if (m.quantity > 0) receipts.push(m);
      else {
        let left = -m.quantity;
        while (left > 0 && receipts.length > 0) {
          const last = receipts.at(-1);
          const take = Math.min(left, last.quantity);
          last.quantity = r3(last.quantity - take);
          left = r3(left - take);
          if (last.quantity === 0) receipts.pop();
        }
      }
    }
    receipts.forEach(e => {
      // The typed total is kept while it belongs to this quantity
      const byUnit = r2(e.quantity * num(e.unit_price));
      const exact = e.priced && Math.abs(e.value - byUnit) <= Math.max(0.02, e.quantity * 0.0001);
      add(row.item_id, { ...e, value: exact ? e.value : byUnit, source: 'STOCK_ENTRY' });
    });
  }
  for (const itemId of Object.keys(result)) {
    result[itemId] = result[itemId].filter(e => e.quantity > 0)
      .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  }
  return result;
}

/**
 * One item's movements in order, with the running balance:
 * Opening + Received − Consumed + Adjustment = Remaining. Edits of a count are folded into
 * that count, so every count appears once with its current figures.
 */
async function itemStatement(db, { storeId, itemId }) {
  const invRes = await db.query('SELECT current_stock FROM store_inventory WHERE store_id = $1 AND item_id = $2', [storeId, itemId]);
  const currentStock = num(invRes.rows[0]?.current_stock);
  const countsRes = await db.query(`
    SELECT sei.*, se.entry_number, se.status, to_char(se.entry_date, 'YYYY-MM-DD') AS date, se.shift,
           se.submitted_by_name AS user_name
    FROM store_stock_entry_items sei
    JOIN store_stock_entries se ON se.id = sei.entry_id
    WHERE se.store_id = $1 AND sei.item_id = $2 AND sei.stock_applied = TRUE
    ORDER BY se.entry_date ASC, ${SHIFT_ORDER_SQL} ASC
  `, [storeId, itemId]);
  const movesRes = await db.query(`
    SELECT sh.id, sh.origin_id, sh.movement_type, sh.reference_id, sh.total_value, sh.unit_price, sh.reason, sh.performed_by_name,
           to_char(${BUSINESS_DATE_SQL}, 'YYYY-MM-DD') AS date, ${NET_CHANGE_SQL} AS net, ${IS_COUNT_SQL} AS is_count
    FROM store_stock_history sh
    WHERE sh.store_id = $1 AND sh.item_id = $2
    ORDER BY ${BUSINESS_DATE_SQL} ASC, sh.id ASC
  `, [storeId, itemId]);

  const receipts = (await receivingEvents(db, { storeId, itemIds: [itemId] }))[itemId] || [];
  const counts = countsRes.rows;
  const countNet = {};
  let historyTotal = 0;
  // slots[i] = movements that happened before count i (the first count that includes them)
  const slots = Array.from({ length: counts.length + 1 }, () => []);
  const receiptMoves = new Map(); // corrections are folded into their receipt
  for (const mv of movesRes.rows) {
    historyTotal += num(mv.net);
    if (mv.is_count) {
      countNet[mv.reference_id] = num(countNet[mv.reference_id]) + num(mv.net);
      continue;
    }
    const receipt = mv.origin_id === null ? null : receiptMoves.get(num(mv.origin_id));
    if (receipt) {
      receipt.net = r3(num(receipt.net) + num(mv.net));
      receipt.total_value = r2(num(receipt.total_value) + num(mv.total_value));
      receipt.unit_price = mv.unit_price;
      continue;
    }
    receiptMoves.set(num(mv.id), mv);
    const idx = counts.findIndex(c => mv.date <= c.date
      && (c.covered_history_id === null || num(c.covered_history_id) >= num(mv.id)));
    slots[idx === -1 ? counts.length : idx].push(mv);
  }

  let balance = r3(currentStock - historyTotal);
  const openingBalance = balance;
  const events = [];
  const push = (e) => {
    const opening = balance;
    balance = r3(opening + e.received - e.consumed + e.adjustment);
    events.push({ ...e, opening, remaining: balance });
  };
  const pushMove = (mv) => {
    const isPurchase = mv.movement_type === 'PURCHASE_RECEIPT';
    const isReceipt = isPurchase || mv.movement_type === 'STOCK_RECEIPT';
    if (isReceipt && num(mv.net) === 0) return; // deleted: only in the transaction log
    push({
      type: isPurchase ? 'PURCHASE' : mv.movement_type, date: mv.date, shift: null, reference: mv.reference_id,
      received: isReceipt ? r3(mv.net) : 0, consumed: 0, adjustment: isReceipt ? 0 : r3(mv.net),
      total_price: isPurchase ? r2(mv.total_value) : null, unit_price: isPurchase ? num(mv.unit_price) : null,
      note: mv.reason, user: mv.performed_by_name
    });
  };
  counts.forEach((c, i) => {
    slots[i].forEach(pushMove);
    const consumed = r3(c.calculated_consumption);
    const received = r3(c.manual_received);
    push({
      type: 'STOCK_ENTRY', date: c.date, shift: c.shift, reference: c.entry_number, entry_id: c.entry_id, status: c.status,
      received, consumed, adjustment: r3(num(countNet[c.entry_number]) + consumed - received),
      total_price: null, unit_price: null, in_hand: r3(c.in_hand_stock), note: c.notes, user: c.user_name,
      receipts: receipts.filter(e => e.source === 'STOCK_ENTRY' && e.reference === c.entry_number)
        .map(({ quantity, at, user }) => ({ quantity, at, user }))
    });
  });
  slots[counts.length].forEach(pushMove);
  return { current_stock: currentStock, opening_balance: openingBalance, events };
}

/**
 * Stock of one store between two dates (both included): per item Opening (= Remaining of the
 * day before), Received, Available, Consumed (these dates only), Adjustment (surplus /
 * corrections) and Remaining at the end. Worked out from the movements, so neighbouring
 * periods can neither lose nor duplicate stock.
 */
async function periodStock(db, { storeId, from, to, itemIds = null }) {
  const res = await db.query(`
    WITH bounds AS (
      SELECT $2::date AS ms, $4::date + 1 AS me
    ),
    inv AS (
      SELECT inv.item_id, inv.current_stock, inv.min_stock_level
      FROM store_inventory inv
      WHERE inv.store_id = $1 AND ($3::int[] IS NULL OR inv.item_id = ANY($3::int[]))
    ),
    moves AS (
      SELECT sh.item_id,
        SUM(CASE WHEN ${BUSINESS_DATE_SQL} >= b.me THEN ${NET_CHANGE_SQL} ELSE 0 END) AS after_period,
        SUM(CASE WHEN ${BUSINESS_DATE_SQL} >= b.ms AND ${BUSINESS_DATE_SQL} < b.me THEN ${NET_CHANGE_SQL} ELSE 0 END) AS in_period,
        SUM(CASE WHEN ${IS_STOCK_ADD_SQL} AND ${BUSINESS_DATE_SQL} >= b.ms AND ${BUSINESS_DATE_SQL} < b.me THEN sh.quantity_change ELSE 0 END) AS stock_added
      FROM store_stock_history sh, bounds b
      WHERE sh.store_id = $1
      GROUP BY sh.item_id
    ),
    purch AS (
      SELECT pi.item_id, SUM(pi.quantity) AS qty
      FROM store_purchase_items pi
      JOIN store_purchases p ON p.id = pi.purchase_id, bounds b
      WHERE p.store_id = $1 AND p.status = 'Received' AND p.invoice_date >= b.ms AND p.invoice_date < b.me
      GROUP BY pi.item_id
    ),
    cons AS (
      SELECT sei.item_id, SUM(sei.calculated_consumption) AS qty, SUM(sei.total_cost) AS value,
             SUM(sei.manual_received) AS manual_received
      FROM store_stock_entry_items sei
      JOIN store_stock_entries se ON se.id = sei.entry_id, bounds b
      WHERE se.store_id = $1 AND sei.stock_applied = TRUE AND se.entry_date >= b.ms AND se.entry_date < b.me
      GROUP BY sei.item_id
    )
    SELECT inv.item_id, inv.current_stock, inv.min_stock_level,
      COALESCE(m.after_period, 0) AS after_period, COALESCE(m.in_period, 0) AS in_period,
      COALESCE(p.qty, 0) + COALESCE(m.stock_added, 0) + COALESCE(c.manual_received, 0) AS received,
      COALESCE(c.qty, 0) AS consumed, COALESCE(c.value, 0) AS consumed_value
    FROM inv
    LEFT JOIN moves m ON m.item_id = inv.item_id
    LEFT JOIN purch p ON p.item_id = inv.item_id
    LEFT JOIN cons c ON c.item_id = inv.item_id
  `, [storeId, from, itemIds, to]);

  return res.rows.map(row => {
    const remaining = r3(num(row.current_stock) - num(row.after_period));
    const net = r3(row.in_period);
    const opening = r3(remaining - net);
    const received = r3(row.received);
    const consumed = r3(row.consumed);
    return {
      item_id: row.item_id,
      opening_stock: opening,
      purchased: received,
      available: r3(opening + received),
      consumed,
      consumed_value: r2(row.consumed_value),
      adjustment: r3(net - received + consumed),
      remaining,
      min_stock_level: row.min_stock_level === null ? null : num(row.min_stock_level)
    };
  });
}

/** periodStock of one calendar month ('YYYY-MM'). */
async function monthlyStock(db, { storeId, month, itemIds = null }) {
  const [y, m] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const rows = await periodStock(db, { storeId, from: `${month}-01`, to: `${month}-${lastDay}`, itemIds });
  return rows.map(r => ({ ...r, previous_month_remaining: r.opening_stock }));
}

module.exports = {
  priceEventsSql, latestPricesSql, latestPrices, refreshLastPrice,
  PRIMARY_STORES_SQL,
  BUSINESS_DATE_SQL,
  NET_CHANGE_SQL,
  IS_STOCK_ADD_SQL,
  countBasis,
  countIncluding,
  adjustReceipt,
  adjustTypedReceipt,
  stockPositions,
  saveCount,
  deleteCount,
  receivePurchase,
  withPurchasePrices,
  itemStatement,
  periodStock,
  monthlyStock,
  receivingEvents,
  lockInventory,
  lockItems,
  setStock,
  refreshEntryTotals,
  writeHistory,
  shiftOrder
};
