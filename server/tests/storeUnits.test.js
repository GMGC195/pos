// Master lists and item-wise unit conversions. The list tests need nothing; the route tests
// run only with TEST_DATABASE_URL (never DATABASE_URL), in a schema of their own.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { CATEGORIES, UNITS, planMasterLists, addMasterLists, sameMeaningUnit } = require('../routes/store/masterLists');
const math = require('../routes/store/stockMath');

const unitRows = UNITS.map(([short_code, name, , sub_unit, sub_unit_factor]) => ({ short_code, name, sub_unit, sub_unit_factor }));

test('Lists: 25 categories, 30 units, everything new on an empty store', () => {
  const p = planMasterLists([], []);
  assert.deepEqual([CATEGORIES.length, UNITS.length, p.categories.add.length, p.units.add.length], [25, 30, 25, 30]);
});

test('Lists: same record skipped, same meaning flagged, never both', () => {
  const p = planMasterLists([{ name: 'beverages' }, { name: 'Dairy' }], [{ name: 'Kilogram', short_code: 'kg' }, { name: 'Liter', short_code: 'L' }]);
  assert.deepEqual([p.categories.skip.length, p.categories.flag.length, p.categories.add.length], [1, 1, 23]);
  assert.deepEqual([p.units.skip.length, p.units.flag.length, p.units.add.length], [1, 1, 28]);
  const again = planMasterLists(CATEGORIES.map(([name]) => ({ name })), unitRows);
  assert.deepEqual([again.categories.skip.length, again.units.skip.length], [25, 30]);
  assert.ok(sameMeaningUnit('L', 'LTR') && !sameMeaningUnit('KG', 'GM'));
});

test('Fixed conversions, chains and no guessing; client and server agree', async () => {
  const client = await import(pathToFileURL(path.join(__dirname, '../../client/src/pages/StoreManagement/stockMath.js')).href);
  const cases = [['KG', 'GM', 1000], ['GM', 'MG', 1000], ['LTR', 'ML', 1000], ['TON', 'KG', 1000], ['MTR', 'CM', 100],
    ['MTR', 'MM', 1000], ['FT', 'IN', 12], ['DOZEN', 'PCS', 12], ['TON', 'GM', 1000000], ['GM', 'KG', 0.001],
    ['CTN', 'BOX', null], ['BOX', 'PCS', null], ['PACK', 'PCS', null], ['BAG', 'KG', null], ['ROLL', 'MTR', null],
    ['TRAY', 'PCS', null], ['BTL', 'ML', null], ['KG', 'LTR', null]];
  for (const [a, b, want] of cases) {
    assert.equal(math.fixedFactor(unitRows, a, b), want, `${a} → ${b}`);
    assert.equal(client.fixedFactor(unitRows, a, b), want);
  }
  for (const line of [{ purchaseQuantity: 5, factor: 12, total: 300 }, { purchaseQuantity: '2.5', factor: 0.33, unit: 7, source: 'unit' }]) {
    assert.deepEqual(client.convertLine(line), math.convertLine(line));
  }
  assert.deepEqual(math.convertLine({ purchaseQuantity: 5, factor: 12, total: 300 }),
    { purchaseQuantity: 5, purchaseUnitPrice: 60, quantity: 60, unitPrice: 5, totalPrice: 300 });
});

