// Store Management stock tests through the real routes and a real PostgreSQL.
// They create and drop a schema of their own, and only run with a dedicated test database:
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/test npm run test:store
// DATABASE_URL is never used here.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) {
  test('store stock routes (set TEST_DATABASE_URL to run)', { skip: true }, () => {});
} else {
  const { Pool } = require('pg');
  const SCHEMA = `store_test_${process.pid}`;
  const pool = new Pool({ connectionString: URL_, options: `-c search_path=${SCHEMA} -c timezone=Asia/Riyadh` });
  pool.queryWithRetry = pool.query.bind(pool);
  const dbPath = path.join(__dirname, '../db.js');
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: pool };
  process.env.JWT_SECRET = 'test-secret';
  // Invoice files of the tests never reach the real upload folder
  const fs = require('node:fs');
  const FILES = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'store-invoices-'));
  process.env.STORE_INVOICE_DIR = FILES;

  const express = require('express');
  const jwt = require('jsonwebtoken');
  let server;
  let base;
  let vendorId;
  let itemNo = 0;
  const token = (role, branch) => jwt.sign({ id: null, username: `t-${role}`, role, branch }, 'test-secret');
  const ADMIN = token('Admin');
  const STORE = token('Store Man', 'Branch 1');

  const api = async (method, url, body, tok = ADMIN) => {
    const res = await fetch(`${base}/api/store${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, data: await res.json() };
  };
  const ok = async (...args) => {
    const r = await api(...args);
    assert.ok(r.status < 300, `${args[0]} ${args[1]} → ${r.status} ${JSON.stringify(r.data)}`);
    return r.data;
  };

  const { today } = require('../middleware/storeAuth').getSaudiTodayAndYesterday();
  const day = (offset) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  const prevMonth = (dd) => {
    const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - 1);
    return `${d.toISOString().slice(0, 7)}-${dd}`;
  };

  const newItem = async () => {
    itemNo += 1;
    const it = await ok('POST', '/items', { name: `Item ${itemNo}`, primary_unit: 'KG', default_vendor_id: vendorId });
    return it.id;
  };
  const buy = (itemId, quantity, price, date = today) => ok('POST', '/purchases', {
    vendor_id: vendorId, branch: 'Branch 1', invoice_date: date, payment_status: 'Paid',
    items: [{ item_id: itemId, quantity, unit: 'KG', ...price }]
  });
  const sheet = async (itemId, date = today, shift = 'Day') => {
    const s = await ok('GET', `/entries/sheet-data?branch=Branch 1&entry_date=${date}&shift=${shift}`);
    return { ...s.items.find(i => i.item_id === itemId), entry: s.entry, breakdown: s.received_breakdown.find(b => b.item_id === itemId) };
  };
  // What the price window sends for a delivery (ignored when nothing new was received)
  const PRICE = { unit_price: 10, price_source: 'unit' };
  const count = (itemId, vals, { date = today, shift = 'Day', tok, ...extra } = {}) => api('POST', '/entries/save', {
    branch: 'Branch 1', entry_date: date, shift, action: 'DRAFT', partial: true, ...extra,
    items: [{ item_id: itemId, unit: 'KG', receive_price: PRICE, ...vals }]
  }, tok);
  const counted = async (...args) => {
    const r = await count(...args);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data;
  };

  // Every place that shows stock must agree, and the books must add up.
  const assertStock = async (itemId, expected) => {
    const inv = (await ok('GET', '/inventory?branch=Branch 1')).filter(r => r.item_id === itemId);
    assert.equal(inv.length, 1, 'listed once');
    assert.equal(Number(inv[0].current_stock), expected, 'inventory list');
    const vi = (await ok('GET', `/vendors/${vendorId}/items?branch=Branch 1`)).find(r => r.item_id === itemId);
    assert.equal(Number(vi.available_quantity), expected, 'purchase screen');
    assert.equal((await sheet(itemId)).current_stock, expected, 'stock entry');
    const st = await ok('GET', `/inventory/${itemId}/statement?store_id=${inv[0].store_id}`);
    assert.equal(st.opening_balance, 0, 'history adds up to current stock');
    assert.equal(st.events.length ? st.events.at(-1).remaining : 0, expected, 'stock history');
    const monthly = (await ok('GET', '/inventory/monthly?branch=Branch 1')).rows.find(r => r.item_id === itemId);
    assert.equal(monthly.remaining, expected, 'monthly remaining');
    assert.equal(
      Math.round((monthly.opening_stock + monthly.purchased - monthly.consumed + monthly.adjustment) * 1000) / 1000, expected, 'monthly formula');
    return { inv: inv[0], statement: st, monthly };
  };

  test.before(async () => {
    await pool.query(`CREATE SCHEMA ${SCHEMA}`);
    await pool.query(`
      CREATE TABLE users (id SERIAL PRIMARY KEY, username TEXT);
      CREATE TABLE items (id SERIAL PRIMARY KEY, name TEXT);
      CREATE TABLE activity_logs (
        id SERIAL PRIMARY KEY, module TEXT, action TEXT, entity_id TEXT, entity_name TEXT, description TEXT, reason TEXT,
        old_data JSONB, new_data JSONB, performed_by TEXT, branch TEXT, month TEXT, created_at TIMESTAMPTZ);
    `);
    const app = express();
    app.use(express.json({ limit: '10mb' })); // as in server.js
    app.use('/api/store', require('../routes/store'));
    await new Promise(r => { server = app.listen(0, r); });
    base = `http://127.0.0.1:${server.address().port}`;
    vendorId = (await ok('POST', '/vendors', { name: 'Vendor' })).id;
  });
  test.after(async () => {
    server?.close();
    await pool.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
    await pool.end();
    fs.rmSync(FILES, { recursive: true, force: true });
  });

  test('Test 1 + 4 + 5: count, edit, and every screen in step', async () => {
    const id = await newItem();
    await buy(id, 50, { total_price: 2500 }, day(-2));
    await counted(id, { previous_stock: 0, received_stock: 50, in_hand_count: 50 }, { date: day(-1), shift: 'Night' });
    await buy(id, 100, { total_price: 5000 });
    let row = await sheet(id);
    assert.deepEqual([row.previous_stock, row.received_stock], [50, 100]);
    const saved = await counted(id, { previous_stock: 50, received_stock: 100, in_hand_count: 120, ledger_seq: row.ledger_seq });
    const b = saved.received_breakdown.find(x => x.item_id === id);
    assert.deepEqual(
      [b.previous_stock, b.received_stock, b.in_hand_stock, b.calculated_consumption, b.purchase_total, b.per_item_price].map(Number),
      [50, 100, 120, 30, 5000, 50]);
    await assertStock(id, 120);

    row = await sheet(id);
    await counted(id, { previous_stock: 50, received_stock: 100, in_hand_count: 110, ledger_seq: row.ledger_seq });
    row = await sheet(id);
    assert.deepEqual([row.calculated_consumption, row.in_hand_count], [40, 110]);
    const { monthly, statement } = await assertStock(id, 110);
    assert.equal(monthly.consumed, 40 + 0);
    assert.equal(statement.events.filter(e => e.type === 'STOCK_ENTRY').length, 2, 'the edit did not add an entry');
    // saving the same values again changes nothing
    await counted(id, { previous_stock: 50, received_stock: 100, in_hand_count: 110 });
    await assertStock(id, 110);
  });

  test('Test 2 + 3: total ↔ per item price, totals kept to the cent, previous quantity stored', async () => {
    const id = await newItem();
    const p1 = (await buy(id, 100, { total_price: 5000, price_source: 'total' })).purchase;
    const p2 = (await buy(id, 100, { unit_price: 60, price_source: 'unit' })).purchase;
    const p3 = (await buy(id, 3, { total_price: 100, unit_price: 33.33, price_source: 'total' })).purchase;
    const line = async (p) => (await ok('GET', `/purchases/${p.id}`)).items.map(i =>
      [i.previous_quantity, i.quantity, i.total_price, i.unit_price].map(Number))[0];
    assert.deepEqual(await line(p1), [0, 100, 5000, 50]);
    assert.deepEqual(await line(p2), [100, 100, 6000, 60]);
    assert.deepEqual(await line(p3), [200, 3, 100, 33.3333]);
    assert.equal(Number(p3.total_amount), 100);
    await assertStock(id, 203);
  });

  test('Draft purchase completed later keeps its total', async () => {
    const id = await newItem();
    const { draft } = await ok('POST', '/purchases/draft', {
      vendor_id: vendorId, branch: 'Branch 1', invoice_date: today, items: [{ item_id: id, quantity: 7, total_price: 100, unit: 'KG' }]
    });
    await assertStock(id, 0);
    const done = await ok('POST', `/purchases/${draft.id}/complete`, {});
    assert.equal(Number(done.purchase.total_amount), 100);
    await assertStock(id, 7);
    assert.equal((await api('POST', `/purchases/${draft.id}/complete`, {})).status, 400);
    await assertStock(id, 7);
  });

  test('Purchase after a saved count is not double counted when the count is edited', async () => {
    const id = await newItem();
    await buy(id, 50, { total_price: 50 }, day(-1));
    await counted(id, { previous_stock: 50, received_stock: 0, in_hand_count: 50 });
    await buy(id, 40, { total_price: 40 });
    await assertStock(id, 90);
    const row = await sheet(id);
    assert.equal(row.new_received, 40);
    await counted(id, { previous_stock: 50, received_stock: 40, in_hand_count: 70, ledger_seq: row.ledger_seq });
    const after = await sheet(id);
    assert.deepEqual([after.calculated_consumption, after.new_received], [20, 0]);
    await assertStock(id, 70);
  });

  test('Purchase recorded while the sheet is open stays on top of the count', async () => {
    const id = await newItem();
    await buy(id, 50, { total_price: 50 }, day(-1));
    const row = await sheet(id);
    await buy(id, 10, { total_price: 10 });
    await counted(id, { previous_stock: 50, received_stock: 0, in_hand_count: 45, ledger_seq: row.ledger_seq });
    await assertStock(id, 55);
  });

  test('Previous typed by hand is used, and stock still equals In-Hand', async () => {
    const id = await newItem();
    await counted(id, { previous_stock: 50, previous_manual: true, received_stock: 100, in_hand_count: 120 });
    const row = await sheet(id);
    assert.deepEqual([row.previous_stock, row.calculated_consumption, row.previous_manual], [50, 30, true]);
    const { monthly } = await assertStock(id, 120);
    assert.deepEqual([monthly.purchased, monthly.consumed], [100, 30]);
    await counted(id, { previous_stock: 60, previous_manual: true, received_stock: 100, in_hand_count: 120 });
    assert.equal((await sheet(id)).calculated_consumption, 40);
    await assertStock(id, 120);
  });

  test('Surplus must be confirmed and is an adjustment, not consumption', async () => {
    const id = await newItem();
    await buy(id, 50, { total_price: 50 });
    const bad = await count(id, { previous_stock: 0, received_stock: 50, in_hand_count: 55 });
    assert.deepEqual([bad.status, bad.data.code], [409, 'SURPLUS_CONFIRM']);
    await assertStock(id, 50);
    await counted(id, { previous_stock: 0, received_stock: 50, in_hand_count: 55 }, { accept_surplus: true });
    const { monthly } = await assertStock(id, 55);
    assert.deepEqual([monthly.consumed, monthly.adjustment], [0, 5]);
  });

  test('Editing, adding and deleting counts before a later count', async () => {
    const id = await newItem();
    await buy(id, 100, { total_price: 100 }, day(-5));
    await counted(id, { previous_stock: 0, received_stock: 100, in_hand_count: 100 }, { date: day(-5), shift: 'Day' });
    await counted(id, { previous_stock: 100, received_stock: 0, in_hand_count: 80 }, { date: day(-3) });
    await counted(id, { previous_stock: 80, received_stock: 0, in_hand_count: 60 }, { date: day(-1) });
    await assertStock(id, 60);
    // edit the middle one: consumption moves, stock does not
    await counted(id, { previous_stock: 100, received_stock: 0, in_hand_count: 75 }, { date: day(-3) });
    assert.equal((await sheet(id, day(-3))).calculated_consumption, 25);
    assert.deepEqual([(await sheet(id, day(-1))).previous_stock, (await sheet(id, day(-1))).calculated_consumption], [75, 15]);
    await assertStock(id, 60);
    // add one in between
    await counted(id, { previous_stock: 75, received_stock: 0, in_hand_count: 70 }, { date: day(-2) });
    assert.deepEqual([(await sheet(id, day(-1))).previous_stock, (await sheet(id, day(-1))).calculated_consumption], [70, 10]);
    const { statement } = await assertStock(id, 60);
    assert.deepEqual(statement.events.map(e => e.remaining), [100, 100, 75, 70, 60]);
    assert.ok(statement.events.every(e => e.adjustment === 0));
    // delete the middle one, then the last one
    const mid = await sheet(id, day(-3));
    await ok('DELETE', `/entries/${mid.entry.id}/items/${id}`);
    assert.equal((await sheet(id, day(-2))).calculated_consumption, 30);
    await assertStock(id, 60);
    const last = await sheet(id, day(-1));
    await ok('DELETE', `/entries/${last.entry.id}/items/${id}`);
    const { statement: st2 } = await assertStock(id, 70);
    assert.equal(st2.events.reduce((s, e) => s + e.consumed, 0), 30);
  });

  test('Deleting a whole entry restores the stock', async () => {
    const id = await newItem();
    await buy(id, 30, { total_price: 30 });
    await counted(id, { previous_stock: 0, received_stock: 30, in_hand_count: 12 }, { shift: 'Night' });
    await assertStock(id, 12);
    const { entry } = await sheet(id, today, 'Night');
    await ok('DELETE', `/entries/${entry.id}`);
    await assertStock(id, 30);
    assert.equal((await sheet(id, today, 'Night')).entry, null);
  });

  test('Back-dated count: a newer purchase stays on top', async () => {
    const id = await newItem();
    await buy(id, 50, { total_price: 50 }, day(-3));
    await buy(id, 40, { total_price: 40 });
    const row = await sheet(id, day(-1), 'Night');
    assert.deepEqual([row.previous_stock, row.received_stock], [50, 0]);
    await counted(id, { previous_stock: 50, received_stock: 0, in_hand_count: 45, ledger_seq: row.ledger_seq }, { date: day(-1), shift: 'Night' });
    await assertStock(id, 85);
  });

  test('Month to month: remaining carries forward, consumption starts from zero', async () => {
    const id = await newItem();
    await buy(id, 100, { total_price: 100 }, prevMonth('05'));
    await counted(id, { previous_stock: 0, received_stock: 100, in_hand_count: 50 }, { date: prevMonth('20') });
    const prev = (await ok('GET', `/inventory/monthly?branch=Branch 1&month=${prevMonth('01').slice(0, 7)}`)).rows.find(r => r.item_id === id);
    assert.deepEqual([prev.opening_stock, prev.purchased, prev.consumed, prev.remaining], [0, 100, 50, 50]);
    let { monthly } = await assertStock(id, 50);
    assert.deepEqual([monthly.opening_stock, monthly.consumed, monthly.remaining], [50, 0, 50]);
    await buy(id, 20, { total_price: 20 });
    await counted(id, { previous_stock: 50, received_stock: 20, in_hand_count: 60 });
    ({ monthly } = await assertStock(id, 60));
    assert.deepEqual([monthly.opening_stock, monthly.purchased, monthly.consumed], [50, 20, 10]);
  });

  test('Submit locks the sheet; store users cannot delete it; bad input is refused', async () => {
    const id = await newItem();
    await buy(id, 10, { total_price: 10 });
    const d = { date: day(-1), shift: 'Day', tok: STORE };
    await counted(id, { previous_stock: 10, previous_manual: true, received_stock: 0, in_hand_count: 10 }, d);
    const body = { branch: 'Branch 1', entry_date: day(-1), shift: 'Day', action: 'SUBMIT', items: [] };
    await ok('POST', '/entries/save', body, STORE);
    assert.equal((await count(id, { previous_stock: 10, received_stock: 0, in_hand_count: 5 }, d)).status, 400);
    assert.equal((await count(id, { previous_stock: 10, received_stock: 0, in_hand_count: 5 }, { ...d, partial: false })).status, 400);
    const { entry } = await sheet(id, day(-1));
    assert.equal((await api('DELETE', `/entries/${entry.id}`, null, STORE)).status, 400);
    assert.equal((await count(id, { previous_stock: 1, received_stock: 0, in_hand_count: -5 })).status, 400);
    assert.equal((await count(id, { previous_stock: 1, received_stock: 0, in_hand_count: 1 }, { date: day(1) })).status, 400);
    assert.equal((await api('POST', '/purchases', {
      vendor_id: vendorId, branch: 'Branch 1', invoice_date: today, items: [{ item_id: id, quantity: 0, total_price: 1 }]
    })).status, 400);
  });

  test('Simultaneous purchases and a count do not lose stock', async () => {
    const a = await newItem();
    const b = await newItem();
    const two = (x, y) => ok('POST', '/purchases/draft', {
      vendor_id: vendorId, branch: 'Branch 1', invoice_date: today,
      items: [{ item_id: x, quantity: 1, total_price: 1 }, { item_id: y, quantity: 1, total_price: 1 }]
    });
    const drafts = await Promise.all([two(a, b), two(b, a), two(a, b), two(b, a)]);
    const results = await Promise.all(drafts.map(d => api('POST', `/purchases/${d.draft.id}/complete`, {})));
    const done = results.filter(r => r.status === 200).length;
    assert.equal(done, 4, JSON.stringify(results.map(r => r.data.error)));
    await assertStock(a, 4);
    await assertStock(b, 4);
  });

  test('Rows saved by the previous version are upgraded without changing stock', async () => {
    const id = await newItem();
    await buy(id, 50, { total_price: 50 }, day(-1));
    await counted(id, { previous_stock: 50, received_stock: 0, in_hand_count: 45 });
    await buy(id, 40, { total_price: 40 });
    await pool.query('UPDATE store_stock_entry_items SET covered_history_id = NULL WHERE item_id = $1', [id]);
    await pool.query('UPDATE store_purchase_items SET previous_quantity = NULL WHERE item_id = $1', [id]);
    const { STORE_STOCK_ENGINE_SQL } = require('../routes/store/schema');
    await pool.query(STORE_STOCK_ENGINE_SQL);
    await assertStock(id, 85);
    assert.equal((await sheet(id)).new_received, 40);
    const prev = await pool.query('SELECT previous_quantity FROM store_purchase_items WHERE item_id = $1 ORDER BY id', [id]);
    assert.deepEqual(prev.rows.map(r => Number(r.previous_quantity)), [0, 45]);
  });

  // ---- deliveries typed in Stock Entry, and the period summary
  const summaryOf = async (itemId, query = 'period=total') => {
    const r = (await ok('GET', `/inventory/summary?branch=Branch 1&${query}`)).rows.find(x => x.item_id === itemId);
    assert.equal(Math.round((r.opening_stock + r.purchased - r.consumed + r.adjustment) * 1000) / 1000, r.remaining, 'summary formula');
    return r;
  };
  const brief = (r) => [r.opening_stock, r.purchased, r.consumed, r.remaining];
  const ledger = async (itemId) => (await pool.query(
    'SELECT movement_type AS t, quantity_change AS q, stock_before AS b, stock_after AS a FROM store_stock_history WHERE item_id = $1 ORDER BY id', [itemId]
  )).rows.map(r => [r.t, Number(r.q), Number(r.b), Number(r.a)]);

  test('800 then 90 received, 860 in hand: 30 consumed, both receipts kept', async () => {
    const id = await newItem();
    await counted(id, { previous_stock: 0, received_stock: 800, in_hand_count: 800, saved_received: null });
    let row = await sheet(id);
    assert.deepEqual([row.saved_received, row.purchased_received, row.receipts.map(r => r.quantity)], [800, 0, [800]]);
    await counted(id, { previous_stock: 0, received_stock: 890, in_hand_count: 860, saved_received: 800 });
    const { statement } = await assertStock(id, 860);
    assert.deepEqual(statement.events.map(e => [e.received, e.consumed, e.adjustment, e.receipts.map(r => r.quantity)]), [[890, 30, 0, [800, 90]]]);
    assert.ok(statement.events[0].receipts.every(r => r.at && r.user));
    const total = await summaryOf(id);
    assert.deepEqual([total.previous_receiving, total.new_receiving, ...brief(total)], [800, 90, 0, 890, 30, 860]);
    // saving again, or sending the same save twice, adds neither receipts nor consumption
    await counted(id, { previous_stock: 0, received_stock: 890, in_hand_count: 860, saved_received: 800 });
    row = await sheet(id);
    await counted(id, { previous_stock: 0, received_stock: 890, in_hand_count: 860, saved_received: 890, ledger_seq: row.ledger_seq });
    assert.deepEqual(await ledger(id), [
      ['MANUAL_RECEIPT', 800, 0, 800], ['STOCK_COUNT', 0, 800, 800], ['MANUAL_RECEIPT', 90, 800, 890], ['STOCK_COUNT_EDIT', -30, 890, 860]]);
    // recounted: the consumption is replaced, not added
    await counted(id, { previous_stock: 0, received_stock: 890, in_hand_count: 850, saved_received: 890 });
    assert.deepEqual(brief(await summaryOf(id)), [0, 890, 40, 850]);
    await assertStock(id, 850);
  });

  test('A delivery typed on an outdated sheet is refused, never overwritten', async () => {
    const id = await newItem();
    await counted(id, { previous_stock: 0, received_stock: 800, in_hand_count: 800, saved_received: null });
    for (const seen of [null, 500]) {
      const r = await count(id, { previous_stock: 0, received_stock: 90, in_hand_count: 60, saved_received: seen });
      assert.deepEqual([r.status, r.data.code], [409, 'RECEIVED_CHANGED']);
    }
    await assertStock(id, 800);
  });

  test('The old wrong row (90 over 800) is put right by correcting Received; deleting it leaves nothing', async () => {
    const id = await newItem();
    await counted(id, { previous_stock: 0, received_stock: 90, in_hand_count: 860 }, { accept_surplus: true });
    // as the previous version saved it: no receipt rows
    await pool.query("UPDATE store_stock_history SET movement_type = 'STOCK_COUNT_EDIT' WHERE item_id = $1 AND movement_type = 'MANUAL_RECEIPT'", [id]);
    assert.deepEqual(brief(await summaryOf(id)), [0, 90, 0, 860]);
    await counted(id, { previous_stock: 0, received_stock: 890, in_hand_count: 860, saved_received: 90, received_correction: true });
    const t = await summaryOf(id);
    assert.deepEqual([...brief(t), t.adjustment], [0, 890, 30, 860, 0]);
    await assertStock(id, 860);
    const row = await sheet(id);
    assert.equal((await api('DELETE', `/entries/${row.entry.id}/items/${id}`)).status, 200);
    assert.deepEqual(brief(await summaryOf(id)), [0, 0, 0, 0]);
    // entered again on the same sheet: the deleted receipts do not come back
    await counted(id, { previous_stock: 0, received_stock: 5, in_hand_count: 5, saved_received: null });
    const again = await summaryOf(id);
    assert.deepEqual([again.previous_receiving, again.new_receiving, again.remaining], [0, 5, 5]);
    await assertStock(id, 5);
    // a typing mistake corrected down changes the receipt instead of adding one
    await counted(id, { previous_stock: 0, received_stock: 3, in_hand_count: 2, saved_received: 5, received_correction: true });
    assert.deepEqual((await sheet(id)).receipts.map(r => r.quantity), [3]);
    assert.ok((await ledger(id)).every(([, , b, a]) => b >= 0 && a >= 0));
    await assertStock(id, 2);
  });

  test('Received cannot be less than what Purchases already added', async () => {
    const id = await newItem();
    await buy(id, 800, { total_price: 800 });
    await buy(id, 90, { total_price: 90 });
    const r = await count(id, { previous_stock: 0, received_stock: 90, in_hand_count: 860, saved_received: null }, { accept_surplus: true });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /890 already received/);
    await counted(id, { previous_stock: 0, received_stock: 890, in_hand_count: 860, saved_received: null });
    const t = await summaryOf(id);
    assert.deepEqual([t.previous_receiving, t.new_receiving, ...brief(t)], [800, 90, 0, 890, 30, 860]);
    // a purchase and a typed delivery together
    await counted(id, { previous_stock: 0, received_stock: 900, in_hand_count: 860, saved_received: 890 });
    const row = await sheet(id);
    assert.deepEqual([row.purchased_received, row.receipts.map(x => x.quantity)], [890, [10]]);
    await assertStock(id, 860);
  });

  test('Today, week, month, custom: only that period is consumed, the stock carries forward', async () => {
    const id = await newItem();
    await buy(id, 900, { total_price: 900 }, day(-40));
    await counted(id, { previous_stock: 900, received_stock: 0, in_hand_count: 850 }, { date: day(-39) });
    await counted(id, { previous_stock: 850, received_stock: 0, in_hand_count: 800 }, { date: day(-1), shift: 'Night' });
    assert.deepEqual(brief(await summaryOf(id, 'period=today')), [800, 0, 0, 800], 'nothing consumed today yet');
    await counted(id, { previous_stock: 800, received_stock: 90, in_hand_count: 860, saved_received: null });
    await counted(id, { previous_stock: 860, received_stock: 0, in_hand_count: 855 }, { shift: 'Night' });
    await assertStock(id, 855);
    assert.deepEqual(brief(await summaryOf(id, 'period=today')), [800, 90, 35, 855]);
    assert.deepEqual(brief(await summaryOf(id)), [0, 990, 135, 855]);
    assert.deepEqual(brief(await summaryOf(id, `period=custom&from=${day(-1)}&to=${day(-1)}`)), [850, 0, 50, 800]);
    assert.deepEqual(brief(await summaryOf(id, `period=custom&from=${day(-39)}&to=${day(-1)}`)), [900, 0, 100, 800]);
    assert.deepEqual(brief(await summaryOf(id, `period=week&date=${day(-40)}`)).slice(0, 2), [0, 900]);

    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    const wk = await summaryOf(id, 'period=week');
    assert.deepEqual(brief(wk), weekday === 0 ? [800, 90, 35, 855] : [850, 90, 85, 855]);
    const lastWeek = await summaryOf(id, `period=week&date=${day(-7)}`);
    assert.equal(lastWeek.remaining, wk.opening_stock, 'weeks join up');
    const mo = await summaryOf(id, 'period=month');
    const monthly = (await ok('GET', '/inventory/monthly?branch=Branch 1')).rows.find(r => r.item_id === id);
    assert.deepEqual(brief(mo), brief(monthly));

    for (const q of ['period=week&date=2026-02-31', `period=month&date=${day(1)}`, 'period=custom&from=2026-02-01', 'period=custom&from=2026-02-02&to=2026-02-01', 'period=x']) {
      assert.equal((await api('GET', `/inventory/summary?branch=Branch 1&${q}`)).status, 400, q);
    }
    assert.equal((await api('GET', '/inventory/summary?branch=Branch 2', undefined, STORE)).status, 403);
  });

  test('A delivery added to an earlier shift leaves the later count and the stock as counted', async () => {
    const id = await newItem();
    await counted(id, { previous_stock: 0, received_stock: 100, in_hand_count: 100, saved_received: null });
    await counted(id, { previous_stock: 100, received_stock: 0, in_hand_count: 70, saved_received: null }, { shift: 'Night' });
    await counted(id, { previous_stock: 0, received_stock: 120, in_hand_count: 110, saved_received: 100 });
    assert.deepEqual(brief(await summaryOf(id)), [0, 120, 50, 70]);
    await assertStock(id, 70);
  });
  // ---- Stock Add Entries: receipts of their own, with edit and delete
  const addStock = (itemId, quantity, extra = {}, tok = ADMIN) => api('POST', '/receipts', { branch: 'Branch 1', item_id: itemId, quantity, ...PRICE, ...extra }, tok);
  const added = async (...args) => {
    const r = await addStock(...args);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data;
  };
  const receiptsOf = async (itemId, query = '') => (await ok('GET', `/receipts?branch=Branch 1${query}`)).rows.filter(r => r.item_id === itemId);
  const countInHand = async (itemId, inHand, opts = {}) => {
    const row = await sheet(itemId, opts.date || today, opts.shift || 'Day');
    return counted(itemId, { in_hand_count: inHand, ledger_seq: row.ledger_seq }, opts);
  };
  const trail = async (itemId) => (await ok('GET', `/inventory/transactions?branch=Branch 1&item_id=${itemId}`)).rows
    .map(r => [r.type_group, r.stock_before, r.change, r.stock_after]).reverse();

  test('A new item is in every period at once, with zero stock and one stock record', async () => {
    const id = await newItem();
    for (const p of ['total', 'today', 'week', 'month']) {
      assert.deepEqual(brief(await summaryOf(id, `period=${p}`)), [0, 0, 0, 0]);
    }
    assert.equal((await ok('GET', '/inventory?branch=Branch 1')).filter(r => r.item_id === id).length, 1);
    assert.equal((await sheet(id)).current_stock, 0);
  });

  test('Add Stock 800 yesterday and 90 today, count 860: 30 consumed, every step recorded', async () => {
    const id = await newItem();
    const a = await added(id, 800, { date: day(-1), note: 'first delivery' });
    const b = await added(id, 90);
    assert.notEqual(a.reference, b.reference);
    assert.equal(b.current_stock, 890);
    assert.deepEqual(brief(await summaryOf(id, 'period=today')), [800, 90, 0, 890]);
    await countInHand(id, 860);
    const row = await sheet(id);
    assert.deepEqual([row.previous_stock, row.received_stock, row.calculated_consumption], [800, 90, 30]);
    assert.deepEqual(brief(await summaryOf(id, 'period=today')), [800, 90, 30, 860]);
    const t = await summaryOf(id);
    assert.deepEqual([t.previous_receiving, t.new_receiving, ...brief(t)], [800, 90, 0, 890, 30, 860]);
    assert.deepEqual(await trail(id), [['receiving', 0, 800, 800], ['receiving', 800, 90, 890], ['consumption', 890, -30, 860]]);
    const { statement } = await assertStock(id, 860);
    assert.deepEqual(statement.events.map(e => [e.type, e.received, e.consumed, e.adjustment]), [['STOCK_RECEIPT', 800, 0, 0], ['STOCK_RECEIPT', 90, 0, 0], ['STOCK_ENTRY', 0, 30, 0]]);
    const log = (await ok('GET', `/inventory/transactions?branch=Branch 1&item_id=${id}`)).rows;
    assert.ok(log.every(r => r.item_name && r.created_at && r.performed_by_name === 't-Admin' && r.unit === 'KG'));
    assert.deepEqual((await receiptsOf(id)).map(r => [r.quantity, r.date, r.can_edit]), [[90, today, true], [800, day(-1), true]]);
    assert.deepEqual((await receiptsOf(id, `&from=${today}&to=${today}`)).map(r => r.quantity), [90]);
  });

  test('Editing and deleting a delivery that is not counted yet moves the stock', async () => {
    const id = await newItem();
    await added(id, 100);
    await added(id, 50);
    const [second, first] = await receiptsOf(id);
    await ok('PUT', `/receipts/${second.id}`, { quantity: 40, expected_quantity: 50 });
    await assertStock(id, 140);
    assert.equal((await api('PUT', `/receipts/${second.id}`, { quantity: 45, expected_quantity: 50 })).status, 409, 'changed meanwhile');
    await ok('DELETE', `/receipts/${second.id}`);
    await assertStock(id, 100);
    assert.equal((await api('DELETE', `/receipts/${second.id}`)).status, 404, 'deleting twice changes nothing');
    await assertStock(id, 100);
    assert.deepEqual((await receiptsOf(id)).map(r => r.id), [first.id]);
    assert.deepEqual(brief(await summaryOf(id)), [0, 100, 0, 100]);
    assert.deepEqual(await trail(id), [
      ['receiving', 0, 100, 100], ['receiving', 100, 50, 150], ['edited', 150, -10, 140], ['deleted', 140, -40, 100]]);
    for (const q of [0, -5, 'x', '', null]) assert.equal((await api('PUT', `/receipts/${first.id}`, { quantity: q })).status, 400);
  });

  test('Editing and deleting a counted delivery changes consumption, not the counted stock', async () => {
    const id = await newItem();
    await added(id, 800, { date: day(-1) });
    await added(id, 90);
    await countInHand(id, 860);
    await countInHand(id, 850, { shift: 'Night' });
    const [late, early] = await receiptsOf(id);
    await ok('PUT', `/receipts/${late.id}`, { quantity: 100 });
    assert.deepEqual(brief(await summaryOf(id, 'period=today')), [800, 100, 50, 850]);
    await ok('PUT', `/receipts/${early.id}`, { quantity: 790 });
    assert.deepEqual(brief(await summaryOf(id, 'period=today')), [790, 100, 40, 850]);
    await assertStock(id, 850);
    let row = await sheet(id);
    assert.deepEqual([row.previous_stock, row.received_stock, row.calculated_consumption, row.in_hand_count], [790, 100, 30, 860]);
    // the sheet is saved again after the edits: nothing moves twice
    await countInHand(id, 860);
    await assertStock(id, 850);
    await ok('DELETE', `/receipts/${late.id}`);
    row = await sheet(id);
    assert.deepEqual([row.received_stock, row.calculated_consumption, row.surplus_stock], [0, 0, 70]);
    const t = await summaryOf(id);
    assert.deepEqual([...brief(t), t.adjustment], [0, 790, 10, 850, 70]);
    await assertStock(id, 850);
    await ok('DELETE', `/receipts/${early.id}`);
    await assertStock(id, 850);
    assert.ok((await ledger(id)).every(([, , before, after]) => before >= 0 && after >= 0));
  });

  test('A count takes Received from the receipts; one that arrives while counting stays on top', async () => {
    const id = await newItem();
    await added(id, 100);
    const row = await sheet(id);
    await added(id, 20);
    await counted(id, { in_hand_count: 95, ledger_seq: row.ledger_seq });
    let s = await sheet(id);
    assert.deepEqual([s.received_stock, s.calculated_consumption, s.new_received, s.current_stock], [100, 5, 20, 115]);
    // the later one is not counted yet, the earlier one is
    const [late, early] = await receiptsOf(id);
    await ok('PUT', `/receipts/${late.id}`, { quantity: 25 });
    await ok('PUT', `/receipts/${early.id}`, { quantity: 99 });
    s = await sheet(id);
    assert.deepEqual([s.received_stock, s.calculated_consumption, s.new_received, s.current_stock], [99, 4, 25, 120]);
    await countInHand(id, 110);
    s = await sheet(id);
    assert.deepEqual([s.received_stock, s.calculated_consumption, s.new_received], [124, 14, 0]);
    await assertStock(id, 110);
    // a surplus is still asked about
    const r = await count(id, { in_hand_count: 130, ledger_seq: s.ledger_seq });
    assert.deepEqual([r.status, r.data.items[0].surplus], [409, 6]);
    // deleting the count keeps the deliveries
    assert.equal((await api('DELETE', `/entries/${s.entry.id}/items/${id}`)).status, 200);
    await assertStock(id, 124);
    assert.equal((await receiptsOf(id)).length, 2);
  });

  test('Deliveries typed in an earlier count are listed and can be edited and deleted too', async () => {
    const id = await newItem();
    await counted(id, { previous_stock: 0, received_stock: 800, in_hand_count: 800, saved_received: null });
    await counted(id, { previous_stock: 0, received_stock: 890, in_hand_count: 860, saved_received: 800 });
    const [ninety, eight] = await receiptsOf(id);
    assert.deepEqual([ninety.quantity, eight.quantity, eight.source], [90, 800, 'STOCK_ENTRY']);
    await ok('PUT', `/receipts/${eight.id}`, { quantity: 790 });
    assert.deepEqual((await receiptsOf(id)).map(r => r.quantity), [90, 790], 'the right one was changed');
    assert.deepEqual(brief(await summaryOf(id)), [0, 880, 20, 860]);
    await ok('DELETE', `/receipts/${ninety.id}`);
    assert.deepEqual((await receiptsOf(id)).map(r => r.quantity), [790]);
    await assertStock(id, 860);
  });

  test('90 saved over 800: adding the missing 800 and counting again gives 30 consumed', async () => {
    const id = await newItem();
    await counted(id, { previous_stock: 0, received_stock: 90, in_hand_count: 860 }, { accept_surplus: true });
    await added(id, 800);
    await countInHand(id, 860);
    const t = await summaryOf(id);
    assert.deepEqual([...brief(t), t.adjustment], [0, 890, 30, 860, 0]);
    await assertStock(id, 860);
  });

  test('Editing / deleting a purchased line corrects the bill, the supplier and the prices', async () => {
    const id = await newItem();
    const other = await newItem();
    const balance = async () => Number((await pool.query('SELECT current_balance FROM store_vendors WHERE id = $1', [vendorId])).rows[0].current_balance);
    const ledgerSum = async (pid) => (await pool.query(`SELECT COALESCE(SUM(CASE WHEN transaction_type IN ('PURCHASE_BILL', 'PAYMENT_REFUND') THEN amount ELSE -amount END), 0) AS s
      FROM store_vendor_transactions WHERE purchase_id = $1`, [pid])).rows.map(r => Number(r.s))[0];
    const start = await balance();
    const p = (await ok('POST', '/purchases', {
      vendor_id: vendorId, branch: 'Branch 1', invoice_date: today, invoice_number: 'EDIT-1', payment_status: 'Unpaid', payment_method: 'Credit',
      items: [{ item_id: id, quantity: 10, unit: 'KG', total_price: 100 }, { item_id: id, quantity: 5, unit: 'KG', total_price: 50 }, { item_id: other, quantity: 1, unit: 'KG', total_price: 7 }]
    })).purchase;
    assert.equal(await balance(), start + 157);
    const [five, ten] = await receiptsOf(id);
    assert.deepEqual([five.quantity, five.total_price, ten.quantity, ten.vendor_name], [5, 50, 10, 'Vendor']);
    await ok('DELETE', `/receipts/${ten.id}`);
    await assertStock(id, 5);
    assert.equal(await balance(), start + 57);
    // the remaining line of the same item is still matched
    await ok('PUT', `/receipts/${five.id}`, { quantity: 6, total_price: 90 });
    await assertStock(id, 6);
    const d = await ok('GET', `/purchases/${p.id}`);
    assert.equal(Number(d.purchase.total_amount), 97);
    assert.deepEqual(d.items.map(i => [i.quantity, i.unit_price, i.total_price].map(Number)), [[6, 15, 90], [1, 7, 7]]);
    assert.equal(await balance(), start + 97);
    assert.equal(await ledgerSum(p.id), 97);
    assert.equal(Number((await pool.query('SELECT last_purchase_price FROM store_items WHERE id = $1', [id])).rows[0].last_purchase_price), 15);
    assert.equal((await api('PUT', `/receipts/${five.id}`, { quantity: 6 })).status, 400, 'price is required');
    // last lines deleted: the purchase is cancelled and its invoice number can be used again
    await ok('DELETE', `/receipts/${five.id}`);
    await ok('DELETE', `/receipts/${(await receiptsOf(other))[0].id}`);
    assert.equal(await balance(), start);
    assert.equal((await ok('GET', '/purchases?branch=Branch 1')).some(x => x.id === p.id), false);
    await ok('POST', '/purchases', { vendor_id: vendorId, branch: 'Branch 1', invoice_date: today, invoice_number: 'EDIT-1', payment_status: 'Paid', items: [{ item_id: other, quantity: 2, unit: 'KG', total_price: 20 }] });
    // a paid purchase: bill and payment move together, the balance does not
    const paid = (await receiptsOf(other))[0];
    await ok('PUT', `/receipts/${paid.id}`, { quantity: 2, total_price: 16 });
    assert.equal(await balance(), start);
    await assertStock(other, 2);
    assert.equal((await receiptsOf(other))[0].total_price, 16);
  });

  test('A carton purchase is edited in cartons', async () => {
    const it = await ok('POST', '/items', { name: 'Carton oil', primary_unit: 'LTR', secondary_unit: 'CTN', unit_conversion_ratio: 12, convert_purchases: true });
    await ok('POST', '/purchases', { vendor_id: vendorId, branch: 'Branch 1', invoice_date: today, payment_status: 'Paid', items: [{ item_id: it.id, purchase_unit: 'CTN', purchase_quantity: 5, total_price: 600 }] });
    const [r] = await receiptsOf(it.id);
    assert.deepEqual([r.quantity, r.purchase_quantity, r.purchase_unit, r.purchase_factor], [60, 5, 'CTN', 12]);
    await ok('PUT', `/receipts/${r.id}`, { purchase_quantity: 4, total_price: 480 });
    assert.deepEqual((await receiptsOf(it.id)).map(x => [x.quantity, x.purchase_quantity, x.unit_price]), [[48, 4, 10]]);
    assert.equal((await summaryOf(it.id)).remaining, 48);
  });

  test('Who may add, edit and delete stock', async () => {
    const id = await newItem();
    const MGMT = token('Management', 'All');
    assert.equal((await addStock(id, 5, {}, MGMT)).status, 403);
    assert.equal((await addStock(id, 5, { branch: 'Branch 2' }, STORE)).status, 403);
    assert.equal((await addStock(id, 5, { date: day(-2) }, STORE)).status, 403);
    assert.equal((await addStock(id, 5, { date: day(1) })).status, 400);
    assert.equal((await addStock(999999, 5)).status, 404);
    for (const q of [0, -1, 'abc', '', undefined]) assert.equal((await addStock(id, q)).status, 400);
    await added(id, 5, { date: day(-3) });
    await added(id, 7, {}, STORE);
    await ok('POST', '/receipts', { branch: 'Branch 2', item_id: id, quantity: 9, ...PRICE });
    const rows = (await ok('GET', '/receipts?branch=Branch 1', undefined, STORE)).rows.filter(r => r.item_id === id);
    assert.deepEqual(rows.map(r => [r.quantity, r.can_edit]), [[7, true], [5, false]]);
    assert.equal((await api('DELETE', `/receipts/${rows[1].id}`, undefined, STORE)).status, 403);
    const b2 = (await ok('GET', '/receipts?branch=Branch 2')).rows.find(r => r.item_id === id);
    assert.equal((await api('DELETE', `/receipts/${b2.id}`, undefined, STORE)).status, 403, 'another branch');
    assert.equal((await api('GET', '/receipts?branch=Branch 2', undefined, STORE)).status, 403);
    assert.equal((await ok('GET', '/inventory/transactions', undefined, STORE)).rows.some(r => r.branch !== 'Branch 1'), false);
    await assertStock(id, 12);
    // part of a submitted shift: the store user has to reopen it first
    await countInHand(id, 10, { tok: STORE, shift: 'Day' });
    await pool.query("UPDATE store_stock_entries SET status = 'Submitted' WHERE entry_date = $1 AND shift = 'Day' AND branch = 'Branch 1'", [today]);
    assert.equal((await api('DELETE', `/receipts/${rows[0].id}`, undefined, STORE)).status, 400);
    await pool.query("UPDATE store_stock_entries SET status = 'Draft' WHERE entry_date = $1 AND shift = 'Day' AND branch = 'Branch 1'", [today]);
    await ok('DELETE', `/receipts/${rows[0].id}`, undefined, STORE);
    await assertStock(id, 10);
  });

  test('Transaction log: filters, search and pages', async () => {
    const id = await newItem();
    for (let i = 0; i < 52; i += 1) await added(id, 1);
    const page1 = await ok('GET', `/inventory/transactions?branch=Branch 1&item_id=${id}`);
    assert.deepEqual([page1.rows.length, page1.has_more], [50, true]);
    const page2 = await ok('GET', `/inventory/transactions?branch=Branch 1&item_id=${id}&before=${page1.rows.at(-1).id}`);
    assert.deepEqual([page2.rows.length, page2.has_more], [2, false]);
    for (const type of ['receiving', 'consumption', 'adjustment', 'edited', 'deleted']) {
      const { rows } = await ok('GET', `/inventory/transactions?type=${type}&from=${today}&to=${today}`);
      assert.ok(rows.length > 0 && rows.every(r => r.type_group === type), type);
    }
    const ref = page1.rows[0].reference_id;
    assert.deepEqual((await ok('GET', `/inventory/transactions?search=${ref}`)).rows.map(r => r.id), [page1.rows[0].id]);
    assert.equal((await ok('GET', `/inventory/transactions?to=${day(-1)}`)).rows.length, 0);
  });

  test('70 previous + 30 received, 90 in hand: 10 consumed; a second delivery comes on top', async () => {
    const id = await newItem();
    await added(id, 70, { date: day(-1) });
    await counted(id, { previous_stock: 0, received_stock: 70, in_hand_count: 70 }, { date: day(-1), shift: 'Night' });
    let row = await sheet(id);
    assert.deepEqual([row.previous_stock, row.received_stock], [70, 0]);
    await counted(id, { previous_stock: 70, received_stock: 30, saved_received: row.saved_received, in_hand_count: 90, ledger_seq: row.ledger_seq });
    row = await sheet(id);
    assert.deepEqual([row.previous_stock, row.received_stock, row.in_hand_count, row.calculated_consumption], [70, 30, 90, 10]);
    const { monthly } = await assertStock(id, 90);
    assert.deepEqual([monthly.purchased, monthly.consumed], [100, 10]);

    await added(id, 5);
    row = await sheet(id);
    assert.deepEqual([row.calculated_consumption, row.new_received, row.current_stock], [10, 5, 95]);
    await assertStock(id, 95);
    // Counted again: the delivery is part of it now
    await counted(id, { previous_stock: 70, received_stock: 35, saved_received: row.saved_received, in_hand_count: 85, ledger_seq: row.ledger_seq });
    assert.equal((await sheet(id)).calculated_consumption, 20);
    await assertStock(id, 85);
  });

  test('A purchase sent twice is saved once', async () => {
    const id = await newItem();
    const body = { vendor_id: vendorId, branch: 'Branch 1', invoice_date: today, payment_status: 'Paid', request_key: 'p-1', items: [{ item_id: id, quantity: 10, unit: 'KG', total_price: 50 }] };
    const [x, y] = await Promise.all([ok('POST', '/purchases', body), ok('POST', '/purchases', body)]);
    assert.equal(x.purchase.id, y.purchase.id);
    assert.equal([x, y].filter(r => r.already_saved).length, 1);
    await assertStock(id, 10);
    const vendor = await ok('POST', '/purchases', { ...body, request_key: 'p-2' });
    assert.notEqual(vendor.purchase.id, x.purchase.id);
    await assertStock(id, 20);
  });

  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const upload = async (purchaseId, files, tok = ADMIN) => {
    const form = new FormData();
    files.forEach(([name, data]) => form.append('files', new Blob([data]), name));
    const res = await fetch(`${base}/api/store/purchases/${purchaseId}/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${tok}` }, body: form });
    return { status: res.status, data: await res.json() };
  };
  const open = (fileId, tok) => fetch(`${base}/api/store/purchases/attachments/${fileId}`, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });

  test('Invoice pictures and PDFs stay with their purchase and are only for its branch', async () => {
    const id = await newItem();
    const { purchase } = await buy(id, 3, { total_price: 30 });
    const up = await upload(purchase.id, [['فاتورة.png', PNG], ['bill.pdf', Buffer.from('%PDF-1.4 test')]], STORE);
    assert.equal(up.status, 201, JSON.stringify(up.data));
    assert.deepEqual(up.data.attachments.map(a => [a.file_name, a.mime_type, a.uploaded_by_name]),
      [['فاتورة.png', 'image/png', 't-Store Man'], ['bill.pdf', 'application/pdf', 't-Store Man']]);
    assert.equal(fs.readdirSync(FILES).length, 2);
    assert.equal((await ok('GET', `/purchases/${purchase.id}`)).attachments.length, 2);
    assert.equal(Number((await ok('GET', '/purchases?branch=Branch 1')).find(p => p.id === purchase.id).attachments_count), 2);

    const [png] = up.data.attachments;
    const got = await open(png.id, STORE);
    assert.equal(got.headers.get('content-type'), 'image/png');
    assert.ok(Buffer.from(await got.arrayBuffer()).equals(PNG));
    assert.ok([401, 403].includes((await open(png.id)).status), 'not without a login');
    assert.equal((await open(png.id, token('Store Man', 'Branch 2'))).status, 403, 'not for another branch');
    assert.equal((await upload(purchase.id, [['x.png', PNG]], token('Store Man', 'Branch 2'))).status, 403);
    assert.equal((await upload(purchase.id, [['x.png', PNG]], token('Management', 'All'))).status, 403, 'view only');
    assert.equal((await upload(purchase.id, [['fake.png', Buffer.from('<script>alert(1)</script>')]])).status, 400, 'checked by content');
    assert.equal((await upload(purchase.id, [['big.png', Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)])]])).status, 400);
    assert.equal((await upload(999999, [['x.png', PNG]])).status, 404);

    // The stock record shows the purchase with its invoice
    const log = (await ok('GET', `/inventory/transactions?branch=Branch 1&item_id=${id}`)).rows[0];
    const detail = await ok('GET', `/inventory/transactions/${log.id}`, undefined, STORE);
    assert.deepEqual([detail.purchase.id, detail.purchase.attachments.length, detail.record.change], [purchase.id, 2, 3]);
    assert.equal((await api('GET', `/inventory/transactions/${log.id}`, undefined, token('Store Man', 'Branch 2'))).status, 403);

    const left = await ok('DELETE', `/purchases/attachments/${png.id}`, undefined, STORE);
    assert.deepEqual(left.attachments.map(a => a.file_name), ['bill.pdf']);
    await pool.query("UPDATE store_purchase_attachments SET created_at = NOW() - INTERVAL '3 days' WHERE id = $1", [left.attachments[0].id]);
    assert.equal((await api('DELETE', `/purchases/attachments/${left.attachments[0].id}`, undefined, STORE)).status, 403, 'old files: Admin only');
    await new Promise(res => { setTimeout(res, 100); });
    assert.equal(fs.readdirSync(FILES).length, 1);
  });

  test('History of an item by month, and the details of a count', async () => {
    const id = await newItem();
    await added(id, 40, { date: prevMonth('10') });
    await counted(id, { previous_stock: 0, in_hand_count: 30 }, { date: prevMonth('12') });
    await added(id, 5);
    const { store_id: storeId } = (await ok('GET', '/inventory?branch=Branch 1')).find(r => r.item_id === id);
    const now = await ok('GET', `/inventory/${id}/ledger?store_id=${storeId}`, undefined, STORE);
    assert.deepEqual(now.rows.map(r => r.change), [5]);
    assert.deepEqual(now.months, [today.slice(0, 7), prevMonth('10').slice(0, 7)]);
    assert.equal(now.summary.opening_stock, 30);
    const before = await ok('GET', `/inventory/${id}/ledger?store_id=${storeId}&month=${prevMonth('10').slice(0, 7)}`);
    assert.equal(before.rows.length, 2);
    assert.deepEqual([before.summary.purchased, before.summary.consumed, before.summary.remaining], [40, 10, 30]);
    const consumed = before.rows.find(r => r.change < 0);
    const detail = await ok('GET', `/inventory/transactions/${consumed.id}`);
    assert.deepEqual([detail.count.previous_stock, detail.count.in_hand_stock, detail.count.calculated_consumption].map(Number), [40, 30, 10]);
    assert.ok(detail.record.performed_by_name);
    assert.equal((await api('GET', `/inventory/${id}/ledger?store_id=${storeId}`, undefined, token('Store Man', 'Branch 2'))).status, 403);
    assert.equal((await api('GET', `/inventory/${id}/ledger?store_id=${storeId}&month=2999-01`)).status, 400);
  });

  // The client's own row logic against the real routes: what the Stock Entry page does
  const DATA = token('Data Entry', 'Branch 1');
  const loadRows = async (tok = STORE, branch = 'Branch 1') => {
    const C = await import('../../client/src/pages/StoreManagement/countRows.js');
    const s = await ok('GET', `/entries/sheet-data?branch=${branch}&entry_date=${today}&shift=Day`, undefined, tok);
    return { C, s, row: (id) => C.toRow(s.items.find(i => i.item_id === id)) };
  };
  const typed = (C, row, values) => Object.entries(values).reduce((r, [k, v]) => C.editRow(r, k, String(v)), row);
  const saveRows = (C, rows, extra = {}, tok = STORE) => api('POST', '/entries/save', {
    branch: 'Branch 1', entry_date: today, shift: 'Day', action: 'DRAFT', partial: true, items: rows.map(r => ({ ...C.payloadOf(r), receive_price: PRICE })), ...extra
  }, tok);
  const moves = async (id) => Number((await pool.query('SELECT COUNT(*) FROM store_stock_history WHERE item_id = $1', [id])).rows[0].count);

  test('Physical count: the three examples, and saving again records nothing twice', async () => {
    for (const [receive, inHand, expected] of [[30, 90, 10], ['', 60, 10], ['', 80, -10]]) {
      const id = await newItem();
      await added(id, 70, { date: day(-1) });
      let { C, row } = await loadRows();
      let r = row(id);
      assert.deepEqual([r.previous, r.book, r.receive, r.in_hand], ['70', 70, '', '']);
      r = typed(C, r, { receive, in_hand: inHand });
      assert.equal(C.rowMath(r).consumed, expected);
      let res = await saveRows(C, [r]);
      if (expected < 0) {
        assert.deepEqual([res.status, res.data.code], [409, 'SURPLUS_CONFIRM']);
        res = await saveRows(C, [r], { accept_surplus: true });
      }
      assert.equal(res.status, 200, JSON.stringify(res.data));
      const { monthly } = await assertStock(id, inHand);
      assert.deepEqual([monthly.consumed, monthly.adjustment], [Math.max(0, expected), Math.max(0, -expected)], 'an increase is never consumption');
      const before = await moves(id);
      assert.equal((await saveRows(C, [r], { accept_surplus: true })).status, 200, 'the same save sent twice');
      assert.equal(await moves(id), before);
      ({ C, row } = await loadRows());
      r = row(id);
      assert.deepEqual([C.isDone(r), r.previous, r.receive, r.in_hand, C.rowMath(r).consumed], [true, '70', String(receive), String(inHand), expected], 'shown as it was saved');
      await assertStock(id, inHand);
    }
  });

  test('Physical count: correcting Previous, also below what was delivered', async () => {
    const id = await newItem();
    await added(id, 70);
    let { C, row } = await loadRows();
    let res = await saveRows(C, [typed(C, row(id), { previous: 60, in_hand: 50 })]);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    ({ C, row } = await loadRows());
    let r = row(id);
    assert.deepEqual([r.previous, r.in_hand, C.rowMath(r).consumed], ['60', '50', 10]);
    await assertStock(id, 50);
    res = await saveRows(C, [typed(C, r, { in_hand: 45 })]);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    r = (await loadRows()).row(id);
    assert.deepEqual([r.previous, r.in_hand, C.rowMath(r).consumed], ['60', '45', 15], 'the correction stays');
    await assertStock(id, 45);
    // More arrives after the count: it stays on top until In Hand is entered again
    await added(id, 5);
    r = (await loadRows()).row(id);
    assert.deepEqual([r.new_received, r.previous], [5, '60']);
    r = typed(C, r, { in_hand: 48 });
    assert.deepEqual([r.previous, C.rowMath(r).consumed], ['65', 17]);
    assert.equal((await saveRows(C, [r])).status, 200);
    await assertStock(id, 48);
  });

  test('Previous and In Hand are required, Receive is not', async () => {
    const id = await newItem();
    const { C, row } = await loadRows();
    assert.equal(C.problemOf(row(id)).field, 'in_hand');
    assert.equal(C.problemOf(typed(C, row(id), { in_hand: 1, previous: '' })).field, 'previous');
    assert.equal(C.problemOf(typed(C, row(id), { in_hand: 0 })), null);
    assert.equal((await count(id, { previous_stock: '', previous_manual: true, in_hand_count: 1 })).status, 400);
    assert.equal((await count(id, { previous_stock: 1 })).status, 400);
    assert.equal((await count(id, { previous_stock: 1, in_hand_count: '' })).status, 400);
    assert.equal(await moves(id), 0);
  });

  test('Unsaved rows are kept per user and sheet, never touch the stock, and go on with fresh figures', async () => {
    const [a, b, c] = [await newItem(), await newItem(), await newItem()];
    for (const id of [a, b, c]) await added(id, 10);
    let { C, row } = await loadRows();
    const rows = [typed(C, row(a), { in_hand: 7 }), typed(C, row(b), { receive: 4 }), typed(C, row(c), { in_hand: 9 })];
    const put = (data, extra = {}, tok = STORE) => api('PUT', '/entries/draft', { branch: 'Branch 1', entry_date: today, shift: 'Day', data, unfinished: true, ...extra }, tok);
    const data = { rows: rows.map(C.snapshotOf), vendor: String(vendorId), category: 'Other' };
    assert.equal((await put(data)).status, 200);
    assert.equal((await put(data)).status, 200, 'again: still one draft');
    for (const id of [a, b, c]) await assertStock(id, 10);

    assert.equal((await loadRows(DATA)).s.draft, null, 'only for the user who typed it');
    assert.equal((await put(data, {}, token('Store Man', 'Branch 2'))).status, 403);
    assert.equal((await put(data, { entry_date: day(-3) })).status, 403);
    assert.equal((await put({ rows: 'x' })).status, 400);
    const night = await ok('GET', `/entries/sheet-data?branch=Branch 1&entry_date=${today}&shift=Night`, undefined, STORE);
    assert.deepEqual([night.draft, night.unfinished], [null, [{ entry_date: today, shift: 'Day' }]]);

    // Meanwhile: 5 more of b arrive, and somebody else saves c
    await added(b, 5);
    assert.equal((await saveRows(C, [typed(C, row(c), { in_hand: 8 })], {}, DATA)).status, 200);
    const again = await loadRows();
    assert.deepEqual([again.s.draft.vendor, again.s.draft.category], [String(vendorId), 'Other']);
    const back = (id) => C.restoreRow(again.row(id), again.s.draft.rows.find(x => x.item_id === id));
    assert.deepEqual([back(a).row.in_hand, back(a).row.edited, back(a).dropped], ['7', true, false]);
    assert.deepEqual([back(b).row.previous, back(b).row.receive], ['15', '4'], 'not counted yet: the newest stock');
    assert.deepEqual([back(c).row.in_hand, back(c).row.edited, back(c).dropped], ['8', false, true], 'the saved count wins');
    assert.equal((await saveRows(C, [back(a).row])).status, 200);
    await assertStock(a, 7);
    const after = await loadRows();
    const done = C.restoreRow(after.row(a), again.s.draft.rows.find(x => x.item_id === a));
    assert.deepEqual([C.isDone(done.row), done.dropped], [true, false], 'an already saved row is not entered again');
  });

  test('Category progress, next category and vendors of the sheet', async () => {
    const C = await import('../../client/src/pages/StoreManagement/countRows.js');
    const item = (id, cat, saved, vendors = []) => C.toRow({ item_id: id, category_name: cat, vendor_ids: vendors, previous_stock: 5, received_stock: 0, purchased_received: 0, in_hand_count: saved ? 5 : '', is_saved: saved, stock_applied: saved });
    const rows = [item(1, 'Veg', true, [1]), item(2, 'Veg', false, [2]), item(3, 'Meat', true, [1]), item(4, 'Dairy', false, [1])];
    const p = C.categoryProgress(rows);
    assert.deepEqual(p.map(c => [c.name, c.done, c.total, c.complete]), [['Veg', 1, 2, false], ['Meat', 1, 1, true], ['Dairy', 0, 1, false]]);
    assert.equal(C.nextPending(p, 'Veg'), 'Dairy', 'completed ones are skipped');
    assert.equal(C.nextPending(p, 'Dairy'), 'Veg');
    assert.equal(C.nextPending(C.categoryProgress(rows.filter(C.inVendor('1'))), null), 'Dairy');
    assert.equal(C.nextPending(C.categoryProgress([rows[0], rows[2]]), 'Veg'), null);
    assert.equal(C.categoryProgress([C.editRow(rows[0], 'in_hand', '4')])[0].complete, false, 'changed again: not completed');

    const id = await newItem();
    const second = (await ok('POST', '/vendors', { name: 'Second vendor' })).id;
    await pool.query('INSERT INTO store_vendor_items (vendor_id, item_id) VALUES ($1, $2)', [second, id]);
    const { s } = await loadRows();
    assert.deepEqual(s.items.find(i => i.item_id === id).vendor_ids.sort((x, y) => x - y), [vendorId, second].sort((x, y) => x - y));
    assert.ok(s.vendors.some(v => v.id === second));
  });

  test('A count in one branch leaves the other branches alone; submitting ends the draft', async () => {
    const id = await newItem();
    for (const branch of ['Branch 1', 'Branch 2']) await ok('POST', '/receipts', { branch, item_id: id, quantity: 20, date: day(-1), ...PRICE });
    const { C, row } = await loadRows();
    const body = { branch: 'Branch 2', entry_date: today, shift: 'Day' };
    const B2 = token('Store Man', 'Branch 2');
    const r2 = (await loadRows(B2, 'Branch 2')).row(id);
    await ok('PUT', '/entries/draft', { ...body, data: { rows: [C.snapshotOf(typed(C, r2, { in_hand: 3 }))] }, unfinished: true }, B2);
    assert.equal((await loadRows()).s.draft?.rows.some(x => x.item_id === id) || false, false);
    await ok('POST', '/entries/save', { ...body, action: 'SUBMIT', items: [C.payloadOf(typed(C, r2, { in_hand: 3 }))] }, B2);
    assert.equal((await loadRows(B2, 'Branch 2')).s.draft, null);
    await ok('PUT', '/entries/draft', { ...body, data: { rows: [] }, unfinished: true }, B2);
    assert.equal(Number((await pool.query("SELECT COUNT(*) FROM store_stock_entry_drafts WHERE user_name = 't-Store Man' AND store_id = (SELECT id FROM store_locations WHERE branch = 'Branch 2' ORDER BY is_active DESC, id LIMIT 1)")).rows[0].count), 0, 'no draft of a submitted sheet');
    await assertStock(id, 20);
    assert.equal(Number((await ok('GET', '/inventory?branch=Branch 2')).find(x => x.item_id === id).current_stock), 3);
    assert.equal(C.isDone(row(id)), false);
    const log = (await ok('GET', `/inventory/transactions?branch=Branch 2&item_id=${id}`)).rows[0];
    assert.deepEqual([log.performed_by_name, log.change], ['t-Store Man', -17]);
  });

  test('History of an item in every period', async () => {
    const id = await newItem();
    await added(id, 40, { date: prevMonth('10') });
    await added(id, 6);
    await counted(id, { previous_stock: 40, in_hand_count: 43 });
    const { store_id: storeId } = (await ok('GET', '/inventory?branch=Branch 1')).find(r => r.item_id === id);
    const get = async (q) => { const d = await ok('GET', `/inventory/${id}/ledger?store_id=${storeId}&${q}`, undefined, STORE); return [d.rows.length, d.summary.opening_stock, d.summary.purchased, d.summary.consumed, d.summary.remaining]; };
    assert.deepEqual(await get('period=today'), [2, 40, 6, 3, 43]);
    assert.deepEqual(await get(`period=custom&from=${prevMonth('01')}&to=${prevMonth('28')}`), [1, 0, 40, 0, 40]);
    assert.deepEqual(await get('period=total'), [3, 0, 46, 3, 43]);
    assert.equal((await get('period=week'))[4], 43);
    const total = await ok('GET', `/inventory/${id}/ledger?store_id=${storeId}&period=total`);
    assert.deepEqual([total.from, total.summary.new_receiving, total.summary.previous_receiving], [null, 6, 40]);
    assert.equal((await api('GET', `/inventory/${id}/ledger?store_id=${storeId}&period=custom&from=2026-02-02&to=2026-01-01`)).status, 400);
  });

  // ---- Purchase prices of deliveries
  const totalOf = { price_source: 'total' };
  const history = async (itemId) => (await pool.query(
    'SELECT movement_type, quantity_change::float AS q, unit_price::float AS u, total_value::float AS v, price_confirmed AS c FROM store_stock_history WHERE item_id = $1 ORDER BY id', [itemId])).rows
    .map(r => [r.movement_type, r.q, r.u, r.v, r.c]);

  test('A delivery typed in Stock Entry is only saved with its confirmed price', async () => {
    const [a, b] = [await newItem(), await newItem()];
    const line = (id, received, price) => ({ item_id: id, unit: 'KG', previous_stock: 0, received_stock: received, in_hand_count: received - 2, receive_price: price });
    const save = (items, extra) => api('POST', '/entries/save', { branch: 'Branch 1', entry_date: today, shift: 'Day', action: 'DRAFT', partial: true, items, ...extra }, STORE);
    const good = { ...totalOf, total_price: 100, unit_price: 3.3333, quantity: 30 };
    for (const bad of [undefined, {}, { ...totalOf, total_price: 0 }, { ...totalOf, total_price: -5 }, { ...totalOf, total_price: 'abc' }, { ...totalOf, total_price: '' }, { unit_price: 0, price_source: 'unit' }]) {
      const r = await save([line(a, 30, good), line(b, 10, bad)]);
      assert.deepEqual([r.status, r.data.code], [400, 'PRICE_REQUIRED'], JSON.stringify(bad));
    }
    assert.deepEqual([await history(a), await history(b)], [[], []], 'nothing of the entry was saved');

    assert.equal((await save([line(a, 30, good), line(b, 10, { unit_price: 2.5, price_source: 'unit', quantity: 10 })])).status, 200);
    assert.deepEqual((await history(a))[0], ['MANUAL_RECEIPT', 30, 3.3333, 100, true]);
    assert.deepEqual((await history(b))[0], ['MANUAL_RECEIPT', 10, 2.5, 25, true]);
    assert.equal((await pool.query('SELECT 1 FROM store_purchase_items WHERE item_id = ANY($1)', [[a, b]])).rows.length, 0, 'no second purchase');
    const row = await sheet(a);
    assert.deepEqual([row.last_price, Number(row.unit_cost), row.breakdown.purchase_total], [3.3333, 3.3333, 100]);
    assert.deepEqual((await receiptsOf(a)).map(r => [r.quantity, Number(r.unit_price), r.total_price]), [[30, 3.3333, 100]]);
    await assertStock(a, 28);

    // 20 more at another price; the first delivery keeps its own
    const more = { ...line(a, 50, { ...totalOf, total_price: 80, quantity: 20 }), in_hand_count: 48, saved_received: 30 };
    assert.equal((await save([{ ...more, receive_price: undefined }])).data.code, 'PRICE_REQUIRED');
    assert.equal((await save([more])).status, 200);
    const before = await history(a);
    assert.deepEqual(before.filter(h => h[0] === 'MANUAL_RECEIPT'), [['MANUAL_RECEIPT', 30, 3.3333, 100, true], ['MANUAL_RECEIPT', 20, 4, 80, true]]);
    assert.equal((await save([more])).status, 200, 'sent twice');
    assert.deepEqual(await history(a), before);
    assert.equal((await sheet(a)).last_price, 4);
    assert.equal((await sheet(a)).breakdown.purchase_total, 180, 'each delivery at its own price');
    assert.equal(Number((await ok('GET', '/items')).find(i => i.id === a).last_purchase_price), 4);
  });

  test('The price of a delivery can be corrected, and counts in the comparison', async () => {
    const id = await newItem();
    await added(id, 10, { date: day(-3), ...totalOf, total_price: 1000 });
    await added(id, 10, { ...totalOf, total_price: 1100 });
    const daily = async () => { const r = (await ok('GET', '/dashboard/price-changes?branch=Branch 1')).daily.find(x => x.item_id === id); return r && [r.previous_price, r.latest_price, r.difference, r.percent, r.status]; };
    assert.deepEqual(await daily(), [100, 110, 10, 10, 'HIGH']);
    const [newest] = (await receiptsOf(id)).filter(r => r.date === today);
    const edit = (body) => api('PUT', `/receipts/${newest.id}`, { branch: 'Branch 1', quantity: 10, reason: 'wrong bill', ...body });
    assert.equal((await edit({ total_price: 0 })).status, 400);
    const res = await edit({ total_price: 900 });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.deepEqual(await daily(), [100, 90, -10, -10, 'LOW']);
    await assertStock(id, 20);
    assert.equal((await sheet(id)).last_price, 90);
    assert.equal((await api('DELETE', `/receipts/${newest.id}`, { branch: 'Branch 1', reason: 'not ours' })).status, 200);
    assert.equal(await daily(), undefined);
    assert.equal((await sheet(id)).last_price, 100);
    assert.equal((await history(id))[0][3], 1000, 'the first record is untouched');

    // The same for a delivery typed in a count
    const typedId = await newItem();
    await counted(typedId, { previous_stock: 0, received_stock: 10, in_hand_count: 10, receive_price: { ...totalOf, total_price: 50 } });
    const [rec] = await receiptsOf(typedId);
    assert.equal((await api('PUT', `/receipts/${rec.id}`, { branch: 'Branch 1', quantity: 10, total_price: 70, reason: 'typo' })).status, 200);
    assert.deepEqual((await receiptsOf(typedId)).map(r => [r.quantity, Number(r.unit_price), r.total_price]), [[10, 7, 70]]);
    assert.equal((await sheet(typedId)).breakdown.purchase_total, 70);
    await assertStock(typedId, 10);
  });

  test('Price differences: daily against the last delivery, weekly inside 7 days, per branch and per unit', async () => {
    const make = async (prices) => {
      const id = await newItem();
      for (const [offset, unit, qty = 1] of prices) await buy(id, qty, { total_price: unit * qty }, day(offset));
      return id;
    };
    const jump = await make([[-20, 100], [0, 150]]);
    const up = await make([[-10, 70], [-5, 100], [-2, 130], [0, 120, 3]]);
    const down = await make([[-4, 100], [-1, 90]]);
    const equal = await make([[-3, 100], [0, 100, 7]]);
    const twice = await make([[0, 10], [0, 12]]);
    const single = await make([[0, 100]]);
    const old = await make([[-30, 100], [-9, 140]]);
    const two = await newItem();
    for (const [branch, price] of [['Branch 1', 10], ['Branch 2', 25]]) await ok('POST', '/receipts', { branch, item_id: two, quantity: 1, unit_price: price, price_source: 'unit' });
    const carton = (await ok('POST', '/items', { name: 'Carton price', primary_unit: 'KG', default_vendor_id: vendorId, convert_purchases: true, secondary_unit: 'CTN', unit_conversion_ratio: 10 })).id;
    await buy(carton, 5, { total_price: 50 }, day(-1));
    await ok('POST', '/purchases', { vendor_id: vendorId, branch: 'Branch 1', invoice_date: today, payment_status: 'Paid', items: [{ item_id: carton, purchase_unit: 'CTN', purchase_quantity: 2, total_price: 200 }] });

    const data = await ok('GET', '/dashboard/price-changes?branch=Branch 1');
    const of = (list, id) => { const r = list.find(x => x.item_id === id); return r ? [r.previous_price, r.latest_price, r.difference, r.status] : null; };
    assert.deepEqual([of(data.daily, jump), of(data.weekly, jump)], [[100, 150, 50, 'HIGH'], [100, 150, 50, 'HIGH']]);
    assert.deepEqual([of(data.daily, up), of(data.weekly, up)], [[130, 120, -10, 'LOW'], [100, 120, 20, 'HIGH']]);
    assert.deepEqual([of(data.daily, down), of(data.weekly, down)], [null, [100, 90, -10, 'LOW']]);
    assert.deepEqual(of(data.daily, equal), [100, 100, 0, 'EQUAL']);
    assert.deepEqual(of(data.daily, twice), [10, 12, 2, 'HIGH']);
    for (const id of [single, old, two]) assert.deepEqual([of(data.daily, id), of(data.weekly, id)], [null, null]);
    assert.deepEqual(of(data.daily, carton), [10, 10, 0, 'EQUAL'], 'cartons are compared per KG');
    const ranks = data.daily.map(r => ['HIGH', 'LOW', 'EQUAL'].indexOf(r.status));
    assert.deepEqual(ranks, [...ranks].sort(), 'increases first');
    const all = await ok('GET', '/dashboard/price-changes');
    assert.equal(all.daily.some(r => r.item_id === two), false, 'branches are never compared with each other');
    assert.equal((await api('GET', '/dashboard/price-changes', undefined, STORE)).status, 403);

    // A copied price of an older delivery is not a price
    await pool.query("INSERT INTO store_stock_history (store_id, item_id, movement_type, quantity_change, stock_before, stock_after, unit_price, total_value, business_date) SELECT store_id, item_id, 'STOCK_RECEIPT', 1, 1, 2, 999, 999, business_date FROM store_stock_history WHERE item_id = $1 LIMIT 1", [single]);
    assert.equal(of((await ok('GET', '/dashboard/price-changes')).daily, single), null);

    const dash = await ok('GET', '/dashboard/metrics?branch=Branch 1');
    assert.equal(dash.metrics.low_stock_count, (await ok('GET', '/dashboard/stock-items?branch=Branch 1')).low_count);
  });

  test('In Stock: previous, received, consumed, in hand, price and value', async () => {
    const id = await newItem();
    await added(id, 70, { date: day(-1), ...totalOf, total_price: 350 });
    await counted(id, { previous_stock: 0, received_stock: 70, in_hand_count: 70 }, { date: day(-1), shift: 'Night' });
    await added(id, 30, { ...totalOf, total_price: 180 });
    await countInHand(id, 90);
    await ok('POST', '/receipts', { branch: 'Branch 2', item_id: id, quantity: 1, unit_price: 99, price_source: 'unit' });
    const r = (await ok('GET', '/inventory?branch=Branch 1')).find(x => x.item_id === id);
    assert.deepEqual([r.previous_stock, r.total_purchased, r.total_added, r.total_consumed, r.current_stock, r.purchase_price, r.stock_value].map(Number), [70, 0, 100, 10, 90, 6, 540]);
    assert.equal(r.last_movement_date, today);
  });

  test('Items and vendors in pages of 20, with their filters', async () => {
    const cats = await ok('GET', '/locations/categories');
    for (let i = 0; i < 45; i += 1) {
      await ok('POST', '/items', { name: `Paged ${String(i).padStart(2, '0')}`, primary_unit: 'KG', category_id: cats[i % 2].id, default_vendor_id: vendorId, ...(i < 5 ? { branches: ['Branch 2'] } : {}) });
      if (i < 25) await ok('POST', '/vendors', { name: `Paged vendor ${String(i).padStart(2, '0')}`, ...(i < 3 ? { branches: ['Branch 2'] } : {}) });
    }
    const page = (url) => ok('GET', url);
    const seen = [];
    for (const p of [1, 2, 3]) {
      const d = await page(`/items?search=paged&page=${p}&limit=20`);
      assert.deepEqual([d.rows.length, d.total, d.page, d.pages], [p < 3 ? 20 : 5, 45, p, 3]);
      seen.push(...d.rows.map(r => r.id));
    }
    assert.equal(new Set(seen).size, 45, 'every item once');
    const list = await page('/items?search=paged');
    assert.deepEqual(list.map(r => r.id), seen, 'the same order as the whole list');
    const cat = await page(`/items?search=paged&page=1&limit=20&category_id=${cats[0].id}`);
    assert.deepEqual([cat.total, cat.pages, cat.all_count, cat.category_counts[cats[0].id], cat.category_counts[cats[1].id]], [23, 2, 45, 23, 22]);
    assert.equal((await page('/items?search=paged&page=1&branch=Branch 1')).total, 40);
    assert.equal((await ok('GET', '/items?search=paged&page=1', undefined, STORE)).total, 40, 'only the own branch');
    assert.deepEqual([(await page('/items?search=paged&page=99')).page, (await page('/items?search=nothing-like-it&page=1')).total], [3, 0]);

    const v = await page('/vendors?search=paged vendor&page=2&limit=20');
    assert.deepEqual([v.rows.length, v.total, v.page, v.pages, v.rows[0].name], [5, 25, 2, 2, 'Paged vendor 20']);
    assert.equal((await page('/vendors?search=paged vendor&page=1&branch=Branch 1')).total, 22);
    assert.ok(Array.isArray(await page('/vendors')));
  });
  test('Stock items: LOW, HIGH and NORMAL per branch, levels kept per branch', async () => {
    const day1 = (b, r) => [r.branches[b].consumed, r.branches[b].available, r.branches[b].state];
    const make = (name, extra) => ok('POST', '/items', { name, primary_unit: 'KG', default_vendor_id: vendorId, ...extra });
    const a = await make('AA levels', { branch_levels: { 'Branch 1': { min: 10, max: 50 }, 'Branch 2': { min: 5, max: 20 } } });
    for (const [branch, quantity] of [['Branch 1', 30], ['Branch 2', 25]]) {
      await ok('POST', '/purchases', { vendor_id: vendorId, branch, invoice_date: today, items: [{ item_id: a.id, quantity, unit_price: 1, unit: 'KG' }] });
    }
    const get = async (q = '') => ok('GET', `/dashboard/stock-items${q}`);
    const row = async (id, q) => (await get(q)).rows.find(r => r.item_id === id);
    let r = await row(a.id);
    assert.deepEqual([day1('Branch 1', r), day1('Branch 2', r), day1('Branch 3', r), r.state], [[0, 30, 'NORMAL'], [0, 25, 'HIGH'], [0, 0, 'NORMAL'], 'HIGH']);
    const before = await get();
    await counted(a.id, { previous_stock: 0, received_stock: 30, in_hand_count: 10 });
    r = await row(a.id);
    assert.deepEqual([day1('Branch 1', r), day1('Branch 2', r), r.state], [[20, 10, 'LOW'], [0, 25, 'HIGH'], 'LOW'], 'at the minimum is LOW; consumption of today');
    assert.equal((await get()).low_count, before.low_count + 1);

    const all = await get();
    assert.deepEqual(all.branches, ['Branch 1', 'Branch 2', 'Branch 3']);
    const ranks = all.rows.map(x => ['LOW', 'HIGH', 'NORMAL'].indexOf(x.state));
    assert.deepEqual(ranks, [...ranks].sort(), 'LOW first, then HIGH');
    const ten = await get('?limit=10');
    assert.deepEqual([ten.rows.length, ten.total, ten.low_count], [10, all.total, all.low_count]);
    assert.deepEqual((await get('?branch=Branch 2')).branches, ['Branch 2']);
    assert.equal((await api('GET', '/dashboard/stock-items', undefined, STORE)).status, 403);

    // One branch is edited, the others keep theirs; an empty level never alerts
    await ok('PUT', `/items/${a.id}`, { branch_levels: { 'Branch 1': { min: 9, max: 50 } } });
    r = await row(a.id);
    assert.deepEqual([r.branches['Branch 1'].min, r.branches['Branch 1'].state, r.branches['Branch 2'].max, r.branches['Branch 3'].min], [9, 'NORMAL', 20, null]);
    const saved = (await ok('GET', '/items?search=AA levels')).find(i => i.id === a.id);
    assert.deepEqual(saved.branch_levels['Branch 2'], { min: 5, max: 20 });
    for (const bad of [{ 'Branch 1': { min: 60, max: 50 } }, { 'Branch 1': { min: 60 } }, { 'Branch 2': { min: -1 } }]) {
      assert.equal((await api('PUT', `/items/${a.id}`, { branch_levels: bad })).status, 400, JSON.stringify(bad));
    }
    assert.equal((await api('POST', '/items', { name: 'Bad levels', primary_unit: 'KG', min_stock_level: 5, max_stock_level: 4 })).status, 400);
  });

  test('Item import: preview saves nothing, errors are exact, saving is all or nothing', async () => {
    const category = (await ok('GET', '/locations/categories'))[0].name;
    const base1 = { category, primary_unit: 'KG' };
    const size = async () => (await ok('GET', '/items')).length;
    const before = await size();
    const rows = [
      { ...base1, name: 'Import Apple', min_stock: '2', max_stock: '9', branches: 'Branch 1, Branch 3' },
      { ...base1, arabic_name: 'تفاح أخضر', item_code: 'IMP-1', status: 'disabled' },
      { ...base1, name: 'Import Carton', secondary_unit: 'Carton', conversion_ratio: '12' },
      { ...base1 },
      { ...base1, name: 'import  apple' },
      { ...base1, name: 'X1', category: 'No such', primary_unit: 'Zork', min_stock: '5', max_stock: '1', branches: 'Branch 9', status: 'maybe' },
      { ...base1, name: 'X2', item_code: 'imp-1' }
    ].map((r, i) => ({ row_no: i + 2, ...r }));
    const p = await ok('POST', '/items/import/preview', { rows });
    assert.deepEqual([p.total, p.valid, p.invalid], [7, 3, 4]);
    assert.deepEqual(p.rows.map(r => r.errors.map(e => e.field)), [[], [], [], ['name'], ['name'], ['category', 'primary_unit', 'min_stock', 'branches', 'status'], ['item_code']]);
    assert.ok(p.rows.every(r => r.errors.every(e => e.message && e.fix)));
    assert.match(p.rows[0].generated_code, /^STR-\d+$/);
    assert.notEqual(p.rows[0].generated_code, p.rows[2].generated_code);
    const refused = await api('POST', '/items/import', { rows });
    assert.equal(refused.status, 409);
    assert.match(refused.data.error, /Row 5/);
    assert.equal(await size(), before, 'nothing was saved');
    assert.equal((await api('POST', '/items/import', { rows }, STORE)).status, 403);

    const good = rows.slice(0, 3);
    const twice = await Promise.all([api('POST', '/items/import', { rows: good }), api('POST', '/items/import', { rows: good })]);
    assert.deepEqual(twice.map(t => t.status).sort(), [201, 409], 'sent twice, saved once');
    const list = (await ok('GET', '/dashboard/stock-items')).rows;
    const apple = list.find(r => r.name === 'Import Apple');
    assert.deepEqual(Object.keys(apple.branches), ['Branch 1', 'Branch 3'], 'on the dashboard at once, only in its branches');
    assert.deepEqual([apple.branches['Branch 1'].min, apple.branches['Branch 1'].max, apple.branches['Branch 1'].state], [2, 9, 'LOW']);
    assert.equal(list.some(r => r.item_code === 'IMP-1'), false, 'a disabled item is not listed');

    const many = Array.from({ length: 3000 }, (_, i) => ({ ...base1, row_no: i + 2, name: `Bulk ${i}` }));
    assert.equal((await ok('POST', '/items/import', { rows: many })).count, 3000);
    await pool.query("DELETE FROM store_inventory WHERE item_id IN (SELECT id FROM store_items WHERE name LIKE 'Bulk %')");
    await pool.query("DELETE FROM store_items WHERE name LIKE 'Bulk %'");
  });

  test('Only the items of the supplier can be bought, unless an Admin allows more', async () => {
    const other = (await ok('POST', '/vendors', { name: 'Second supplier' })).id;
    const mine = await newItem();
    const body = { vendor_id: other, branch: 'Branch 1', invoice_date: today, items: [{ item_id: mine, quantity: 1, unit_price: 1, unit: 'KG' }] };
    for (const url of ['/purchases', '/purchases/draft']) {
      const r = await api('POST', url, body, STORE);
      assert.equal(r.status, 403);
      assert.match(r.data.error, /not allowed for the selected vendor/);
    }
    await assertStock(mine, 0);
    assert.equal((await api('POST', '/purchases', { ...body, vendor_id: vendorId }, STORE)).status, 201);
    assert.equal((await api('POST', '/purchases', body)).status, 201, 'an Admin allows it by buying it');
    assert.equal((await api('POST', '/purchases', body, STORE)).status, 201);
  });

  test('Scan: not set up, one page once, the monthly limit, a failed page is not counted', async () => {
    const http = require('node:http');
    let calls = 0;
    let fail = false;
    const google = http.createServer((req, res) => {
      calls += 1;
      req.resume().on('end', () => {
        const key = req.headers['x-goog-api-key'];
        res.writeHead(fail ? 500 : 200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ responses: [{ fullTextAnnotation: { pages: [{ blocks: [{ paragraphs: [{ words: [{
          confidence: 0.9, symbols: [{ text: key === 'k' ? 'A' : '?' }], boundingBox: { vertices: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }, { x: 0, y: 9 }] } }] }] }] }] } }] }));
      });
    });
    await new Promise(r => { google.listen(0, r); });
    const scan = async (n, tok = STORE) => {
      const form = new FormData();
      form.append('file', new Blob([Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(30, n)])]), 'a.png');
      const r = await fetch(`${base}/api/store/ocr/page`, { method: 'POST', headers: { Authorization: `Bearer ${tok}` }, body: form });
      return { status: r.status, data: await r.json() };
    };
    const saved = process.env.GOOGLE_VISION_API_KEY;
    try {
      delete process.env.GOOGLE_VISION_API_KEY;
      assert.equal((await scan(1)).status, 503);
      Object.assign(process.env, { GOOGLE_VISION_API_KEY: 'k', STORE_OCR_URL: `http://127.0.0.1:${google.address().port}`, STORE_OCR_MONTHLY_PAGES: '2' });
      assert.equal((await scan(1)).data.words[0].text, 'A');
      assert.equal((await scan(1)).status, 200);
      assert.equal(calls, 1, 'the same picture is paid once');
      fail = true;
      assert.equal((await scan(2)).status, 502);
      fail = false;
      assert.equal((await ok('GET', '/ocr')).used, 1);
      assert.equal((await scan(2)).status, 200);
      assert.equal((await scan(3)).status, 429);
      assert.equal((await scan(4, token('Management'))).status, 403);
      const { words } = (await scan(1)).data;
      assert.equal((await api('POST', '/ocr/read', { kind: 'items', pages: [{ words }] }, STORE)).status, 403);
      assert.equal((await ok('POST', '/ocr/read', { kind: 'items', pages: [{ words }] })).rows[0].name, 'A');
    } finally {
      google.close();
      for (const k of ['STORE_OCR_URL', 'STORE_OCR_MONTHLY_PAGES', 'GOOGLE_VISION_API_KEY']) delete process.env[k];
      if (saved) process.env.GOOGLE_VISION_API_KEY = saved;
    }
  });
}
