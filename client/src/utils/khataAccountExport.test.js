import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildKhataAccountExportRows,
  buildKhataTransactionDetailRows,
  formatKhataTransactionHistory,
  getKhataTransactionFillColor
} from './khataAccountExport.js';

const accounts = [
  {
    id: 7,
    name: 'Employee Khata',
    account_holder_name: 'Employee One',
    account_type: 'Employee',
    balance: 75,
    transactions: [
      {
        id: 1,
        created_at: '2026-11-02T08:00:00.000Z',
        type: 'CREDIT_ORDER',
        amount: 100,
        comments: 'Lunch order',
        order_id: 48,
        linked_order_id: 48,
        slip_number: 'S-48',
        linked_order_created_at: '2026-11-02T07:30:00.000Z',
        linked_order_reference_id: 'web-order-48',
        linked_order_grand_total: 100,
        order_items: [{ item_name: 'Lunch', qty: 2, unit_price: 50, line_total: 100 }]
      },
      {
        id: 2,
        created_at: '2026-11-03T08:00:00.000Z',
        type: 'PAYMENT',
        amount: 25,
        comments: 'Paid at counter',
        payment_method: 'Cash'
      },
      {
        id: 3,
        created_at: '2026-11-04T08:00:00.000Z',
        type: 'CREDIT_ORDER',
        amount: 40,
        order_id: 49
      },
      {
        id: 4,
        created_at: '2026-11-05T08:00:00.000Z',
        type: 'ORDER_CANCELLED',
        amount: 40,
        order_id: 49
      }
    ]
  },
  {
    id: 8,
    name: 'Customer Two',
    account_type: 'Customer',
    balance: -5,
    transactions: []
  },
  {
    id: 9,
    name: 'Company Account',
    account_holder_name: 'Company One',
    account_type: 'Company',
    balance: 0,
    transactions: []
  }
];

test('exports one summary row per account and preserves zero-transaction accounts', () => {
  const rows = buildKhataAccountExportRows(accounts, false);

  assert.deepEqual(rows, [
    ['Employee One', 'Employee', 7, 25, 4, 100, 75],
    ['Customer Two', 'Customer', 8, 0, 0, 0, -5],
    ['Company One', 'Company', 9, 0, 0, 0, 0]
  ]);
});

test('consolidates complete transaction and linked order detail into one cell', () => {
  const rows = buildKhataAccountExportRows(accounts, true);
  const history = rows[0][7];

  assert.equal(rows[0].length, 8);
  assert.match(history, /Lunch order/);
  assert.match(history, /Payment Method: Cash/);
  assert.match(history, /Order: #S-48 \(ID: 48\)/);
  assert.match(history, /Order Date:/);
  assert.match(history, /Reference ID: web-order-48/);
  assert.match(history, /Qty: 2 \| Unit Price: SAR 50\.00 \| Line Total: SAR 100\.00/);
  assert.match(history, /Order Total: SAR 100\.00/);
  assert.equal((history.match(/Amount: SAR /g) || []).length, 4);
  assert.match(history, /^1\. /);
  assert.match(history, /\n\n2\. /);
  assert.match(history, /\n\n3\. /);
  assert.match(history, /\n\n4\. /);
  assert.equal((history.match(/(?:^|\n\n)\d+\. /g) || []).length, 4);
  assert.match(rows[1][7], /^$/);
  assert.match(rows[2][7], /^$/);
});

test('formats other transaction activities with date, type, description and amount', () => {
  const history = formatKhataTransactionHistory([{
    created_at: '2026-11-06T08:00:00.000Z',
    type: 'DEBIT_ADJUSTMENT',
    amount: 12,
    comments: 'Manual correction'
  }]);

  assert.match(history, /DEBIT_ADJUSTMENT/);
  assert.match(history, /Manual correction/);
  assert.match(history, /Amount: SAR 12\.00/);
  assert.match(history, /^1\. /);
});

test('numbers transactions sequentially from one for each account', () => {
  const rows = buildKhataAccountExportRows([
    {
      id: 10,
      transactions: [
        { created_at: '2026-11-01T08:00:00.000Z', type: 'PAYMENT', amount: 2 },
        { created_at: '2026-11-02T08:00:00.000Z', type: 'PAYMENT', amount: 3 }
      ]
    },
    {
      id: 11,
      transactions: [
        { created_at: '2026-11-03T08:00:00.000Z', type: 'PAYMENT', amount: 4 }
      ]
    }
  ], true);

  assert.match(rows[0][7], /^1\. /);
  assert.match(rows[0][7], /\n\n2\. /);
  assert.match(rows[1][7], /^1\. /);
  assert.doesNotMatch(rows[1][7], /\n\n2\. /);
});

test('builds one complete detail row per transaction with per-account numbering', () => {
  const rows = buildKhataTransactionDetailRows(accounts);

  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map(({ transactionNumber }) => transactionNumber), [1, 2, 3, 4]);
  assert.equal(rows[0].accountHolderName, 'Employee One');
  assert.match(rows[0].details, /^1\. /);
  assert.match(rows[0].details, /Lunch order/);
  assert.match(rows[0].details, /Qty: 2 \| Unit Price: SAR 50\.00/);
});

test('alternates transaction entry fills and starts each account with Color A', () => {
  const rows = buildKhataTransactionDetailRows([
    {
      id: 1,
      transactions: [
        { created_at: '2026-11-01T08:00:00.000Z', type: 'PAYMENT', amount: 1 },
        { created_at: '2026-11-02T08:00:00.000Z', type: 'PAYMENT', amount: 2 }
      ]
    },
    {
      id: 2,
      transactions: [
        { created_at: '2026-11-03T08:00:00.000Z', type: 'PAYMENT', amount: 3 },
        { created_at: '2026-11-04T08:00:00.000Z', type: 'PAYMENT', amount: 4 }
      ]
    }
  ]);

  assert.deepEqual(
    rows.map(({ transactionNumber }) => getKhataTransactionFillColor(transactionNumber)),
    ['EAF2F8', 'FFF3E0', 'EAF2F8', 'FFF3E0']
  );
});
