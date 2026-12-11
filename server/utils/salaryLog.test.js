const test = require('node:test');
const assert = require('node:assert/strict');
const {
  adjustmentCategory,
  adjustmentAddAction,
  adjustmentInfo,
  salarySnapshot,
  diffRows
} = require('./salaryLog');

test('loan with a total limit is LOAN_GIVEN; open-ended monthly cut is a plain adjustment', () => {
  const loan = { custom_label: 'Advance Salary / Loan', action_type: 'Deduct', remaining_amount: 5000 };
  assert.equal(adjustmentAddAction(loan, true), 'LOAN_GIVEN');
  assert.equal(adjustmentAddAction({ ...loan, remaining_amount: null }, true), 'ADJUSTMENT_ADDED');
});

test('one-time advance deduction and advance added to salary are ADVANCE_GIVEN', () => {
  assert.equal(adjustmentAddAction({ custom_label: 'Advance Salary / Loan', action_type: 'Deduct' }, false), 'ADVANCE_GIVEN');
  assert.equal(adjustmentAddAction({ custom_label: 'This M. Adv', action_type: 'Give' }, false), 'ADVANCE_GIVEN');
  assert.equal(adjustmentAddAction({ type: 'Advance Recovery', custom_label: 'Monthly Cut', action_type: 'Deduct', remaining_amount: 900 }, true), 'LOAN_GIVEN');
});

test('other adjustments are ADJUSTMENT_ADDED with a category', () => {
  assert.equal(adjustmentAddAction({ custom_label: 'Bonus', action_type: 'Give' }, false), 'ADJUSTMENT_ADDED');
  assert.equal(adjustmentCategory({ custom_label: 'Bonus' }), 'Bonus');
  assert.equal(adjustmentCategory({ custom_label: 'Kafalat' }), 'Kafalat');
  assert.equal(adjustmentCategory({ custom_label: 'Internet' }), 'Internet');
  assert.equal(adjustmentCategory({ custom_label: 'Late Fine' }), 'Other');
});

test('adjustment info describes direction and repetition', () => {
  const info = adjustmentInfo({ custom_label: 'Internet', action_type: 'Deduct', notes: 'wifi' }, true);
  const byLabel = Object.fromEntries(info.map(i => [i.label, i.value]));
  assert.equal(byLabel.Direction, 'Deducted from salary');
  assert.equal(byLabel.Repeats, 'Every month');
  assert.equal(byLabel.Note, 'wifi');
});

test('salary snapshot keeps money only and derives remaining', () => {
  const snap = salarySnapshot({
    base_salary: 1500, payable_salary: 1400, total_adjustments: -100, khata_deduction: 50,
    net_salary: 1250, paid_amount: 1000, status: 'Partial', total_expense: 1150,
    presents: 20, actual_hours: 240, overtime_hours: 4
  });
  assert.equal(snap.remaining, 250);
  assert.equal(snap.net_payable, 1250);
  assert.equal(snap.presents, undefined);
  assert.equal(snap.overtime_hours, undefined);
});

test('diffRows keeps only changed values', () => {
  const rows = diffRows([
    ['Net Payable', 1500, 1700],
    ['Paid', 1000, 1000],
    ['Status', 'Partial', 'Partial'],
    ['Remaining', 500, 700]
  ]);
  assert.deepEqual(rows.map(r => r.label), ['Net Payable', 'Remaining']);
  assert.deepEqual(rows[0], { label: 'Net Payable', old: 1500, new: 1700 });
});
