// Reading rows from recognised words (no Google call, no database).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const dbPath = path.join(__dirname, '../db.js');
require.cache[dbPath] = require.cache[dbPath] || { id: dbPath, filename: dbPath, loaded: true, exports: {} };
const { wordsOfVision, readRows, invoiceFacts, matchVendor, matchItem } = require('../routes/store/ocrParse');

// lines: [[x, 'text', conf?], …] per line; every word is 10 wide per letter and 20 high
const page = (lines) => ({
  words: lines.flatMap((cells, i) => cells.flatMap(([x, text, conf = 0.95]) => {
    let at = x;
    const words = text.split(' ');
    return (/[؀-ۿ]/.test(text) ? words.reverse() : words).map(t => {
      const w = { text: t, conf, x0: at, x1: at + t.length * 10, y0: i * 30, y1: i * 30 + 20 };
      at = w.x1 + 8;
      return w;
    });
  }))
});
const pick = (r, ...keys) => keys.map(k => r[k]);
const FIGURES = ['quantity', 'unit', 'unit_price', 'total_price'];

test('Invoice with an English heading: names, figures, and rows end at the totals', () => {
  const { rows, unused } = readRows([page([
    [[0, 'Fresh Farm Trading']],
    [[0, 'No'], [60, 'Description'], [300, 'Unit'], [400, 'Qty'], [500, 'Price'], [620, 'Total']],
    [[0, '1'], [60, 'Tomato Box'], [300, 'KG'], [400, '10'], [500, '5.00'], [620, '50.00']],
    [[0, '2'], [60, 'Onion Red'], [300, 'KG'], [400, '4'], [620, '10.00']],
    [[0, '3'], [60, 'Garlic'], [300, 'KG'], [400, '2'], [500, '7.25']],
    [[500, 'Subtotal'], [620, '74.50']],
    [[500, 'VAT'], [620, '11.18']],
    [[0, 'Thank you for 2 visits']]
  ])], 'invoice');
  assert.deepEqual(rows.map(r => pick(r, 'name', ...FIGURES)), [['Tomato Box', 10, 'KG', 5, 50], ['Onion Red', 4, 'KG', 2.5, 10], ['Garlic', 2, 'KG', 7.25, 14.5]]);
  assert.deepEqual(rows.map(r => r.calculated), [[], ['unit_price'], ['total_price']]);
  assert.equal(unused.length, 4, 'what was not used is listed');
});

test('Arabic invoice: right to left, heading in two languages, Arabic digits, second name line', () => {
  const { rows } = readRows([page([
    [[0, 'الاجمالي'], [150, 'السعر'], [270, 'الكمية'], [400, 'الوحدة'], [550, 'الصنف']],
    [[0, 'Total'], [150, 'Price'], [270, 'Qty'], [400, 'Unit'], [550, 'Item']],
    [[0, '٤٥٫٥٠'], [150, '٩٫١٠'], [270, '٥'], [400, 'كرتون'], [500, 'طماطم طازج']],
    [[500, 'Fresh Tomato']],
    [[0, '30'], [150, '15'], [270, '2'], [400, 'KG'], [500, 'بصل أحمر']],
    [[0, '75.50'], [500, 'المجموع']]
  ])], 'invoice');
  assert.deepEqual(rows.map(r => pick(r, 'name', 'arabic_name', ...FIGURES)), [['Fresh Tomato', 'طماطم طازج', 5, 'كرتون', 9.1, 45.5], ['', 'بصل أحمر', 2, 'KG', 15, 30]]);
});

test('What is unclear stays empty, and what does not add up is reported', () => {
  const { rows } = readRows([page([
    [[0, 'Item'], [300, 'Qty'], [400, 'Price'], [520, 'Total']],
    [[0, 'Cheese'], [300, '3', 0.3], [400, '20'], [520, '60']],
    [[0, 'Olives'], [300, '2'], [400, '10'], [520, '25']],
    [[0, 'Flour'], [300, '2'], [400, '100'], [520, '230']],
    [[0, 'Sugar'], [400, '10']]
  ])], 'invoice');
  assert.deepEqual([rows[0].quantity, rows[0].unclear], [null, ['quantity']]);
  assert.match(rows[1].problems[0], /2 × 10 is 20, but the invoice says 25/);
  assert.deepEqual(pick(rows[2], 'unit_price', 'total_price'), [115, 230], 'the total has 15% VAT in it');
  assert.deepEqual(pick(rows[3], 'quantity', 'total_price'), [null, null], 'a missing quantity is not guessed');
});

