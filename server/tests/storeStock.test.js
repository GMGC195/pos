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
  const count = (itemId, vals, { date = today, shift = 'Day', tok, ...extra } = {}) => api('POST', '/entries/save', {
    branch: 'Branch 1', entry_date: date, shift, action: 'DRAFT', partial: true, ...extra,
    items: [{ item_id: itemId, unit: 'KG', ...vals }]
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
    app.use(express.json());
    app.use('/api/store', require('../routes/store'));
    await new Promise(r => { server = app.listen(0, r); });
    base = `http://127.0.0.1:${server.address().port}`;
    vendorId = (await ok('POST', '/vendors', { name: 'Vendor' })).id;
  });
  test.after(async () => {
    server?.close();
    await pool.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
    await pool.end();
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
}
