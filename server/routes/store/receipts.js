// Stock Add Entries: every receipt of a branch (added by hand, bought in Purchases, or typed in
// an older stock count), with add / edit / delete. All stock changes go through stockLedger.js:
// nothing is erased, every edit and delete is a history row of its own.
const express = require('express');
const router = express.Router();
const pool = require('../../db');
const { requireStoreRoles, enforceBranchAccess, resolveBranchStoreId, isTodayOrYesterday, getSaudiTodayAndYesterday, isOperationalStoreRole, getRole } = require('../../middleware/storeAuth');
const { recordActivityLog } = require('../activityLogs');
const { num, r2, r3, priceLine, convertLine } = require('./stockMath');
const { receivingEvents, receivePurchase, adjustReceipt, adjustTypedReceipt, countIncluding, lockItems } = require('./stockLedger');

const VIEW = requireStoreRoles(['admin', 'developer', 'management', 'management store', 'store man', 'data entry']);
const EDIT = requireStoreRoles(['admin', 'developer', 'store man', 'data entry']);
const LIST_LIMIT = 300;
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const userOf = (req) => req.user?.username || req.user?.name || 'Store Staff';
const fail = (status, message) => Object.assign(new Error(message), { status });

async function inTransaction(res, label, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const body = await work(client);
    await client.query('COMMIT');
    return res.json(body);
  } catch (err) {
    await client.query('ROLLBACK');
    if (res.headersSent) return undefined; // the access check has already answered
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error(`Error (${label}):`, err);
    return res.status(500).json({ error: `Failed to ${label}` });
  } finally {
    client.release();
  }
}

// The purchase line of each purchase receipt. A purchase may list an item twice: its lines and
// its (not deleted) receipts are in the same order.
async function purchaseLinesOf(db, storeId, events) {
  const numbers = Array.from(new Set(events.filter(e => e.source === 'PURCHASE').map(e => e.reference)));
  if (numbers.length === 0) return () => null;
  const res = await db.query(`
    SELECT pi.*, p.purchase_number, p.invoice_number, p.vendor_id, p.payment_status, p.payment_method,
           COALESCE(v.name, p.vendor_name, 'Deleted supplier') AS vendor_name
    FROM store_purchase_items pi
    JOIN store_purchases p ON p.id = pi.purchase_id
    LEFT JOIN store_vendors v ON v.id = p.vendor_id
    WHERE p.store_id = $1 AND p.purchase_number = ANY($2) AND p.status = 'Received'
    ORDER BY pi.id ASC
  `, [storeId, numbers]);
  const key = (itemId, reference) => `${itemId}|${reference}`;
  const push = (map, k, v) => { (map[k] = map[k] || []).push(v); };
  const lines = {};
  const receipts = {};
  res.rows.forEach(l => push(lines, key(l.item_id, l.purchase_number), l));
  events.forEach(e => { if (e.source === 'PURCHASE') push(receipts, key(e.item_id, e.reference), e.id); });
  Object.values(receipts).forEach(ids => ids.sort((a, b) => a - b));
  return (e) => {
    if (e.source !== 'PURCHASE') return null;
    const k = key(e.item_id, e.reference);
    const line = (lines[k] || [])[receipts[k].indexOf(e.id)];
    return line && r3(line.quantity) === e.quantity ? line : null;
  };
}