test('Without a heading only a total that multiplies is taken', () => {
  const { rows } = readRows([page([
    [[0, 'Mr Ahmed 5']],
    [[0, 'Tomato'], [300, '10 KG'], [400, '5'], [500, '50']],
    [[0, 'Onion'], [300, '3'], [400, '7'], [500, '21']]
  ])], 'invoice');
  assert.deepEqual(rows.map(r => pick(r, 'name', ...FIGURES)), [['Tomato', 10, 'KG', 5, 50], ['Onion', null, '', null, 21]]);
  assert.ok(rows[1].unclear.includes('quantity'));
});

test('Item list: with a heading, and as plain names; the next page keeps the columns', () => {
  const head = [[0, 'Code'], [100, 'Item Name'], [350, 'Category'], [500, 'Unit'], [600, 'Min'], [700, 'Max']];
  const { rows } = readRows([page([head, [[0, 'A-1'], [100, 'Mint'], [350, 'Vegetables'], [500, 'KG'], [600, '2'], [700, '20']]]),
    page([[[0, 'A-2'], [100, 'نعناع'], [350, 'Vegetables'], [500, 'KG'], [600, '3']]])], 'items');
  assert.deepEqual(rows.map(r => pick(r, 'code', 'name', 'arabic_name', 'category', 'unit', 'min', 'max', 'page')),
    [['A-1', 'Mint', '', 'Vegetables', 'KG', 2, 20, 1], ['A-2', '', 'نعناع', 'Vegetables', 'KG', 3, null, 2]]);
  assert.deepEqual(readRows([page([[[0, 'Tomato طماطم']], [[0, 'پیاز']]])], 'items').rows.map(r => pick(r, 'name', 'urdu_name', 'arabic_name')),
    [['Tomato', '', 'طماطم'], ['', 'پیاز', '']]);
});

test('Invoice number, date, total, supplier and items', () => {
  const text = page([[[0, 'Fresh Farm Trading Est']], [[0, 'VAT No 300012345600003']], [[0, 'Invoice No: INV-2041'], [400, 'Date 05/12/2026']],
    [[0, 'Grand Total'], [400, '115.00']]]);
  const facts = invoiceFacts([text], '2026-12-16');
  assert.deepEqual([facts.number, facts.date, facts.printed_total], ['INV-2041', '2026-12-05', 115]);
  assert.equal(invoiceFacts([text], '2026-12-01').date, '', 'a date in the future is not taken');
  const vendors = [{ id: 1, name: 'Fresh Farm Trading' }, { id: 2, name: 'Al Noor', tax_number: '300012345600003' }, { id: 3, name: 'Farm' }];
  assert.equal(matchVendor(facts.text, vendors).id, 2, 'the VAT number counts more than the name');
  assert.equal(matchVendor(facts.text, [vendors[0], { id: 9, name: 'Blue Sea' }]).id, 1);
  assert.equal(matchVendor(facts.text, [{ id: 9, name: 'Blue Sea' }]), null);

  const items = [{ id: 1, item_code: 'STR-1', name: 'Tomato', arabic_name: 'طماطم' }, { id: 2, item_code: 'STR-2', name: 'Tomato Paste' }, { id: 3, item_code: 'STR-3', name: 'Garlic' }];
  assert.equal(matchItem({ name: 'TOMATO' }, items).item_id, 1);
  assert.equal(matchItem({ arabic_name: 'طماطم' }, items).item_id, 1);
  assert.equal(matchItem({ code: 'str-3', name: 'x' }, items).item_id, 3);
  assert.deepEqual(matchItem({ name: 'Tomato Paste Can' }, items), { item_id: null, similar: [2, 1] }, 'only a suggestion');
  assert.deepEqual(matchItem({ name: 'Salt' }, items), { item_id: null, similar: [] });
});

test('Vision answer: a photo on its side is turned, split numbers are joined', () => {
  // Text runs downwards (rotated by 90°): reading x is the picture's y, reading y goes to the left
  const word = (text, x, y, brk) => ({
    confidence: 0.9,
    boundingBox: { vertices: [[x, y], [x + text.length * 10, y], [x + text.length * 10, y + 20], [x, y + 20]].map(([a, b]) => ({ x: 500 - b, y: a })) },
    symbols: [...text].map((t, i, all) => ({ text: t, ...(brk && i === all.length - 1 ? { property: { detectedBreak: { type: 'SPACE' } } } : {}) }))
  });
  const words = wordsOfVision({ pages: [{ blocks: [{ paragraphs: [{ words: [word('Tomato', 0, 0, true), word('12', 200, 0), word('.', 220, 0), word('50', 230, 0, true), word('Onion', 0, 40, true)] }] }] }] });
  assert.deepEqual(words.map(w => w.text), ['Tomato', '12.50', 'Onion']);
  assert.ok(Math.abs(words[0].y0 - words[1].y0) < 1 && words[1].x0 > words[0].x1 && words[2].y0 > words[0].y1);
  assert.deepEqual(wordsOfVision(undefined), []);
});
