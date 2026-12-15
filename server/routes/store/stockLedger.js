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

const { num, r2, r3, r4, stockMath } = require('./stockMath');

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
const IS_COUNT_SQL = `(sh.movement_type IN ('SHIFT_CONSUMPTION', 'STOCK_COUNT', 'STOCK_COUNT_EDIT', 'STOCK_COUNT_RECALC', 'STOCK_COUNT_DELETED'))`;

// Locks the item's stock row (created at 0 if missing) and returns the current stock.
async function lockInventory(client, storeId, itemId) {
  await client.query(
    `INSERT INTO store_inventory (store_id, item_id, current_stock, updated_at)
     VALUES ($1, $2, 0, NOW()) ON CONFLICT (store_id, item_id) DO NOTHING`,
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
      stock_before, stock_after, unit_price, total_value, performed_by_name, reason, business_date
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
  `, [
    h.storeId, h.itemId, h.type, h.reference || null, r3(h.change),
    r3(h.before), r3(h.after), h.unitPrice || 0, r2(h.value || 0), h.userName || 'System', h.reason || null, h.businessDate
  ]);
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
      SELECT sh.item_id, sh.id, sh.movement_type, sh.total_value, ${NET_CHANGE_SQL} AS net,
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
        (h.movement_type = 'PURCHASE_RECEIPT' AND h.bdate <= $3::date AND h.id <= req.seen
          AND (p.item_id IS NULL OR h.id > p.covered OR h.bdate > p.entry_date)) AS is_new_receipt,
        (h.movement_type = 'PURCHASE_RECEIPT' AND h.bdate <= $3::date AND h.id > req.seen) AS is_unseen,
        (p.item_id IS NULL) AS no_prev
      FROM h
      JOIN req ON req.item_id = h.item_id
      LEFT JOIN prev p ON p.item_id = h.item_id
    ),
    agg AS (
      SELECT item_id, MAX(id) AS ledger_seq,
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
async function updateLaterRow(client, later, { previous, received }) {
  const m = stockMath({ previous, received, inHand: later.in_hand_stock });
  await client.query(`
    UPDATE store_stock_entry_items
    SET previous_stock = $1, received_stock = $2, calculated_consumption = $3, handover_stock = $3,
        excess_consumption = 0, surplus_stock = $4, total_cost = $5, previous_manual = FALSE
    WHERE id = $6
  `, [m.previous, m.received, m.consumed, m.surplus, r2(m.consumed * num(later.unit_cost)), later.id]);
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

/**
 * Save one counted row and bring the stock in line with it (create and edit are the same
 * operation). entry: { id, entry_number }, row: { itemId, unit, previous, previousManual,
 * received, inHand, unitCost, notes, excess, ledgerSeq }, oldRow: the saved row or null.
 */
async function saveCount(client, { storeId, entry, entryDate, shift, row, oldRow, userName }) {
  const { itemId } = row;
  const m = stockMath({ previous: row.previous, received: row.received, inHand: row.inHand });
  const stockNow = await lockInventory(client, storeId, itemId);
  const oldInHand = oldRow && oldRow.stock_applied ? num(oldRow.in_hand_stock) : null;

  // What this count includes: what the sheet had loaded when In-Hand was counted. Saving
  // without a new count keeps what it included before.
  const maxRes = await client.query(
    'SELECT COALESCE(MAX(id), 0) AS id FROM store_stock_history WHERE store_id = $1 AND item_id = $2',
    [storeId, itemId]
  );
  const maxId = num(maxRes.rows[0].id);
  let covered = maxId;
  if (Number.isFinite(row.ledgerSeq)) {
    covered = Math.min(maxId, Math.max(0, row.ledgerSeq));
  } else if (oldInHand !== null && oldInHand === m.inHand && oldRow.covered_history_id !== null) {
    covered = num(oldRow.covered_history_id);
  }

  const pos = await positionOf(client, { storeId, itemId, entryDate, shift, seen: covered });
  const later = await findLaterRow(client, storeId, itemId, entryDate, shift);

  let change;
  let stockAfter = stockNow;
  if (later) {
    change = r3(oldInHand !== null ? m.inHand - oldInHand : m.inHand - pos.book);
  } else {
    stockAfter = Math.max(0, r3(m.inHand + pos.pending));
    change = r3(stockAfter - stockNow);
    await setStock(client, storeId, itemId, stockAfter);
  }

  if (change !== 0 || oldInHand === null) {
    await writeHistory(client, {
      storeId, itemId, type: oldInHand === null ? 'STOCK_COUNT' : 'STOCK_COUNT_EDIT', reference: entry.entry_number,
      change, before: stockNow, after: stockAfter, unitPrice: row.unitCost, value: m.consumed * num(row.unitCost),
      userName, businessDate: entryDate,
      reason: oldInHand === null
        ? `Stock entry ${entryDate} ${shift}: In-Hand ${m.inHand}, consumed ${m.consumed}${m.surplus ? `, surplus ${m.surplus}` : ''}`
        : `Stock entry ${entryDate} ${shift} edited: In-Hand ${oldInHand} → ${m.inHand}`
    });
    if (later) {
      await writeLaterRecalc(client, {
        storeId, itemId, later, change, stockNow, userName, reason: `Recalculated after the ${entryDate} ${shift} count changed`
      });
    }
  }

  // Received typed above what Purchases has = goods that came without a purchase
  const manualReceived = Math.max(0, r3(m.received - Math.max(0, pos.purchased_any)));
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
    num(row.unitCost), r2(m.consumed * num(row.unitCost)), row.notes || null
  ]);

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
    SELECT COALESCE(SUM(${NET_CHANGE_SQL}), 0) AS net FROM store_stock_history sh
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
  await writeHistory(client, {
    storeId, itemId, type: 'STOCK_COUNT_DELETED', reference: entry.entry_number, change,
    before: stockNow, after: stockAfter, userName, businessDate: entryDate,
    reason: `Stock entry ${entryDate} ${shift} deleted (In-Hand was ${num(row.in_hand_stock)})`
  });
  if (later) {
    await writeLaterRecalc(client, {
      storeId, itemId, later, change, stockNow, userName, reason: `Recalculated after the ${entryDate} ${shift} count was deleted`
    });
    await relinkLaterRow(client, storeId, later);
  }
  await refreshLastCount(client, storeId, itemId);
}

/** Add one received purchase line to the stock. Returns the quantity before it. */
async function receivePurchase(client, { storeId, itemId, quantity, unitPrice, totalPrice, reference, userName, reason, businessDate }) {
  const before = await lockInventory(client, storeId, itemId);
  const after = r3(before + quantity);
  await client.query(
    'UPDATE store_inventory SET current_stock = $1, last_received_stock = $2, updated_at = NOW() WHERE store_id = $3 AND item_id = $4',
    [after, quantity, storeId, itemId]
  );
  await writeHistory(client, {
    storeId, itemId, type: 'PURCHASE_RECEIPT', reference, change: quantity, before, after,
    unitPrice, value: totalPrice, userName, reason, businessDate
  });
  return before;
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
  return rows.map(r => {
    const received = num(r.received_stock);
    const p = positions[r.item_id];
    const hasPurchase = !!p && p.purchased > 0;
    const unit = hasPurchase ? p.purchased_value / p.purchased : num(r.unit_cost);
    const total = hasPurchase && p.purchased === received ? p.purchased_value : r2(received * unit);
    return {
      ...r,
      total_available: r3(num(r.previous_stock) + received),
      purchase_total: total,
      per_item_price: received > 0 ? r4(total / received) : 0
    };
  });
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
    SELECT sh.id, sh.movement_type, sh.reference_id, sh.total_value, sh.unit_price, sh.reason, sh.performed_by_name,
           to_char(${BUSINESS_DATE_SQL}, 'YYYY-MM-DD') AS date, ${NET_CHANGE_SQL} AS net, ${IS_COUNT_SQL} AS is_count
    FROM store_stock_history sh
    WHERE sh.store_id = $1 AND sh.item_id = $2
    ORDER BY ${BUSINESS_DATE_SQL} ASC, sh.id ASC
  `, [storeId, itemId]);

  const counts = countsRes.rows;
  const countNet = {};
  let historyTotal = 0;
  // slots[i] = movements that happened before count i (the first count that includes them)
  const slots = Array.from({ length: counts.length + 1 }, () => []);
  for (const mv of movesRes.rows) {
    historyTotal += num(mv.net);
    if (mv.is_count) {
      countNet[mv.reference_id] = num(countNet[mv.reference_id]) + num(mv.net);
      continue;
    }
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
    const isReceipt = mv.movement_type === 'PURCHASE_RECEIPT';
    push({
      type: isReceipt ? 'PURCHASE' : mv.movement_type, date: mv.date, shift: null, reference: mv.reference_id,
      received: isReceipt ? r3(mv.net) : 0, consumed: 0, adjustment: isReceipt ? 0 : r3(mv.net),
      total_price: isReceipt ? r2(mv.total_value) : null, unit_price: isReceipt ? num(mv.unit_price) : null,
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
      total_price: null, unit_price: null, in_hand: r3(c.in_hand_stock), note: c.notes, user: c.user_name
    });
  });
  slots[counts.length].forEach(pushMove);
  return { current_stock: currentStock, opening_balance: openingBalance, events };
}