// -------------------------------------------------------------
// GET /api/store/receipts?branch=&from=&to= (newest first)
// -------------------------------------------------------------
router.get('/', VIEW, async (req, res) => {
  try {
    const { branch, from, to } = req.query;
    if (!branch || branch === 'All') return res.status(400).json({ error: 'Choose a branch' });
    if ([from, to].some(d => d && !isDate(d))) return res.status(400).json({ error: 'Invalid date' });
    const access = await enforceBranchAccess(req, res, { branch });
    if (!access.ok) return undefined;
    const storeId = await resolveBranchStoreId(pool, branch);
    if (!storeId) return res.status(400).json({ error: 'Choose a branch' });

    const byItem = await receivingEvents(pool, { storeId, from: from || null, to: to || null });
    const all = Object.entries(byItem).flatMap(([itemId, list]) => list.map(e => ({ ...e, item_id: Number(itemId) })))
      .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
    const events = all.slice(0, LIST_LIMIT);
    const lineOf = await purchaseLinesOf(pool, storeId, all);
    const itemsRes = await pool.query(
      `SELECT si.id, si.name, si.item_code, si.arabic_name, si.primary_unit, sc.name AS category_name
       FROM store_items si LEFT JOIN store_categories sc ON sc.id = si.category_id WHERE si.id = ANY($1::int[])`, [events.map(e => e.item_id)]);
    const items = Object.fromEntries(itemsRes.rows.map(r => [r.id, r]));
    const role = getRole(req);
    const operational = isOperationalStoreRole(role);
    const canEditRole = operational || ['admin', 'developer'].includes(role);

    const rows = events.map(e => {
      const line = lineOf(e);
      const item = items[e.item_id];
      return {
        ...e,
        item_name: item.name, item_code: item.item_code, arabic_name: item.arabic_name, category_name: item.category_name, unit: item.primary_unit,
        vendor_name: line?.vendor_name || null, invoice_number: line?.invoice_number || null,
        purchase_unit: line?.purchase_unit || null,
        purchase_quantity: line?.purchase_quantity ? num(line.purchase_quantity) : null,
        purchase_factor: line?.purchase_factor ? num(line.purchase_factor) : null,
        total_price: line ? r2(num(line.total_price) - num(line.tax_amount)) : null,
        can_edit: canEditRole && (!operational || isTodayOrYesterday(e.date)) && (e.source !== 'PURCHASE' || !!line)
      };
    });
    return res.json({ rows, total: all.length });
  } catch (err) {
    console.error('Error fetching stock receipts:', err);
    return res.status(500).json({ error: 'Failed to fetch stock add entries' });
  }
});

// -------------------------------------------------------------
// POST /api/store/receipts { branch, item_id, quantity, date, note } (add stock)
// -------------------------------------------------------------
async function nextReference(client, date) {
  // Two saves at the same moment take turns, so they never get the same number
  await client.query("SELECT pg_advisory_xact_lock(hashtext('store_receipt_number'))");
  const prefix = `RCV-${date.replace(/-/g, '')}-`;
  const res = await client.query(
    'SELECT COALESCE(MAX(SUBSTRING(reference_id FROM $2)::int), 0) AS n FROM store_stock_history WHERE reference_id LIKE $1',
    [`${prefix}%`, `^${prefix}(\\d+)$`]
  );
  return `${prefix}${String(num(res.rows[0].n) + 1).padStart(3, '0')}`;
}

// One delivery of one item, as a stock movement of its own.
async function addStock(client, { storeId, branch, itemId, quantity, date, note, requestKey, userName }) {
  const item = (await client.query(
    "SELECT id, name, primary_unit, last_purchase_price FROM store_items WHERE id = $1 AND status = 'Active' AND branches ? $2",
    [itemId, branch])).rows[0];
  if (!storeId || !item) throw fail(404, 'This item is not available in this branch');
  const price = num(item.last_purchase_price);
  const reference = await nextReference(client, date);
  const before = await receivePurchase(client, {
    type: 'STOCK_RECEIPT', storeId, itemId: item.id, quantity, unitPrice: price, totalPrice: r2(quantity * price),
    reference, userName, businessDate: date, reason: note || null, requestKey
  });
  await recordActivityLog(client, {
    module: 'Store', action: 'STOCK_ADDED', entity_id: item.id, entity_name: item.name,
    description: `Added ${quantity} ${item.primary_unit} of ${item.name} (${reference})`,
    new_data: { quantity, date, reference }, performed_by: userName, branch
  });
  return { item, reference, currentStock: r3(before + quantity) };
}

const validQuantity = (v) => Number.isFinite(Number(v)) && r3(v) > 0 && r3(v) < 1e8;

router.post('/', EDIT, async (req, res) => {
  const { branch, item_id, quantity, note } = req.body;
  const { today } = getSaudiTodayAndYesterday();
  const date = req.body.date || today;
  if (!branch || branch === 'All' || !Number.isFinite(parseInt(item_id, 10))) return res.status(400).json({ error: 'Choose a branch and an item' });
  if (!validQuantity(quantity)) return res.status(400).json({ error: 'Enter a quantity above 0' });
  if (!isDate(date)) return res.status(400).json({ error: 'Invalid date' });
  if (date > today) return res.status(400).json({ error: 'The date cannot be in the future' });
  const access = await enforceBranchAccess(req, res, { branch });
  if (!access.ok) return undefined;
  if (isOperationalStoreRole(getRole(req)) && !isTodayOrYesterday(date)) {
    return res.status(403).json({ error: 'You can only add stock for today and yesterday.' });
  }
  return inTransaction(res, 'add stock', async (client) => {
    const qty = r3(quantity);
    const { item, reference, currentStock } = await addStock(client, {
      storeId: await resolveBranchStoreId(client, branch), branch, itemId: parseInt(item_id, 10), quantity: qty, date,
      note: String(note || '').trim().slice(0, 500), userName: userOf(req)
    });
    return { success: true, message: `${qty} ${item.primary_unit} of ${item.name} added.`, reference, current_stock: currentStock };
  });
});

