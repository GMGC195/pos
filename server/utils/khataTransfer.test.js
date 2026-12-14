const test = require('node:test');
const assert = require('node:assert');
const { planKhataTransfers, TRANSFER_OUT, TRANSFER_IN } = require('./khataTransfer');
const { khataCarryIn } = require('./khataCarryIn');

const paidNov = { month: '2026-11', status: 'Paid', net_salary: 1000, paid_amount: 1000, paid_date: '2026-11-15T10:00:00Z' };
const charge = (id, amount, month, at, extra = {}) => ({ id, type: 'CHARGE', amount, billing_month: month, classification: 'Regular', payment_method: 'Cash', created_at: at, ...extra });
const deduction = (id, amount, month, at) => ({ id, type: 'PAYMENT', amount, billing_month: month, classification: 'Salary Deduction', payment_method: 'Salary Deduction', created_at: at });

// Apply a plan the way reconcileCustomerKhataTransfers does.
function applyPlan(entries, plan, at) {
  let next = 1000 + entries.length;
  plan.create.forEach(tr => {
    const amt = Math.abs(tr.amount);
    const owed = tr.amount > 0;
    entries.push({ id: next++, type: owed ? 'PAYMENT' : 'CHARGE', amount: amt, billing_month: tr.fromMonth, classification: TRANSFER_OUT, payment_method: 'Khata Transfer', created_at: at, transfer_source_id: tr.source.id });
    entries.push({ id: next++, type: owed ? 'CHARGE' : 'PAYMENT', amount: amt, billing_month: tr.toMonth, classification: TRANSFER_IN, payment_method: 'Khata Transfer', created_at: at, transfer_source_id: tr.source.id });
  });
  return entries;
}

test('Khata entered after the salary was paid moves to the next month', () => {
  const entries = [
    charge(1, 200, '2026-11', '2026-11-05T10:00:00Z'),
    deduction(2, 200, '2026-11', '2026-11-15T10:00:00Z'),
    charge(3, 80, '2026-11', '2026-11-20T10:00:00Z')
  ];
  const plan = planKhataTransfers({ entries, records: [paidNov] });
  assert.strictEqual(plan.create.length, 1);
  assert.strictEqual(plan.create[0].source.id, 3);
  assert.strictEqual(plan.create[0].fromMonth, '2026-11');
  assert.strictEqual(plan.create[0].toMonth, '2026-12');
  assert.strictEqual(plan.create[0].amount, 80);
});

test('after the transfer nothing more is planned and December carry-in is 0', () => {
  const entries = applyPlan([
    charge(1, 200, '2026-11', '2026-11-05T10:00:00Z'),
    deduction(2, 200, '2026-11', '2026-11-15T10:00:00Z'),
    charge(3, 80, '2026-11', '2026-11-20T10:00:00Z')
  ], planKhataTransfers({ entries: [
    charge(1, 200, '2026-11', '2026-11-05T10:00:00Z'),
    deduction(2, 200, '2026-11', '2026-11-15T10:00:00Z'),
    charge(3, 80, '2026-11', '2026-11-20T10:00:00Z')
  ], records: [paidNov] }), '2026-11-20T10:05:00Z');
  const again = planKhataTransfers({ entries, records: [paidNov] });
  assert.strictEqual(again.create.length, 0);
  assert.strictEqual(again.stale.length, 0);
  // The 80 is now December Khata (Transfer In), not December carry-in: never counted twice.
  assert.strictEqual(khataCarryIn({ month: '2026-12', entries, records: [paidNov] }), 0);
  const novNet = entries.filter(t => t.billing_month === '2026-11' && t.classification !== 'Salary Deduction')
    .reduce((s, t) => s + (t.type === 'CHARGE' ? t.amount : -t.amount), 0);
  assert.strictEqual(novNet, 200); // 200 settled + 80 − 80 transferred
});

test('Khata entered before the payment is not moved; open months are not touched', () => {
  const entries = [charge(1, 50, '2026-11', '2026-11-05T10:00:00Z')];
  assert.strictEqual(planKhataTransfers({ entries, records: [paidNov] }).create.length, 0);
  const partial = { ...paidNov, status: 'Partial', paid_amount: 500 };
  const late = [charge(1, 50, '2026-11', '2026-11-20T10:00:00Z')];
  assert.strictEqual(planKhataTransfers({ entries: late, records: [partial] }).create.length, 0);
  assert.strictEqual(planKhataTransfers({ entries: late, records: [] }).create.length, 0);
});