/**
 * Month-wise stock for one store: per item Opening (= previous month's Remaining), Received,
 * Available, Consumed (this month only), Adjustment (surplus / corrections) and Remaining.
 * Worked out from the movements, so months can neither lose nor duplicate stock.
 */
async function monthlyStock(db, { storeId, month, itemIds = null }) {
  const res = await db.query(`
    WITH bounds AS (
      SELECT to_date($2 || '-01', 'YYYY-MM-DD') AS ms,
             (to_date($2 || '-01', 'YYYY-MM-DD') + INTERVAL '1 month')::date AS me
    ),
    inv AS (
      SELECT inv.item_id, inv.current_stock, inv.min_stock_level
      FROM store_inventory inv
      WHERE inv.store_id = $1 AND ($3::int[] IS NULL OR inv.item_id = ANY($3::int[]))
    ),
    moves AS (
      SELECT sh.item_id,
        SUM(CASE WHEN ${BUSINESS_DATE_SQL} >= b.me THEN ${NET_CHANGE_SQL} ELSE 0 END) AS after_month,
        SUM(CASE WHEN ${BUSINESS_DATE_SQL} >= b.ms AND ${BUSINESS_DATE_SQL} < b.me THEN ${NET_CHANGE_SQL} ELSE 0 END) AS in_month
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
      COALESCE(m.after_month, 0) AS after_month, COALESCE(m.in_month, 0) AS in_month,
      COALESCE(p.qty, 0) + COALESCE(c.manual_received, 0) AS received,
      COALESCE(c.qty, 0) AS consumed, COALESCE(c.value, 0) AS consumed_value
    FROM inv
    LEFT JOIN moves m ON m.item_id = inv.item_id
    LEFT JOIN purch p ON p.item_id = inv.item_id
    LEFT JOIN cons c ON c.item_id = inv.item_id
  `, [storeId, month, itemIds]);

  return res.rows.map(row => {
    const remaining = r3(num(row.current_stock) - num(row.after_month));
    const net = r3(row.in_month);
    const opening = r3(remaining - net);
    const received = r3(row.received);
    const consumed = r3(row.consumed);
    return {
      item_id: row.item_id,
      opening_stock: opening,
      previous_month_remaining: opening,
      purchased: received,
      available: r3(opening + received),
      consumed,
      consumed_value: r2(row.consumed_value),
      adjustment: r3(net - received + consumed),
      remaining,
      min_stock_level: num(row.min_stock_level)
    };
  });
}

module.exports = {
  PRIMARY_STORES_SQL,
  BUSINESS_DATE_SQL,
  stockPositions,
  saveCount,
  deleteCount,
  receivePurchase,
  withPurchasePrices,
  itemStatement,
  monthlyStock,
  lockInventory,
  lockItems,
  setStock,
  refreshEntryTotals,
  writeHistory,
  shiftOrder
};