// -------------------------------------------------------------
// POST /api/store/receipts/batch { branch, date, items: [{ item_id, quantity, request_key }] }
// Receive typed on the Stock Entry sheet without an In Hand count. All or nothing; a row whose
// request_key is already recorded is skipped, so a repeated save never adds it twice.
// -------------------------------------------------------------
router.post('/batch', EDIT, async (req, res) => {
  const { branch } = req.body;
  const { today } = getSaudiTodayAndYesterday();
  const date = req.body.date || today;
  const items = (Array.isArray(req.body.items) ? req.body.items : []).map(it => ({
    itemId: parseInt(it.item_id, 10), quantity: it.quantity, requestKey: String(it.request_key || '').trim()
  }));
  if (!branch || branch === 'All' || items.length === 0) return res.status(400).json({ error: 'Choose a branch and at least one item' });
  if (items.some(it => !Number.isFinite(it.itemId) || !validQuantity(it.quantity))) return res.status(400).json({ error: 'Enter a Receive quantity above 0' });
  if (items.some(it => !it.requestKey || it.requestKey.length > 80)) return res.status(400).json({ error: 'Reload the page and try again' });
  if (!isDate(date)) return res.status(400).json({ error: 'Invalid date' });
  if (date > today) return res.status(400).json({ error: 'The date cannot be in the future' });
  const access = await enforceBranchAccess(req, res, { branch });
  if (!access.ok) return undefined;
  if (isOperationalStoreRole(getRole(req)) && !isTodayOrYesterday(date)) {
    return res.status(403).json({ error: 'You can only add stock for today and yesterday.' });
  }
  return inTransaction(res, 'save the received stock', async (client) => {
    const storeId = await resolveBranchStoreId(client, branch);
    if (!storeId) throw fail(400, 'Choose a branch');
    const ids = [...new Set(items.map(it => it.itemId))];
    const known = await client.query('SELECT COUNT(*)::int AS n FROM store_items WHERE id = ANY($1::int[])', [ids]);
    if (known.rows[0].n < ids.length) throw fail(404, 'An item on this sheet no longer exists. Reload the page.');
    await lockItems(client, storeId, ids);
    let added = 0;
    for (const it of items) {
      const saved = await client.query(
        'SELECT 1 FROM store_stock_history WHERE request_key = $1 AND store_id = $2 AND item_id = $3', [it.requestKey, storeId, it.itemId]);
      if (saved.rows.length > 0) continue;
      await addStock(client, {
        storeId, branch, itemId: it.itemId, quantity: r3(it.quantity), date, note: 'Received in Stock Entry',
        requestKey: it.requestKey, userName: userOf(req)
      });
      added += 1;
    }
    return {
      success: true, added,
      message: added > 0 ? `${added} received item(s) added to the stock.` : 'Already saved. Nothing was added twice.'
    };
  });
});

