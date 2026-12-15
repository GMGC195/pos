const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const server = require('../routes/store/stockMath');

const loadClient = () => import(pathToFileURL(
  path.join(__dirname, '../../client/src/pages/StoreManagement/stockMath.js')).href);

test('Consumed = Previous + Received − In-Hand, Remaining = In-Hand', () => {
  const a = server.stockMath({ previous: 50, received: 100, inHand: 120 });
  assert.deepEqual([a.totalAvailable, a.consumed, a.remaining, a.surplus], [150, 30, 120, 0]);
  assert.equal(server.stockMath({ previous: 50, received: 100, inHand: 110 }).consumed, 40);
  assert.equal(server.stockMath({ previous: 0.1, received: 0.2, inHand: 0.3 }).consumed, 0);
});

test('In-Hand above available is a surplus, never negative consumption', () => {
  const a = server.stockMath({ previous: 50, received: 0, inHand: 55 });
  assert.deepEqual([a.consumed, a.surplus, a.remaining], [0, 5, 55]);
});

test('Price: total → per item, per item → total, typed value kept', () => {
  assert.equal(server.priceLine({ quantity: 100, total: 5000 }).unitPrice, 50);
  assert.equal(server.priceLine({ quantity: 100, unit: 60, source: 'unit' }).totalPrice, 6000);
  assert.deepEqual(server.priceLine({ quantity: 3, total: 100 }), { quantity: 3, unitPrice: 33.3333, totalPrice: 100 });
});

test('Client and server arithmetic are identical', async () => {
  const client = await loadClient();
  const values = [0, 0.001, 0.1, 0.2, 1.005, 2.675, 3, 33.3333, 49.9995, 100, 1234.567, '', null, '7.5', 'x'];
  for (const a of values) for (const b of values) for (const c of values) {
    assert.deepEqual(client.stockMath({ previous: a, received: b, inHand: c }), server.stockMath({ previous: a, received: b, inHand: c }));
    for (const source of ['unit', 'total']) {
      assert.deepEqual(client.priceLine({ quantity: a, total: b, unit: c, source }), server.priceLine({ quantity: a, total: b, unit: c, source }));
    }
  }
});

test('Price inputs: typing one changes only the other', async () => {
  const { editPriceLine } = await loadClient();
  let line = { quantity: '', total_price: '', unit_price: '' };
  line = editPriceLine(line, 'quantity', '100');
  line = editPriceLine(line, 'total_price', '5000');
  assert.deepEqual([line.total_price, line.unit_price], ['5000', '50']);
  line = editPriceLine(line, 'unit_price', '60');
  assert.deepEqual([line.total_price, line.unit_price], ['6000', '60']);
  line = editPriceLine(line, 'unit_price', '60.');
  assert.equal(line.unit_price, '60.');
  line = editPriceLine(line, 'quantity', '50');
  assert.deepEqual([line.total_price, line.unit_price], ['3000', '60.']);
  line = editPriceLine(line, 'total_price', '');
  assert.deepEqual([line.total_price, line.unit_price], ['', '']);
});
