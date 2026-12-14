const test = require('node:test');
const assert = require('node:assert/strict');
const { khataCarryIn } = require('./khataCarryIn');

const charge = (billing_month, amount, created_at) => ({ type: 'CHARGE', amount, billing_month, created_at });
const order = (billing_month, amount, created_at) => ({ type: 'CREDIT_ORDER', amount, billing_month, created_at });
const cashBack = (billing_month, amount, created_at) => ({ type: 'PAYMENT', amount, billing_month, created_at, classification: 'Regular' });
const settle = (billing_month, amount, created_at) => ({ type: 'PAYMENT', amount, billing_month, created_at, classification: 'Salary Deduction', payment_method: 'Salary Deduction' });

test('no previous-month record: every open earlier Khata is due (unchanged rule)', () => {
  const r = khataCarryIn({
    month: '2026-11',
    entries: [charge('2026-09', 100, '2026-09-10'), order('2026-10', 50, '2026-10-05'), settle('2026-09', 40, '2026-10-01')],
    records: [{ month: '2026-09', status: 'Paid', net_salary: 500, paid_amount: 500 }]
  });
  assert.equal(r, 110);
});

test('previous month still open: nothing carried (its own salary deducts it)', () => {
  const r = khataCarryIn({
    month: '2026-11',
    entries: [order('2026-10', 80, '2026-10-05'), charge('2026-10', 20, '2026-11-02')],
    records: [{ month: '2026-10', status: 'Pending', net_salary: 900, paid_amount: 0 }]
  });
  assert.equal(r, 0);
});

test('previous month Paid and settled: Khata settled with it is not counted again', () => {
  const r = khataCarryIn({
    month: '2026-11',
    entries: [order('2026-10', 80, '2026-10-05T10:00:00Z'), settle('2026-10', 80, '2026-11-01T09:00:00Z')],
    records: [{ month: '2026-10', status: 'Paid', net_salary: 920, paid_amount: 920, paid_date: '2026-11-01T09:00:00Z' }]
  });
  assert.equal(r, 0);
});

test('Khata back-dated into a settled month after payment is deducted next month (the bug)', () => {
  const r = khataCarryIn({
    month: '2026-11',
    entries: [
      order('2026-10', 80, '2026-10-05T10:00:00Z'),
      settle('2026-10', 80, '2026-11-01T09:00:00Z'),
      charge('2026-10', 100, '2026-11-04T16:00:00Z'),
      charge('2026-10', 100, '2026-11-04T16:01:00Z'),
      cashBack('2026-10', 100, '2026-11-04T15:59:00Z')
    ],
    records: [{ month: '2026-10', status: 'Paid', net_salary: 920, paid_amount: 920, paid_date: '2026-11-01T09:00:00Z' }]
  });
  assert.equal(r, 100);
});

test('locked month fully paid (status never set to Paid): late Khata after the payment is due', () => {
  const r = khataCarryIn({
    month: '2026-10',
    entries: [charge('2026-09', 100, '2026-11-04T16:32:26Z')],
    records: [{ month: '2026-09', status: 'Pending', net_salary: 727.24, paid_amount: 0 }],
    lastPaymentAt: { '2026-09': '2026-11-01T13:51:45Z' },
    isLocked: m => m <= '2026-09'
  });
  // paid_amount column stale at 0 here: fully-paid is judged from the record, so not closed
  assert.equal(r, 0);
  const r2 = khataCarryIn({
    month: '2026-10',
    entries: [charge('2026-09', 100, '2026-11-04T16:32:26Z')],
    records: [{ month: '2026-09', status: 'Pending', net_salary: 727.24, paid_amount: 727.24 }],
    lastPaymentAt: { '2026-09': '2026-11-01T13:51:45Z' },
    isLocked: m => m <= '2026-09'
  });
  assert.equal(r2, 100);
  // paid_amount not updated but the payment rows cover the net
  const r3 = khataCarryIn({
    month: '2026-10',
    entries: [charge('2026-09', 100, '2026-11-04T16:32:26Z')],
    records: [{ month: '2026-09', status: 'Pending', net_salary: 727.24, paid_amount: 0 }],
    lastPaymentAt: { '2026-09': '2026-11-01T13:51:45Z' },
    paidByMonth: { '2026-09': '727.24' },
    isLocked: m => m <= '2026-09'
  });
  assert.equal(r3, 100);
});

test('late Khata is deducted once: after the next salary settles it, it is not carried again', () => {
  const entries = [
    order('2026-09', 50, '2026-09-10T10:00:00Z'),
    settle('2026-09', 50, '2026-10-01T09:00:00Z'),
    charge('2026-09', 30, '2026-10-03T09:00:00Z'), // late for September
    order('2026-10', 20, '2026-10-12T09:00:00Z'),
    settle('2026-10', 50, '2026-11-01T09:00:00Z') // October salary deducted 20 + 30 late
  ];
  const records = [
    { month: '2026-09', status: 'Paid', net_salary: 950, paid_amount: 950, paid_date: '2026-10-01T09:00:00Z' },
    { month: '2026-10', status: 'Paid', net_salary: 950, paid_amount: 950, paid_date: '2026-11-01T09:00:00Z' }
  ];
  assert.equal(khataCarryIn({ month: '2026-10', entries, records: records.slice(0, 1) }), 30);
  assert.equal(khataCarryIn({ month: '2026-11', entries, records }), 0);
});

test('Khata credit (employee paid back more) entered late is returned as a negative amount', () => {
  const r = khataCarryIn({
    month: '2026-11',
    entries: [settle('2026-10', 0, '2026-11-01T09:00:00Z'), cashBack('2026-10', 40, '2026-11-02T09:00:00Z')],
    records: [{ month: '2026-10', status: 'Paid', net_salary: 1000, paid_amount: 1000, paid_date: '2026-11-01T09:00:00Z' }]
  });
  assert.equal(r, -40);
});

test('gap before a settled month: entries created after that settlement are late', () => {
  const r = khataCarryIn({
    month: '2026-11',
    entries: [charge('2026-08', 70, '2026-09-01T00:00:00Z'), charge('2026-08', 25, '2026-11-03T00:00:00Z')],
    records: [{ month: '2026-10', status: 'Paid', net_salary: 1000, paid_amount: 1000, paid_date: '2026-11-01T00:00:00Z' }]
  });
  // August has no record; October's settlement covered everything before 1 Nov
  assert.equal(r, 25);
});

test('employee without Khata entries is unaffected', () => {
  assert.equal(khataCarryIn({ month: '2026-11', entries: [], records: [{ month: '2026-10', status: 'Paid' }] }), 0);
  assert.equal(khataCarryIn({ month: '2026-11', entries: [], records: [] }), 0);
});