// Find the receipt (it must still exist) and check that the user may change it.
async function loadReceipt(client, req, res) {
  const id = parseInt(req.params.id, 10);
  const row = Number.isFinite(id) ? (await client.query(`
    SELECT sh.store_id, sh.item_id, sl.branch, si.name, si.primary_unit
    FROM store_stock_history sh
    JOIN store_locations sl ON sl.id = sh.store_id
    JOIN store_items si ON si.id = sh.item_id
    WHERE sh.id = $1`, [id])).rows[0] : null;
  if (!row) throw fail(404, 'This entry no longer exists');
  const access = await enforceBranchAccess(req, res, { branch: row.branch, store_id: row.store_id });
  if (!access.ok) throw fail(403, 'Access denied');
  // Edits of the same item take turns, so two people never change the same receipt at once
  await lockItems(client, row.store_id, [row.item_id]);
  const events = ((await receivingEvents(client, { storeId: row.store_id, itemIds: [row.item_id] }))[row.item_id] || [])
    .map(e => ({ ...e, item_id: row.item_id }));
  const receipt = events.find(e => e.id === id);
  if (!receipt) throw fail(404, 'This entry no longer exists');
  const line = receipt.source === 'PURCHASE' ? (await purchaseLinesOf(client, row.store_id, events))(receipt) : null;
  if (receipt.source === 'PURCHASE' && !line) throw fail(409, 'The purchase of this entry could not be matched, so it cannot be changed here.');

  if (isOperationalStoreRole(getRole(req))) {
    if (!isTodayOrYesterday(receipt.date)) throw fail(403, 'Entries older than yesterday are read-only for your role.');
    const count = receipt.source === 'STOCK_ENTRY'
      ? (await client.query('SELECT status FROM store_stock_entries WHERE store_id = $1 AND entry_number = $2', [row.store_id, receipt.reference])).rows[0]
      : await countIncluding(client, { storeId: row.store_id, itemId: row.item_id, receipt });
    if (count?.status === 'Submitted') throw fail(400, 'This delivery is part of a submitted shift. Reopen the shift first.');
  }
  return { ...row, receipt, line };
}

// The bill, the payment and the supplier balance follow a changed purchase line. Earlier ledger
// rows stay; the difference is a row of its own.
async function settlePurchase(client, { line, next, userName }) {
  if (next) {
    await client.query(`
      UPDATE store_purchase_items SET quantity = $1, unit_price = $2, tax_amount = $3, total_price = $4, purchase_quantity = $5 WHERE id = $6
    `, [next.quantity, next.unitPrice, next.tax, next.lineTotal, next.purchaseQuantity, line.id]);
  } else {
    await client.query('DELETE FROM store_purchase_items WHERE id = $1', [line.id]);
  }
  await client.query(`
    UPDATE store_purchases p
    SET subtotal = t.total - t.tax, tax_amount = t.tax, total_amount = t.total,
        status = CASE WHEN t.lines = 0 THEN 'Cancelled' ELSE p.status END, updated_at = NOW()
    FROM (SELECT COUNT(*) AS lines, COALESCE(SUM(total_price), 0) AS total, COALESCE(SUM(tax_amount), 0) AS tax
          FROM store_purchase_items WHERE purchase_id = $1) t
    WHERE p.id = $1
  `, [line.purchase_id]);

  const diff = r2((next ? next.lineTotal : 0) - num(line.total_price));
  if (line.vendor_id && diff !== 0) {
    const post = (type, comment) => client.query(`
      INSERT INTO store_vendor_transactions (
        vendor_id, purchase_id, transaction_type, amount, payment_method, reference_number, performed_by_name, comments
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    `, [line.vendor_id, line.purchase_id, type, Math.abs(diff), line.payment_method || 'Cash', line.purchase_number, userName, comment]);
    await post(diff > 0 ? 'PURCHASE_BILL' : 'CREDIT_NOTE', `${line.purchase_number}: line ${next ? 'corrected' : 'deleted'} in Stock Add Entries`);
    if (line.payment_status === 'Paid') {
      await post(diff > 0 ? 'PAYMENT' : 'PAYMENT_REFUND', `${line.purchase_number}: payment follows the corrected bill`);
    } else {
      await client.query('UPDATE store_vendors SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2', [diff, line.vendor_id]);
    }
  }
  // Last prices = the latest purchase that still exists
  if (line.vendor_id) {
    await client.query(`
      UPDATE store_vendor_items vi SET last_quoted_price = l.unit_price FROM (
        SELECT pi.unit_price FROM store_purchase_items pi JOIN store_purchases p ON p.id = pi.purchase_id
        WHERE pi.item_id = $1 AND p.vendor_id = $2 AND p.status = 'Received' ORDER BY pi.id DESC LIMIT 1) l
      WHERE vi.item_id = $1 AND vi.vendor_id = $2
    `, [line.item_id, line.vendor_id]);
  }
  await client.query(`
    UPDATE store_items si SET last_purchase_price = l.unit_price, updated_at = NOW() FROM (
      SELECT pi.unit_price FROM store_purchase_items pi JOIN store_purchases p ON p.id = pi.purchase_id
      WHERE pi.item_id = $1 AND p.status = 'Received' ORDER BY pi.id DESC LIMIT 1) l
    WHERE si.id = $1
  `, [line.item_id]);
}

