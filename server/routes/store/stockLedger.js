// Store stock ledger: one place that moves store_inventory for stock counts and builds the
// month-wise stock view.
//
// Stock Entry rule: the counted In-Hand quantity is the truth.
//   Consumed  = Previous Available (+ Received) − In-Hand        e.g. 90 − 50 = 40
//   Available = In-Hand                                         → 50 everywhere (Purchases too)
// A row moves the inventory once, when it is first saved (draft, Save Item / Category /
// All, or submit). Editing it later moves the inventory only by the difference
// (50 → 45 moves it by −5), so nothing is ever counted twice.
// If a later count of the same item already exists, that later count stays the truth:
// the edit only shifts consumption between the two counts and current stock is unchanged.
//
// Every inventory change is written to store_stock_history with a business_date
// (entry date / invoice date / adjustment date). The monthly view walks back from the
// current stock with those changes, so each month's Remaining is the next month's Opening:
// nothing is lost or counted twice, and each month's Consumed holds only its own counts.

const SHIFT_ORDER_SQL = "(CASE WHEN se.shift = 'Night' THEN 2 ELSE 1 END)";
const shiftOrder = (shift) => (String(shift) === 'Night' ? 2 : 1);
const r3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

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

async function lockInventory(client, storeId, itemId) {
  const res = await client.query(
    'SELECT current_stock FROM store_inventory WHERE store_id = $1 AND item_id = $2 FOR UPDATE',
    [storeId, itemId]
  );
  if (res.rows.length > 0) return parseFloat(res.rows[0].current_stock) || 0;
  await client.query(
    `INSERT INTO store_inventory (store_id, item_id, current_stock, updated_at)
     VALUES ($1, $2, 0, NOW()) ON CONFLICT (store_id, item_id) DO NOTHING`,
    [storeId, itemId]
  );
  return 0;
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

// First applied count of the same item after (entryDate, shift), if any.
async function findLaterAppliedRow(client, storeId, itemId, entryDate, shift) {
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

// Re-derive a later count after an earlier count changed. Its In-Hand stays as counted.
async function recalcLaterRow(client, later, { prevDelta = 0, prevSet = null, receivedMinus = 0 }) {
  const oldPrev = parseFloat(later.previous_stock) || 0;
  const oldRecv = parseFloat(later.received_stock) || 0;
  const inHand = parseFloat(later.in_hand_stock) || 0;
  const oldCons = parseFloat(later.calculated_consumption) || 0;
  const prev = Math.max(0, r3(prevSet !== null ? prevSet : oldPrev + prevDelta));
  const recv = Math.max(0, r3(oldRecv - receivedMinus));
  const cons = Math.max(0, r3(prev + recv - inHand));
  const cost = r2(cons * (parseFloat(later.unit_cost) || 0));
  await client.query(`
    UPDATE store_stock_entry_items
    SET previous_stock = $1, received_stock = $2, calculated_consumption = $3, handover_stock = $3,
        excess_consumption = 0, total_cost = $4
    WHERE id = $5
  `, [prev, recv, cons, cost, later.id]);
  await refreshEntryTotals(client, later.entry_id);
  return { oldCons, newCons: cons };
}

/**
 * Apply one saved stock-count row to the inventory.
 * ctx: { storeId, itemId, entryId, entryNumber, entryDate 'YYYY-MM-DD', shift, oldRow (row before
 *        this save or null), inHand, received, consumption, baseAvailable (available the sheet was
 *        loaded with, optional), unitCost, userName }
 * Returns { stockBefore, stockAfter }.
 */
async function applyStockCount(client, ctx) {
  const { storeId, itemId, entryDate, shift, oldRow, inHand, userName } = ctx;
  const stockNow = await lockInventory(client, storeId, itemId);
  const later = await findLaterAppliedRow(client, storeId, itemId, entryDate, shift);
  const wasApplied = !!(oldRow && oldRow.stock_applied);
  const ref = ctx.entryNumber;

  if (later) {
    // A later count is the truth for current stock: shift consumption between the counts.
    const shiftArgs = wasApplied
      ? { prevDelta: r3(inHand - (parseFloat(oldRow.in_hand_stock) || 0)) }
      : { prevSet: inHand, receivedMinus: Math.max(0, parseFloat(ctx.received) || 0) };
    const { oldCons, newCons } = await recalcLaterRow(client, later, shiftArgs);
    const moved = r3(oldCons - newCons);
    if (Math.abs(moved) > 0.0005) {
      await writeHistory(client, {
        storeId, itemId, type: 'STOCK_COUNT_EDIT', reference: ref, change: -moved,
        before: stockNow, after: stockNow, userName, businessDate: entryDate,
        reason: `Count ${entryDate} ${shift} changed; later count ${later.entry_date_str} ${later.entry_shift} keeps current stock`
      });
      await writeHistory(client, {
        storeId, itemId, type: 'STOCK_COUNT_RECALC', reference: later.entry_number, change: moved,
        before: stockNow, after: stockNow, userName, businessDate: later.entry_date_str,
        reason: `Consumption recalculated after the ${entryDate} ${shift} count changed`
      });
    }
    return { stockBefore: stockNow, stockAfter: stockNow };
  }

  let target;
  if (wasApplied) {
    // Edit: move by the difference only (50 → 45 = −5), never re-add the old count.
    target = stockNow + r3(inHand - (parseFloat(oldRow.in_hand_stock) || 0));
  } else {
    // First save of this count: stock becomes the counted quantity. Purchases recorded
    // after the sheet was loaded were not part of the count and are kept on top.
    const base = ctx.baseAvailable;
    const arrivedSince = base !== undefined && base !== null && base !== '' && !isNaN(parseFloat(base))
      ? Math.max(0, r3(stockNow - parseFloat(base)))
      : 0;
    target = inHand + arrivedSince;
  }
  target = Math.max(0, r3(target));
  const change = r3(target - stockNow);

  await client.query(`
    UPDATE store_inventory
    SET current_stock = $1, last_closing_stock = $2, last_consumption = $3,
        last_entry_date = $4, last_entry_shift = $5, updated_at = NOW()
    WHERE store_id = $6 AND item_id = $7
  `, [target, inHand, r3(ctx.consumption), entryDate, shift, storeId, itemId]);

  if (Math.abs(change) > 0.0005 || !wasApplied) {
    await writeHistory(client, {
      storeId, itemId, type: wasApplied ? 'STOCK_COUNT_EDIT' : 'STOCK_COUNT', reference: ref, change,
      before: stockNow, after: target, unitPrice: ctx.unitCost, value: r3(ctx.consumption) * (ctx.unitCost || 0),
      userName, businessDate: entryDate,
      reason: wasApplied
        ? `Stock entry ${entryDate} ${shift} edited: In-Hand ${parseFloat(oldRow.in_hand_stock) || 0} → ${inHand}`
        : `Stock entry ${entryDate} ${shift}: In-Hand ${inHand}, consumed ${r3(ctx.consumption)}`
    });
  }
  return { stockBefore: stockNow, stockAfter: target };
}

/**
 * Opening values for an unsaved row of a counting sheet.
 * Previous Available = stock at the last count (+ any later change), Received = purchases
 * recorded since that count, Available = Previous + Received = current stock.
 */
async function sheetOpening(db, { storeId, itemId, entryDate, shift, currentStock }) {
  const prevRes = await db.query(`
    SELECT sei.in_hand_stock, sei.applied_at, to_char(se.entry_date, 'YYYY-MM-DD') AS entry_date_str
    FROM store_stock_entry_items sei
    JOIN store_stock_entries se ON se.id = sei.entry_id
    WHERE se.store_id = $1 AND sei.item_id = $2 AND sei.stock_applied = TRUE
      AND (se.entry_date < $3::date OR (se.entry_date = $3::date AND ${SHIFT_ORDER_SQL} < $4))
    ORDER BY se.entry_date DESC, ${SHIFT_ORDER_SQL} DESC
    LIMIT 1
  `, [storeId, itemId, entryDate, shiftOrder(shift)]);
  const prevRow = prevRes.rows[0] || null;

  const laterRes = await db.query(`
    SELECT 1 FROM store_stock_entry_items sei
    JOIN store_stock_entries se ON se.id = sei.entry_id
    WHERE se.store_id = $1 AND sei.item_id = $2 AND sei.stock_applied = TRUE
      AND (se.entry_date > $3::date OR (se.entry_date = $3::date AND ${SHIFT_ORDER_SQL} > $4))
    LIMIT 1
  `, [storeId, itemId, entryDate, shiftOrder(shift)]);
  const hasLater = laterRes.rows.length > 0;

  if (!hasLater) {
    // Purchases received since the last count (by the time they were recorded),
    // or, with no earlier count, purchases invoiced on this date.
    const recRes = prevRow && prevRow.applied_at
      ? await db.query(`
          SELECT COALESCE(SUM(sh.quantity_change), 0) AS qty FROM store_stock_history sh
          WHERE sh.store_id = $1 AND sh.item_id = $2 AND sh.movement_type = 'PURCHASE_RECEIPT'
            AND sh.created_at > $3`, [storeId, itemId, prevRow.applied_at])
      : await db.query(`
          SELECT COALESCE(SUM(sh.quantity_change), 0) AS qty FROM store_stock_history sh
          WHERE sh.store_id = $1 AND sh.item_id = $2 AND sh.movement_type = 'PURCHASE_RECEIPT'
            AND ${BUSINESS_DATE_SQL} = $3::date`, [storeId, itemId, entryDate]);
    const available = Math.max(0, r3(currentStock));
    const received = Math.min(available, Math.max(0, r3(recRes.rows[0].qty)));
    return { previous: r3(available - received), received, available };
  }

  // Back-dated sheet with a later count already saved: rebuild from the earlier count.
  const prev = prevRow ? r3(prevRow.in_hand_stock) : 0;
  const recRes = await db.query(`
    SELECT COALESCE(SUM(sh.quantity_change), 0) AS qty FROM store_stock_history sh
    WHERE sh.store_id = $1 AND sh.item_id = $2 AND sh.movement_type = 'PURCHASE_RECEIPT'
      AND ${BUSINESS_DATE_SQL} <= $3::date
      AND ($4::date IS NULL OR ${BUSINESS_DATE_SQL} > $4::date)
  `, [storeId, itemId, entryDate, prevRow ? prevRow.entry_date_str : null]);
  const received = Math.max(0, r3(recRes.rows[0].qty));
  return { previous: prev, received, available: r3(prev + received) };
}

/**
 * sheetOpening for every unsaved row of a sheet in four queries (instead of three per item).
 * items: [{ item_id, current_stock }]. Returns { [item_id]: { previous, received, available } }.
 */
async function sheetOpenings(db, { storeId, entryDate, shift, items }) {
  const result = {};
  if (!items || items.length === 0) return result;
  const ids = items.map(i => i.item_id);
  const order = shiftOrder(shift);

  const prevRes = await db.query(`
    SELECT DISTINCT ON (sei.item_id) sei.item_id, sei.in_hand_stock, sei.applied_at,
           to_char(se.entry_date, 'YYYY-MM-DD') AS entry_date_str
    FROM store_stock_entry_items sei
    JOIN store_stock_entries se ON se.id = sei.entry_id
    WHERE se.store_id = $1 AND sei.item_id = ANY($2::int[]) AND sei.stock_applied = TRUE
      AND (se.entry_date < $3::date OR (se.entry_date = $3::date AND ${SHIFT_ORDER_SQL} < $4))
    ORDER BY sei.item_id, se.entry_date DESC, ${SHIFT_ORDER_SQL} DESC
  `, [storeId, ids, entryDate, order]);
  const prevBy = {};
  prevRes.rows.forEach(r => { prevBy[r.item_id] = r; });

  const laterRes = await db.query(`
    SELECT DISTINCT sei.item_id
    FROM store_stock_entry_items sei
    JOIN store_stock_entries se ON se.id = sei.entry_id
    WHERE se.store_id = $1 AND sei.item_id = ANY($2::int[]) AND sei.stock_applied = TRUE
      AND (se.entry_date > $3::date OR (se.entry_date = $3::date AND ${SHIFT_ORDER_SQL} > $4))
  `, [storeId, ids, entryDate, order]);
  const hasLater = new Set(laterRes.rows.map(r => r.item_id));

  // Purchase receipts: since the last count's save time / on this date / up to this date
  const recRes = await db.query(`
    WITH prev AS (
      SELECT * FROM jsonb_to_recordset($4::jsonb) AS x(item_id int, applied_at timestamptz, entry_date date)
    )
    SELECT sh.item_id,
      SUM(CASE WHEN p.applied_at IS NOT NULL AND sh.created_at > p.applied_at THEN sh.quantity_change ELSE 0 END) AS since_count,
      SUM(CASE WHEN ${BUSINESS_DATE_SQL} = $3::date THEN sh.quantity_change ELSE 0 END) AS on_date,
      SUM(CASE WHEN ${BUSINESS_DATE_SQL} <= $3::date AND (p.entry_date IS NULL OR ${BUSINESS_DATE_SQL} > p.entry_date)
               THEN sh.quantity_change ELSE 0 END) AS backdated
    FROM store_stock_history sh
    LEFT JOIN prev p ON p.item_id = sh.item_id
    WHERE sh.store_id = $1 AND sh.item_id = ANY($2::int[]) AND sh.movement_type = 'PURCHASE_RECEIPT'
    GROUP BY sh.item_id
  `, [storeId, ids, entryDate, JSON.stringify(prevRes.rows.map(r => ({
    item_id: r.item_id, applied_at: r.applied_at, entry_date: r.entry_date_str
  })))]);
  const recBy = {};
  recRes.rows.forEach(r => { recBy[r.item_id] = r; });

  for (const it of items) {
    const prevRow = prevBy[it.item_id] || null;
    const rec = recBy[it.item_id] || {};
    if (!hasLater.has(it.item_id)) {
      const available = Math.max(0, r3(it.current_stock));
      const raw = prevRow && prevRow.applied_at ? rec.since_count : rec.on_date;
      const received = Math.min(available, Math.max(0, r3(raw)));
      result[it.item_id] = { previous: r3(available - received), received, available };
    } else {
      const prev = prevRow ? r3(prevRow.in_hand_stock) : 0;
      const received = Math.max(0, r3(rec.backdated));
      result[it.item_id] = { previous: prev, received, available: r3(prev + received) };
    }
  }
  return result;
}

/**
 * Month-wise stock for one store: per item Opening (previous month's Remaining),
 * Purchased, Available, Consumed, Adjustment (count differences / manual adjustments)
 * and Remaining, for month 'YYYY-MM'.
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
      SELECT sei.item_id, SUM(sei.calculated_consumption) AS qty, SUM(sei.total_cost) AS value
      FROM store_stock_entry_items sei
      JOIN store_stock_entries se ON se.id = sei.entry_id, bounds b
      WHERE se.store_id = $1 AND sei.stock_applied = TRUE AND se.entry_date >= b.ms AND se.entry_date < b.me
      GROUP BY sei.item_id
    )
    SELECT inv.item_id, inv.current_stock, inv.min_stock_level,
      COALESCE(m.after_month, 0) AS after_month, COALESCE(m.in_month, 0) AS in_month,
      COALESCE(p.qty, 0) AS purchased, COALESCE(c.qty, 0) AS consumed, COALESCE(c.value, 0) AS consumed_value
    FROM inv
    LEFT JOIN moves m ON m.item_id = inv.item_id
    LEFT JOIN purch p ON p.item_id = inv.item_id
    LEFT JOIN cons c ON c.item_id = inv.item_id
  `, [storeId, month, itemIds]);

  return res.rows.map(row => {
    const remaining = r3((parseFloat(row.current_stock) || 0) - (parseFloat(row.after_month) || 0));
    const net = r3(row.in_month);
    const opening = r3(remaining - net);
    const purchased = r3(row.purchased);
    const consumed = r3(row.consumed);
    return {
      item_id: row.item_id,
      opening_stock: opening,
      purchased,
      available: r3(opening + purchased),
      consumed,
      consumed_value: r2(row.consumed_value),
      adjustment: r3(net - purchased + consumed),
      remaining,
      min_stock_level: parseFloat(row.min_stock_level) || 0
    };
  });
}

module.exports = {
  PRIMARY_STORES_SQL,
  BUSINESS_DATE_SQL,
  applyStockCount,
  sheetOpening,
  sheetOpenings,
  monthlyStock,
  lockInventory,
  writeHistory,
  shiftOrder
};