test('a late cancellation (credit) moves as a negative amount', () => {
  const entries = [
    { id: 5, type: 'ORDER_CANCELLED', amount: 30, billing_month: '2026-11', classification: 'Regular', payment_method: 'Cash', created_at: '2026-11-25T10:00:00Z' }
  ];
  const plan = planKhataTransfers({ entries, records: [paidNov] });
  assert.strictEqual(plan.create.length, 1);
  assert.strictEqual(plan.create[0].amount, -30);
});

test('a transfer landing in a closed month moves on to the next one', () => {
  const paidDec = { month: '2026-12', status: 'Paid', net_salary: 1000, paid_amount: 1000, paid_date: '2026-12-15T10:00:00Z' };
  const entries = [charge(3, 80, '2026-11', '2027-01-03T10:00:00Z')];
  applyPlan(entries, planKhataTransfers({ entries, records: [paidNov, paidDec] }), '2027-01-03T10:05:00Z');
  const second = planKhataTransfers({ entries, records: [paidNov, paidDec] });
  assert.strictEqual(second.create.length, 1);
  assert.strictEqual(second.create[0].fromMonth, '2026-12');
  assert.strictEqual(second.create[0].toMonth, '2027-01');
  applyPlan(entries, second, '2027-01-03T10:05:00Z');
  assert.strictEqual(planKhataTransfers({ entries, records: [paidNov, paidDec] }).create.length, 0);
  assert.strictEqual(khataCarryIn({ month: '2027-01', entries, records: [paidNov, paidDec] }), 0);
});

test('Khata a later salary already deducted is not moved (no double deduction)', () => {
  // Entered after the November payment but before December was paid: the December
  // salary deducted it through its carry-in, so it must stay where it is.
  const paidDec = { month: '2026-12', status: 'Paid', net_salary: 920, paid_amount: 920, paid_date: '2026-12-15T10:00:00Z' };
  const entries = [charge(3, 80, '2026-11', '2026-11-20T10:00:00Z')];
  assert.strictEqual(planKhataTransfers({ entries, records: [paidNov, paidDec] }).create.length, 0);
});

test('a pair that no longer matches its edited source is rebuilt while the next month is open', () => {
  const entries = [charge(3, 80, '2026-11', '2026-11-20T10:00:00Z')];
  applyPlan(entries, planKhataTransfers({ entries, records: [paidNov] }), '2026-11-20T10:05:00Z');
  entries[0].amount = 90;
  const plan = planKhataTransfers({ entries, records: [paidNov] });
  assert.deepStrictEqual(plan.stale, [3]);
  // Once December is paid, the pair is kept as it is.
  const paidDec = { month: '2026-12', status: 'Paid', net_salary: 920, paid_amount: 920, paid_date: '2026-12-15T10:00:00Z' };
  assert.deepStrictEqual(planKhataTransfers({ entries, records: [paidNov, paidDec] }).stale, []);
});

test('Khata after the salary was paid keeps accumulating until the month ends', () => {
  const entries = [
    charge(1, 200, '2026-11', '2026-11-05T10:00:00Z'),
    deduction(2, 200, '2026-11', '2026-11-15T10:00:00Z'),
    charge(3, 80, '2026-11', '2026-11-20T10:00:00Z')
  ];
  // Still November: nothing moves; it is still counted for December's salary.
  assert.strictEqual(planKhataTransfers({ entries, records: [paidNov], currentMonth: '2026-11' }).create.length, 0);
  assert.strictEqual(khataCarryIn({ month: '2026-12', entries, records: [paidNov] }), 80);
  // From 1 December it moves.
  assert.strictEqual(planKhataTransfers({ entries, records: [paidNov], currentMonth: '2026-12' }).create.length, 1);
});

test('unpaid or partly paid month: Khata stays; once settled (Paid / Carry Forward) later entries move', () => {
  const entries = [charge(1, 80, '2026-11', '2026-11-20T10:00:00Z')];
  const partial = { month: '2026-11', status: 'Partial', net_salary: 1000, paid_amount: 400, paid_date: null };
  assert.strictEqual(planKhataTransfers({ entries, records: [partial], currentMonth: '2026-12' }).create.length, 0);
  assert.strictEqual(planKhataTransfers({ entries, records: [], currentMonth: '2026-12' }).create.length, 0);
  // Remaining settled through Carry Forward marks the month Paid (its Khata settled then);
  // an entry made after that moves.
  const carried = { month: '2026-11', status: 'Paid', net_salary: 1000, paid_amount: 400, paid_date: '2026-12-02T10:00:00Z' };
  const after = [...entries, charge(4, 15, '2026-11', '2026-12-03T10:00:00Z')];
  const plan = planKhataTransfers({ entries: after, records: [carried], currentMonth: '2026-12' });
  assert.deepStrictEqual(plan.create.map(c => c.source.id), [4]);
});