// next = null deletes the receipt.
async function changeReceipt(client, req, found, next) {
  const { store_id: storeId, item_id: itemId, branch, name, primary_unit: unit, receipt, line } = found;
  const userName = userOf(req);
  const deleted = !next;
  const delta = r3((next ? next.quantity : 0) - receipt.quantity);
  const priceChanged = line && next && next.lineTotal !== num(line.total_price);
  const what = deleted
    ? `Deleted: ${receipt.quantity} ${unit} received on ${receipt.date}`
    : `Edited: received ${receipt.quantity} → ${next.quantity} ${unit}${priceChanged ? `, price ${num(line.total_price)} → ${next.lineTotal}` : ''}`;
  const reason = [what, String(req.body?.reason || '').trim().slice(0, 300)].filter(Boolean).join('. ');

  let result;
  if (receipt.source === 'STOCK_ENTRY') {
    result = await adjustTypedReceipt(client, { storeId, itemId, receipt, delta, deleted, userName, reason });
  } else {
    const unitPrice = line && next ? next.unitPrice : receipt.unit_price;
    let value = 0;
    if (next) value = line ? next.lineTotal : r2(next.quantity * unitPrice);
    result = await adjustReceipt(client, {
      storeId, itemId, receipt, delta, valueDelta: r2(value - receipt.value), unitPrice, deleted, userName, reason
    });
    if (line) await settlePurchase(client, { line, next, userName });
  }
  await recordActivityLog(client, {
    module: 'Store', action: deleted ? 'STOCK_RECEIPT_DELETED' : 'STOCK_RECEIPT_EDITED', entity_id: itemId, entity_name: name,
    description: `${name} (${receipt.reference}): ${reason}`,
    old_data: { quantity: receipt.quantity, total_price: line ? num(line.total_price) : undefined },
    new_data: next ? { quantity: next.quantity, total_price: line ? next.lineTotal : undefined } : { deleted: true },
    performed_by: userName, branch
  });
  const effect = result.count
    ? `It was already counted: available stays ${result.stockAfter} ${unit}, consumption is recalculated.`
    : `Available: ${result.stockAfter} ${unit}.`;
  return { success: true, message: `Entry ${deleted ? 'deleted' : 'updated'}. ${effect}`, current_stock: result.stockAfter };
}

// -------------------------------------------------------------
// PUT /api/store/receipts/:id { quantity | purchase_quantity, total_price, reason, expected_quantity }
// DELETE /api/store/receipts/:id
// -------------------------------------------------------------
router.put('/:id', EDIT, (req, res) => inTransaction(res, 'update the entry', async (client) => {
  const found = await loadReceipt(client, req, res);
  const { receipt, line } = found;
  const { expected_quantity, total_price } = req.body;
  if (expected_quantity !== undefined && r3(expected_quantity) !== receipt.quantity) {
    throw fail(409, 'This entry was changed on another screen. Reload and try again.');
  }
  // A line bought in cartons is edited in cartons, with the conversion it was bought with
  const inPurchaseUnit = !!line && num(line.purchase_factor) > 0 && num(line.purchase_quantity) > 0;
  const typed = inPurchaseUnit ? req.body.purchase_quantity : req.body.quantity;
  if (!validQuantity(typed)) throw fail(400, 'Enter a quantity above 0. To remove the entry, delete it.');
  let next = { quantity: r3(typed) };
  if (line) {
    if (total_price === undefined || total_price === null || total_price === '' || !(Number(total_price) >= 0)) {
      throw fail(400, 'Enter a total price of 0 or more');
    }
    const p = inPurchaseUnit
      ? convertLine({ purchaseQuantity: typed, factor: num(line.purchase_factor), total: total_price, source: 'total' })
      : { ...priceLine({ quantity: r3(typed), total: total_price, source: 'total' }), purchaseQuantity: null };
    const tax = r2(p.totalPrice * num(line.tax_rate) / 100);
    next = { ...p, tax, lineTotal: r2(p.totalPrice + tax) };
  }
  if (next.quantity === receipt.quantity && (!line || next.lineTotal === num(line.total_price))) {
    return { success: true, message: 'Nothing changed.' };
  }
  return changeReceipt(client, req, found, next);
}));

router.delete('/:id', EDIT, (req, res) => inTransaction(res, 'delete the entry', async (client) => (
  changeReceipt(client, req, await loadReceipt(client, req, res), null)
)));

module.exports = router;