const URL_ = process.env.TEST_DATABASE_URL;
if (URL_) {
  const { Pool } = require('pg');
  const SCHEMA = `store_units_${process.pid}`;
  const pool = new Pool({ connectionString: URL_, options: `-c search_path=${SCHEMA} -c timezone=Asia/Riyadh` });
  pool.queryWithRetry = pool.query.bind(pool);
  const dbPath = path.join(__dirname, '../db.js');
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: pool };
  process.env.JWT_SECRET = 'test-secret';
  const ADMIN = require('jsonwebtoken').sign({ id: null, username: 't', role: 'Admin' }, 'test-secret');
  const { today } = require('../middleware/storeAuth').getSaudiTodayAndYesterday();
  let server; let base; let vendor; let no = 0;

  const api = async (method, url, body) => {
    const res = await fetch(`${base}/api/store${url}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ADMIN}` }, body: body && JSON.stringify(body)
    });
    return { status: res.status, data: await res.json() };
  };
  const ok = async (...a) => {
    const r = await api(...a);
    assert.ok(r.status < 300, `${a[0]} ${a[1]} → ${r.status} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const item = (body) => { no += 1; return ok('POST', '/items', { name: `Unit item ${no}`, default_vendor_id: vendor, ...body }); };
  const OIL = { primary_unit: 'LTR', convert_purchases: true, secondary_unit: 'CTN', pack_unit: 'BTL', pack_quantity: 12, pack_size: 1, consumption_unit: 'ML' };
  const buyBody = (line) => ({ vendor_id: vendor, branch: 'Branch 1', invoice_date: today, items: [line] });
  const stock = async (id) => Number((await pool.query(
    "SELECT SUM(i.current_stock) s FROM store_inventory i JOIN store_locations l ON l.id = i.store_id WHERE item_id = $1 AND l.branch = 'Branch 1'", [id])).rows[0].s);

  test.before(async () => {
    await pool.query(`CREATE SCHEMA ${SCHEMA}`);
    await pool.query(`CREATE TABLE users (id SERIAL PRIMARY KEY, username TEXT); CREATE TABLE items (id SERIAL PRIMARY KEY, name TEXT);
      CREATE TABLE activity_logs (id SERIAL PRIMARY KEY, module TEXT, action TEXT, entity_id TEXT, entity_name TEXT, description TEXT, reason TEXT,
        old_data JSONB, new_data JSONB, performed_by TEXT, branch TEXT, month TEXT, created_at TIMESTAMPTZ);`);
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use('/api/store', require('../routes/store'));
    await new Promise(r => { server = app.listen(0, r); });
    base = `http://127.0.0.1:${server.address().port}`;
    await require('../routes/store/schema').ensureStoreManagementSchema();
    vendor = (await ok('POST', '/vendors', { name: 'Unit vendor' })).id;
  });
  test.after(async () => {
    await new Promise(r => server.close(r));
    await pool.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
    await pool.end();
  });

  test('A new store starts with the standard lists; adding again adds nothing', async () => {
    assert.equal((await ok('GET', '/locations/categories')).length, 25);
    const units = await ok('GET', '/locations/units');
    assert.equal(units.length, 30);
    assert.deepEqual(units.slice(0, 5).map(u => u.short_code), ['KG', 'PCS', 'LTR', 'GM', 'ML']);
    const c = await pool.connect();
    await c.query('BEGIN');
    const p = await addMasterLists(c);
    await c.query('COMMIT');
    c.release();
    assert.deepEqual([p.categories.add.length, p.units.add.length, p.conversions.length], [0, 0, 0]);
  });

  test('The start adds the lists once: a deleted category stays deleted; the migration brings it back', async () => {
    const restart = async () => {
      const p = require.resolve('../routes/store/schema');
      const loaded = require.cache[p];
      delete require.cache[p];
      await require('../routes/store/schema').ensureStoreManagementSchema();
      require.cache[p] = loaded;
    };
    const has = async () => (await pool.query("SELECT 1 FROM store_categories WHERE name = 'Stationery'")).rows.length;
    await pool.query("DELETE FROM store_categories WHERE name = 'Stationery'");
    await restart();
    assert.equal(await has(), 0);
    const plan = await require('../routes/store/schema').migrateStore();
    assert.deepEqual([plan.categories.add.length, plan.categories.skip.length, plan.units.add.length, await has()], [1, 24, 0, 1]);
  });

  test('Cooking oil: 5 cartons add 60 liters; cost, history and details agree', async () => {
    const it = await item(OIL);
    assert.deepEqual([Number(it.unit_conversion_ratio), Number(it.consumption_factor)], [12, 1000]);
    const r = await ok('POST', '/purchases', buyBody({ item_id: it.id, purchase_quantity: 5, purchase_unit: 'CTN', purchase_factor: 12, total_price: 300 }));
    assert.equal(await stock(it.id), 60);
    assert.equal(Number(r.purchase.total_amount), 300);
    const line = (await ok('GET', `/purchases/${r.purchase.id}`)).items[0];
    assert.deepEqual([Number(line.quantity), line.unit, Number(line.unit_price), Number(line.purchase_quantity), line.purchase_unit, Number(line.purchase_factor)],
      [60, 'LTR', 5, 5, 'CTN', 12]);
    // price typed per carton; loose bottles; and plain liters
    const r2 = await ok('POST', '/purchases', buyBody({ item_id: it.id, purchase_quantity: 2, purchase_unit: 'CTN', purchase_factor: 12, unit_price: 72, price_source: 'unit' }));
    assert.equal(Number(r2.purchase.total_amount), 144);
    await ok('POST', '/purchases', buyBody({ item_id: it.id, purchase_quantity: 3, purchase_unit: 'BTL', purchase_factor: 1, total_price: 15 }));
    await ok('POST', '/purchases', buyBody({ item_id: it.id, quantity: 1, unit: 'LTR', total_price: 5 }));
    assert.equal(await stock(it.id), 88);
    const hist = (await pool.query('SELECT SUM(quantity_change) s FROM store_stock_history WHERE item_id = $1', [it.id])).rows[0].s;
    assert.equal(Number(hist), 88);
    // 0.5 LTR consumed; the sheet carries the consumption unit
    await ok('POST', '/entries/save', { branch: 'Branch 1', entry_date: today, shift: 'Day', action: 'DRAFT', partial: true, items: [{ item_id: it.id, unit: 'LTR', previous_stock: 0, received_stock: 88, in_hand_count: 87.5 }] });
    assert.equal(await stock(it.id), 87.5);
    const s = (await ok('GET', `/entries/sheet-data?branch=Branch 1&entry_date=${today}&shift=Day`)).items.find(i => i.item_id === it.id);
    assert.deepEqual([s.calculated_consumption, s.calculated_consumption * s.consumption_factor, s.consumption_unit], [0.5, 500, 'ML']);
  });

  test('A draft keeps the cartons and converts once when completed', async () => {
    const it = await item(OIL);
    const d = (await ok('POST', '/purchases/draft', { vendor_id: vendor, branch: 'Branch 1', items: [{ item_id: it.id, quantity: 2, purchase_quantity: 2, purchase_unit: 'CTN', purchase_factor: 12, total_price: 120 }] })).draft;
    assert.equal(await stock(it.id), 0);
    const saved = (await ok('GET', `/purchases/drafts/active?id=${d.id}`)).items[0];
    assert.deepEqual([Number(saved.purchase_quantity), Number(saved.quantity), saved.convert_purchases], [2, 24, true]);
    await ok('POST', `/purchases/${d.id}/complete`, {});
    assert.equal(await stock(it.id), 24);
  });

  test('A draft is not completed with a conversion that changed meanwhile', async () => {
    const it = await item(OIL);
    const d = (await ok('POST', '/purchases/draft', { vendor_id: vendor, branch: 'Branch 1', items: [{ item_id: it.id, purchase_quantity: 2, purchase_unit: 'CTN', purchase_factor: 12, total_price: 120 }] })).draft;
    await ok('PUT', `/items/${it.id}`, { ...OIL, pack_quantity: 6 });
    assert.equal((await api('POST', `/purchases/${d.id}/complete`, {})).status, 400);
    assert.equal(await stock(it.id), 0);
    assert.equal((await pool.query('SELECT status FROM store_purchases WHERE id = $1', [d.id])).rows[0].status, 'Draft');
  });

  test('Two items with the same units keep their own conversion; fixed ones cannot be overridden', async () => {
    const flour = await item({ primary_unit: 'KG', convert_purchases: true, secondary_unit: 'BAG', unit_conversion_ratio: 50 });
    const salt = await item({ primary_unit: 'KG', convert_purchases: true, secondary_unit: 'BAG', unit_conversion_ratio: 25 });
    const steel = await item({ primary_unit: 'KG', convert_purchases: true, secondary_unit: 'TON', unit_conversion_ratio: 7 });
    for (const [it, unit, factor] of [[flour, 'BAG', 50], [salt, 'BAG', 25], [steel, 'TON', 1000]]) {
      await ok('POST', '/purchases', buyBody({ item_id: it.id, purchase_quantity: 2, purchase_unit: unit, purchase_factor: factor, total_price: 10 }));
      assert.equal(await stock(it.id), 2 * factor);
    }
  });

  test('An old second unit stays unused, and is not lost by editing the name', async () => {
    const it = await item({ primary_unit: 'KG', secondary_unit: 'Box', unit_conversion_ratio: 10 });
    assert.equal(it.convert_purchases, false);
    await ok('POST', '/purchases', buyBody({ item_id: it.id, quantity: 4, unit: 'KG', total_price: 40 }));
    assert.equal(await stock(it.id), 4);
    const e = await ok('PUT', `/items/${it.id}`, { name: 'Renamed', convert_purchases: false, consumption_unit: '', secondary_unit: 'Box', unit_conversion_ratio: 10 });
    assert.deepEqual([e.secondary_unit, Number(e.unit_conversion_ratio), e.convert_purchases], ['Box', 10, false]);
    // older client that sends no unit fields
    const o = await ok('PUT', `/items/${it.id}`, { name: 'Again' });
    assert.equal(o.secondary_unit, 'Box');
  });

  test('Bad units are refused; the stock unit is protected once there is stock', async () => {
    const bad = async (body) => assert.equal((await api('POST', '/items', { name: 'Bad', default_vendor_id: vendor, primary_unit: 'KG', ...body })).status, 400, JSON.stringify(body));
    await bad({ convert_purchases: true });
    await bad({ convert_purchases: true, secondary_unit: 'NOPE', unit_conversion_ratio: 2 });
    await bad({ convert_purchases: true, secondary_unit: 'KG', unit_conversion_ratio: 2 });
    await bad({ convert_purchases: true, secondary_unit: 'BAG', unit_conversion_ratio: 0 });
    await bad({ convert_purchases: true, secondary_unit: 'CTN', pack_unit: 'BAG', pack_quantity: 4 });
    await bad({ consumption_unit: 'PCS' });
    const it = await item(OIL);
    assert.equal((await api('POST', '/purchases', buyBody({ item_id: it.id, purchase_quantity: 1, purchase_unit: 'BAG', total_price: 1 }))).status, 400);
    assert.equal((await api('POST', '/purchases', buyBody({ item_id: it.id, purchase_quantity: 1, purchase_unit: 'CTN', purchase_factor: 6, total_price: 1 }))).status, 400);
    await ok('POST', '/purchases', buyBody({ item_id: it.id, purchase_quantity: 1, purchase_unit: 'CTN', purchase_factor: 12, total_price: 1 }));
    assert.equal((await api('PUT', `/items/${it.id}`, { primary_unit: 'KG' })).status, 400);
    const off = await ok('PUT', `/items/${it.id}`, { primary_unit: 'LTR', convert_purchases: false, consumption_unit: '' });
    assert.deepEqual([off.secondary_unit, off.pack_unit, off.consumption_unit], [null, null, null]);
    assert.equal(await stock(it.id), 12);
  });

  test('Optional fields: vendor, cost price, minimum stock and purchase unit can all be empty', async () => {
    const add = (body) => { no += 1; return ok('POST', '/items', { name: `Optional ${no}`, primary_unit: 'KG', ...body }); };
    const list = async (id) => (await ok('GET', '/items')).find(i => i.id === id);
    const inv = async (id) => (await ok('GET', '/inventory?branch=Branch 1')).find(i => i.item_id === id);
    const num = (v) => (v === null ? null : Number(v));

    for (const empty of [{}, { default_vendor_id: '', min_stock_level: '', last_purchase_price: '' }, { default_vendor_id: null, min_stock_level: null, last_purchase_price: null }]) {
      const it = await add(empty);
      const saved = await list(it.id);
      assert.deepEqual([saved.default_vendor_id, saved.vendor_ids, saved.min_stock_level, saved.last_purchase_price, saved.purchase_unit_none, saved.convert_purchases],
        [null, [], null, null, false, false]);
      // no stock and no minimum: not "low" on any screen
      const row = await inv(it.id);
      assert.deepEqual([row.min_stock_level, row.is_low_stock, Number(row.replenishment_needed)], [null, false, 0]);
      const month = (await ok('GET', '/inventory/monthly?branch=Branch 1')).rows.find(r => r.item_id === it.id);
      assert.deepEqual([month.min_stock_level, month.is_low_stock], [null, false]);
      assert.ok(!(await ok('GET', '/inventory?branch=Branch 1&low_stock_only=true')).some(r => r.item_id === it.id));
    }

    // an unassigned item can be bought; the purchase does not choose its vendor
    const plain = await add({ purchase_unit_none: true, convert_purchases: false });
    assert.equal((await list(plain.id)).purchase_unit_none, true);
    await pool.query('DELETE FROM store_inventory WHERE item_id = $1', [plain.id]);
    await ok('POST', '/purchases', buyBody({ item_id: plain.id, quantity: 4, unit: 'KG', total_price: 20 }));
    assert.equal(await stock(plain.id), 4);
    const bought = await list(plain.id);
    assert.deepEqual([bought.default_vendor_id, num(bought.last_purchase_price)], [null, 5]);
    assert.equal((await inv(plain.id)).min_stock_level, null, 'a new stock row has no assumed minimum');

    // everything filled in, then edits: untouched fields stay, empty ones are cleared
    const full = await add({ default_vendor_id: vendor, last_purchase_price: '12.5', min_stock_level: '3', convert_purchases: true, secondary_unit: 'BAG', unit_conversion_ratio: 50 });
    assert.deepEqual([full.default_vendor_id, num(full.last_purchase_price), num(full.min_stock_level)], [vendor, 12.5, 3]);
    assert.equal((await inv(full.id)).is_low_stock, true, 'a real minimum still alerts');
    await ok('PUT', `/items/${full.id}`, { name: 'Full renamed' });
    let f = await list(full.id);
    assert.deepEqual([f.default_vendor_id, f.vendor_ids, num(f.last_purchase_price), num(f.min_stock_level), f.secondary_unit, f.convert_purchases], [vendor, [vendor], 12.5, 3, 'BAG', true]);
    await ok('PUT', `/items/${full.id}`, { default_vendor_id: '', vendor_ids: [], last_purchase_price: '', min_stock_level: '' });
    f = await list(full.id);
    assert.deepEqual([f.default_vendor_id, f.vendor_ids, f.last_purchase_price, f.min_stock_level], [null, [], null, null]);
    assert.equal((await inv(full.id)).is_low_stock, false);
    await ok('PUT', `/items/${full.id}`, { default_vendor_id: vendor, vendor_ids: [vendor], min_stock_level: 0 });
    f = await list(full.id);
    assert.deepEqual([f.default_vendor_id, f.vendor_ids, num(f.min_stock_level)], [vendor, [vendor], 0]);

    for (const bad of [{ last_purchase_price: -1 }, { min_stock_level: 'abc' }, { default_vendor_id: 999999 }, { default_vendor_id: 'x' }]) {
      assert.equal((await api('POST', '/items', { name: 'Bad', primary_unit: 'KG', ...bad })).status, 400, JSON.stringify(bad));
    }
  });

  test('Editing an item keeps the last price of its suppliers', async () => {
    const it = await item({ primary_unit: 'KG' });
    await ok('POST', '/purchases', buyBody({ item_id: it.id, quantity: 2, unit: 'KG', total_price: 14 }));
    await ok('PUT', `/items/${it.id}`, { default_vendor_id: vendor, vendor_ids: [vendor], last_purchase_price: '' });
    assert.equal(Number((await pool.query('SELECT last_quoted_price p FROM store_vendor_items WHERE item_id = $1', [it.id])).rows[0].p), 7);
  });
}
