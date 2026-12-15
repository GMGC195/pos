// Developer Settings (four reset / delete controls) through the real routes and a real
// PostgreSQL. Like storeStock.test.js: a schema of its own, only with TEST_DATABASE_URL.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) {
  test('store developer controls (set TEST_DATABASE_URL to run)', { skip: true }, () => {});
} else {
  const { Pool } = require('pg');
  const SCHEMA = `store_dev_test_${process.pid}`;
  const pool = new Pool({ connectionString: URL_, options: `-c search_path=${SCHEMA} -c timezone=Asia/Riyadh` });
  const dbPath = path.join(__dirname, '../db.js');
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: pool };
  process.env.JWT_SECRET = 'test-secret';
  const express = require('express');
  const jwt = require('jsonwebtoken');
  const { today } = require('../middleware/storeAuth').getSaudiTodayAndYesterday();
  const tokens = {};
  let server;
  let base;
  let ids;

  const PHRASES = {
    'reset-all': 'RESET ALL STORE RECORDS',
    'delete-items': 'DELETE ALL ITEMS',
    'delete-suppliers': 'DELETE ALL SUPPLIERS',
    'clear-data': 'CLEAR ALL STORE DATA'
  };
  const TABLES = ['purchase_items', 'vendor_transactions', 'purchases', 'stock_entry_items', 'stock_entries', 'stock_history',
    'inventory', 'item_requests', 'item_menu_items', 'external_item_mappings', 'vendor_items', 'items', 'vendors',
    'categories', 'units', 'locations', 'settings'];
  const ALL = TABLES.map(t => `store_${t}`);

  const api = async (method, url, body, role = 'Admin', headers = {}) => {
    const res = await fetch(`${base}/api/store${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(tokens[role] ? { Authorization: `Bearer ${tokens[role]}` } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, data: await res.json() };
  };
  const ok = async (...a) => {
    const r = await api(...a);
    assert.ok(r.status < 300, `${a[0]} ${a[1]} → ${r.status} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const run = (op, confirm = PHRASES[op], role, headers) => api('POST', `/developer/${op}`, { confirm }, role, headers);
  const counts = async () => (await pool.query(
    `SELECT ${TABLES.map(t => `(SELECT COUNT(*)::int FROM store_${t}) AS ${t}`).join(', ')}`)).rows[0];
  const dump = async (tables) => {
    const out = {};
    for (const t of tables) out[t] = (await pool.query(`SELECT * FROM ${t} ORDER BY id`)).rows;
    return JSON.stringify(out);
  };
  const outside = () => dump(['users', 'items', 'orders', 'payroll_records']);
  const audits = async () => (await pool.query("SELECT * FROM activity_logs WHERE action LIKE 'DEV_%' ORDER BY id")).rows;

  const seed = async () => {
    const cat = (await ok('POST', '/locations/categories', { name: 'Seeded' })).id;
    await api('POST', '/locations/units', { name: 'Kilo', short_code: 'KG' });
    const vendor = (await ok('POST', '/vendors', { name: 'Fresh Foods' })).id;
    const mk = async (name) => (await ok('POST', '/items', {
      name, primary_unit: 'KG', category_id: cat, default_vendor_id: vendor, menu_item_ids: [1]
    })).id;
    const flour = await mk('Flour');
    const cheese = await mk('Cheese');
    await ok('POST', '/purchases', {
      vendor_id: vendor, branch: 'Branch 1', invoice_date: today, payment_status: 'Unpaid',
      items: [{ item_id: flour, quantity: 100, unit: 'KG', total_price: 5000 }, { item_id: cheese, quantity: 10, unit: 'KG', total_price: 100 }]
    });
    await ok('POST', `/vendors/${vendor}/payment`, { amount: 1000 });
    const draft = await ok('POST', '/purchases/draft', {
      vendor_id: vendor, branch: 'Branch 1', invoice_date: today, items: [{ item_id: flour, quantity: 5, unit: 'KG', total_price: 50 }]
    });
    await ok('POST', '/entries/save', {
      branch: 'Branch 1', entry_date: today, shift: 'Day', action: 'DRAFT', partial: true,
      items: [{ item_id: flour, unit: 'KG', previous_stock: 0, received_stock: 100, in_hand_count: 70 }]
    });
    await pool.query(`
      INSERT INTO store_item_requests (request_number, store_id, branch, item_name, unit, vendor_id, approved_item_id)
      SELECT $1, id, branch, 'Sugar', 'KG', $2, $3 FROM store_locations WHERE branch = 'Branch 1' ORDER BY id LIMIT 1
    `, [`REQ-${flour}`, vendor, flour]);
    await pool.query('INSERT INTO store_external_item_mappings (store_item_id) VALUES ($1)', [flour]);
    const purchase = (await pool.query("SELECT MAX(id) AS id FROM store_purchases WHERE status = 'Received'")).rows[0].id;
    ids = { vendor, flour, cheese, purchase, draft: draft.draft.id };
    const c = await counts();
    TABLES.filter(t => t !== 'settings').forEach(t => assert.ok(c[t] > 0, `seeded ${t}`));
    return c;
  };
  const screensLoad = async () => {
    for (const u of ['/dashboard/metrics', '/entries/history', '/inventory/alerts', '/reports/consumption', '/purchases', '/purchases/drafts', '/purchases/drafts/active', '/vendors', '/items', '/inventory',
      '/inventory/monthly?branch=Branch 1', '/inventory/version', '/reports/purchases', '/reports/price-comparison', '/requests',
      `/entries/sheet-data?branch=Branch 1&entry_date=${today}&shift=Day`]) await ok('GET', u);
  };
  // Runs one operation and checks what must hold for all of them
  const guarded = async (op, role = 'Admin') => {
    const before = await outside();
    const known = (await audits()).length;
    const r = await run(op, undefined, role);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(await outside(), before, 'users and other modules unchanged');
    const log = await audits();
    assert.equal(log.length, known + 1, 'one audit record');
    const last = log.at(-1);
    assert.ok(last.created_at);
    assert.equal(last.performed_by, `u-${role}`);
    await screensLoad();
    return last;
  };

  test.before(async () => {
    await pool.query(`CREATE SCHEMA ${SCHEMA}`);
    await pool.query(`
      CREATE TABLE users (id SERIAL PRIMARY KEY, username TEXT, role TEXT, password_hash TEXT);
      CREATE TABLE items (id SERIAL PRIMARY KEY, name TEXT);
      CREATE TABLE orders (id SERIAL PRIMARY KEY, total NUMERIC);
      CREATE TABLE payroll_records (id SERIAL PRIMARY KEY, amount NUMERIC);
      CREATE TABLE activity_logs (
        id SERIAL PRIMARY KEY, module TEXT, action TEXT, entity_id TEXT, entity_name TEXT, description TEXT, reason TEXT,
        old_data JSONB, new_data JSONB, performed_by TEXT, branch TEXT, month TEXT, created_at TIMESTAMPTZ);
      INSERT INTO items (name) VALUES ('Pizza');
      INSERT INTO orders (total) VALUES (10);
      INSERT INTO payroll_records (amount) VALUES (20);
    `);
    for (const role of ['Admin', 'Developer', 'Management', 'Management Store', 'Store Man', 'Data Entry', 'Cashier', 'Demoted']) {
      const u = (await pool.query('INSERT INTO users (username, role, password_hash) VALUES ($1, $2, $3) RETURNING id',
        [`u-${role}`, role === 'Demoted' ? 'Store Man' : role, 'x'])).rows[0];
      // "Demoted" still holds a token from when it was an Admin
      tokens[role] = jwt.sign({ id: u.id, username: `u-${role}`, role: role === 'Demoted' ? 'Admin' : role, branch: 'Branch 1' }, 'test-secret');
    }
    const app = express();
    app.use(express.json());
    app.use('/api/store', require('../routes/store'));
    await new Promise(r => { server = app.listen(0, r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  test.after(async () => {
    server?.close();
    await pool.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
    await pool.end();
  });

  test('Only Admin / Developer, with the right phrase; otherwise nothing changes', async () => {
    await seed();
    const before = await dump([...ALL, 'activity_logs']);
    for (const op of Object.keys(PHRASES)) {
      for (const role of ['Management', 'Management Store', 'Store Man', 'Data Entry', 'Cashier', 'Demoted']) {
        assert.equal((await run(op, undefined, role)).status, 403, `${role} ${op}`);
      }
      assert.equal((await run(op, undefined, 'nobody')).status, 401);
      assert.equal((await run(op, undefined, 'Admin', { 'X-Store-View-As': 'management' })).status, 403, 'switched view');
      for (const wrong of ['', 'yes', PHRASES[op].toLowerCase(), ...Object.values(PHRASES).filter(p => p !== PHRASES[op])]) {
        assert.equal((await run(op, wrong)).status, 400, `${op} "${wrong}"`);
      }
    }
    assert.equal((await api('GET', '/developer', null, 'Store Man')).status, 403);
    assert.equal((await api('GET', '/developer', null, 'Demoted')).status, 403);
    assert.equal((await run('constructor', 'x')).status, 404);
    assert.equal(await dump([...ALL, 'activity_logs']), before);
  });

  test('A failure at the last step leaves everything as it was', async () => {
    const before = await dump(ALL);
    await pool.query('ALTER TABLE activity_logs RENAME TO activity_logs_away');
    try {
      for (const op of Object.keys(PHRASES)) assert.equal((await run(op)).status, 500, op);
    } finally {
      await pool.query('ALTER TABLE activity_logs_away RENAME TO activity_logs');
    }
    assert.equal(await dump(ALL), before);
  });

  test('Delete All Suppliers keeps purchases, stock, items and drafts', async () => {
    const c = await counts();
    const keep = ['store_inventory', 'store_stock_history', 'store_stock_entries', 'store_stock_entry_items', 'store_purchase_items',
      'store_item_menu_items', 'store_categories', 'store_units'];
    const before = await dump(keep);
    const audit = await guarded('delete-suppliers', 'Developer');
    assert.equal(audit.action, 'DEV_DELETE_ALL_SUPPLIERS');
    assert.equal(await dump(keep), before);
    assert.deepEqual(await counts(), { ...c, vendors: 0, vendor_items: 0 });
    assert.equal((await ok('GET', '/purchases')).find(p => p.id === ids.purchase).vendor_name, 'Fresh Foods');
    assert.equal((await ok('GET', `/purchases/${ids.purchase}`)).items.length, 2);
    assert.equal((await ok('GET', '/dashboard/metrics')).recent_purchases[0].vendor_name, 'Fresh Foods');
    assert.equal((await ok('GET', '/reports/purchases'))[0].vendor_name, 'Fresh Foods');
    assert.equal((await ok('GET', '/items'))[0].default_vendor_id, null);
    // The draft can still be finished with a new supplier
    const v = (await ok('POST', '/vendors', { name: 'New Supplier' })).id;
    assert.equal((await ok('GET', `/purchases/drafts/active?id=${ids.draft}`)).items.length, 1);
    await ok('POST', `/purchases/${ids.draft}/complete`, { vendor_id: v });
    const inv = (await ok('GET', '/inventory?branch=Branch 1')).find(r => r.item_id === ids.flour);
    assert.equal(Number(inv.current_stock), 75);
  });

  test('Delete All Items keeps purchases with item names, suppliers, categories, units', async () => {
    assert.equal((await run('reset-all')).status, 200);
    const c = await seed();
    const keep = ['store_vendors', 'store_vendor_transactions', 'store_categories', 'store_units', 'store_locations'];
    const before = await dump(keep);
    const audit = await guarded('delete-items');
    assert.equal(audit.action, 'DEV_DELETE_ALL_ITEMS');
    assert.equal(await dump(keep), before);
    assert.deepEqual(await counts(), {
      ...c, items: 0, item_menu_items: 0, external_item_mappings: 0, vendor_items: 0, inventory: 0,
      stock_entries: 0, stock_entry_items: 0, stock_history: 0, purchase_items: 2
    });
    const d = await ok('GET', `/purchases/${ids.purchase}`);
    assert.deepEqual(d.items.map(i => [i.item_name, Number(i.quantity), Number(i.total_price)]), [['Flour', 100, 5000], ['Cheese', 10, 100]]);
    assert.ok(d.items.every(i => i.item_code));
    // A new item starts from zero
    const id = (await ok('POST', '/items', { name: 'Salt', primary_unit: 'KG', default_vendor_id: ids.vendor })).id;
    const inv = (await ok('GET', '/inventory?branch=Branch 1')).filter(r => r.item_id === id);
    assert.equal(inv.length, 1);
    assert.equal(Number(inv[0].current_stock), 0);
  });

  test('Clear All Store Data: every quantity is zero, master data stays', async () => {
    assert.equal((await run('reset-all')).status, 200);
    const c = await seed();
    const keep = ['store_items', 'store_categories', 'store_units', 'store_vendor_items', 'store_item_menu_items', 'store_locations', 'store_item_requests'];
    const before = await dump(keep);
    const version = (await ok('GET', '/inventory/version')).version;
    const audit = await guarded('clear-data');
    assert.equal(audit.action, 'DEV_CLEAR_ALL_STORE_DATA');
    assert.equal(await dump(keep), before);
    assert.deepEqual(await counts(), {
      ...c, purchases: 0, purchase_items: 0, vendor_transactions: 0, stock_entries: 0, stock_entry_items: 0, stock_history: 0
    });
    assert.notEqual((await ok('GET', '/inventory/version')).version, version, 'open screens reload');
    for (const r of (await pool.query('SELECT * FROM store_inventory')).rows) {
      for (const k of ['current_stock', 'last_closing_stock', 'last_received_stock', 'last_consumption']) assert.equal(Number(r[k]), 0, k);
    }
    assert.equal(Number((await ok('GET', '/vendors'))[0].current_balance), 0);
    for (const m of (await ok('GET', '/inventory/monthly?branch=Branch 1')).rows) {
      assert.deepEqual([m.opening_stock, m.purchased, m.consumed, m.remaining].map(Number), [0, 0, 0, 0]);
    }
    const sheet = await ok('GET', `/entries/sheet-data?branch=Branch 1&entry_date=${today}&shift=Day`);
    const row = sheet.items.find(i => i.item_id === ids.flour);
    assert.deepEqual([row.previous_stock, row.received_stock, row.current_stock].map(Number), [0, 0, 0]);
    // A fresh start counts from zero
    await ok('POST', '/purchases', {
      vendor_id: ids.vendor, branch: 'Branch 1', invoice_date: today, items: [{ item_id: ids.flour, quantity: 20, unit: 'KG', total_price: 100 }]
    });
    assert.equal(Number((await ok('GET', '/inventory?branch=Branch 1')).find(r => r.item_id === ids.flour).current_stock), 20);
  });

  test('Reset All: nothing left, defaults do not return on restart, and the module works again', async () => {
    const audit = await guarded('reset-all');
    assert.equal(audit.action, 'DEV_RESET_ALL_STORE_RECORDS');
    // Only the empty store of each branch and the "do not add defaults again" marker
    const fresh = { ...Object.fromEntries(TABLES.map(t => [t, 0])), locations: 4, settings: 1 };
    assert.deepEqual(await counts(), fresh);
    // Server restart: the start-up schema check again, in a fresh module
    const p = require.resolve('../routes/store/schema');
    const loaded = require.cache[p];
    delete require.cache[p];
    await require('../routes/store/schema').ensureStoreManagementSchema();
    require.cache[p] = loaded;
    assert.deepEqual(await counts(), fresh);
    assert.ok((await ok('GET', '/developer')).log.length >= 5, 'the audit log survives');
    await seed();
  });

  test('Operations sent at the same time never overlap', async () => {
    const r = await Promise.all([run('clear-data'), run('clear-data'), run('reset-all')]);
    assert.ok(r.some(x => x.status === 200));
    assert.ok(r.every(x => [200, 409].includes(x.status)), JSON.stringify(r));
  });
}
