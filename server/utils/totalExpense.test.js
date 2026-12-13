const test = require('node:test');
const assert = require('node:assert/strict');
const { computeTotalExpense } = require('./totalExpense');

const base = {
  month: '2026-12',
  baseSalary: 15000,
  payments: [],
  kafalat: 0,
  internet: 0,
  khataDeduction: 0,
  dynamicAdjustments: {},
  adjustmentTypes: [],
  recurringAdjustments: [],
  financialAdjustments: []
};

test('spec example: counts payments, withheld amounts and new disbursements, not recoveries', () => {
  const result = computeTotalExpense({
    ...base,
    payments: [
      { payment_method: 'cash', amount: '10000' },
      { payment_method: 'bank', amount: '3000' }
    ],
    kafalat: 1000,
    internet: 500,
    khataDeduction: 1500,
    recurringAdjustments: [
      // Loan given in December: 2,000 total, 500 monthly cut.
      { action_type: 'Deduct', custom_label: 'Advance Salary / Loan', amount: '500', remaining_amount: '2000', principal_amount: '2000', start_date: '2026-12-01' },
      // Loan given in October: its 500 installment is a recovery.
      { action_type: 'Deduct', custom_label: 'Advance Salary / Loan', amount: '500', remaining_amount: '1500', principal_amount: '3000', start_date: '2026-10-01' }
    ],
    financialAdjustments: [
      { action_type: 'Deduct', custom_label: 'Advance Salary / Loan', amount: '1000', date: '2026-12-15' },
      { action_type: 'Give', custom_label: 'Bonus', amount: '1000', date: '2026-12-15' },
      { action_type: 'Deduct', custom_label: 'Last Month Adjustment', amount: '2000', date: '2026-12-15' }
    ]
  });

  // 10,000 + 3,000 + 1,000 + 1,500 + 2,000 + 1,000 (bonus is inside the cash already;
  // the 500 Internet is deducted from salary but is not an expense)
  assert.equal(result.total, 18500);
  assert.equal(result.not_added.internet, 500);
  assert.equal(result.components.internet, undefined);
  assert.equal(result.components.new_loans, 2000);
  assert.equal(result.components.new_advances, 1000);
  assert.equal(result.not_added.loan_recoveries, 500);
  assert.equal(result.not_added.additions_in_salary, 1000);
});

test('loan principal survives installments already recovered from remaining_amount', () => {
  const result = computeTotalExpense({
    ...base,
    recurringAdjustments: [
      { action_type: 'Deduct', custom_label: 'Advance Salary / Loan', amount: '1000', remaining_amount: '4000', principal_amount: '5000', start_date: '2026-12-01' }
    ]
  });
  assert.equal(result.components.new_loans, 5000);
});

test('a loan with no total limit is flagged instead of guessed', () => {
  const result = computeTotalExpense({
    ...base,
    recurringAdjustments: [
      { action_type: 'Deduct', custom_label: 'Advance Salary / Loan', amount: '1000', remaining_amount: null, principal_amount: null, start_date: '2026-12-01' }
    ]
  });
  assert.equal(result.components.new_loans, 0);
  assert.equal(result.untracked_loans, 1);
});

test('POST /advance recovery rows (type Advance Recovery, label Monthly Cut) are loans, not deductions', () => {
  const result = computeTotalExpense({
    ...base,
    recurringAdjustments: [
      { type: 'Advance Recovery', custom_label: 'Monthly Cut', action_type: 'Deduct', amount: '500', remaining_amount: '2500', principal_amount: '3000', start_date: '2026-09-04' }
    ]
  });
  assert.equal(result.components.other_deductions, 0);
  assert.equal(result.not_added.loan_recoveries, 500);
  assert.equal(result.total, 0);
});

test('custom and dynamic-column deductions count; additions do not', () => {
  const result = computeTotalExpense({
    ...base,
    adjustmentTypes: [
      { label: 'Uniform', action: 'Deduct' },
      { label: 'Eid Gift', action: 'Add' }
    ],
    dynamicAdjustments: { Uniform: 300, 'Eid Gift': 700 },
    financialAdjustments: [
      { action_type: 'Deduct', custom_label: 'Uniform', amount: '300', date: '2026-12-10' },
      { action_type: 'Deduct', custom_label: 'Late Fine', amount: '200', date: '2026-12-10' },
      { action_type: 'Deduct', custom_label: 'Kafalat', amount: '999', date: '2026-12-10' }
    ]
  });
  // Uniform once (dynamic column) + Late Fine; Kafalat comes from the effective total, not the row.
  assert.equal(result.components.other_deductions, 500);
  assert.equal(result.not_added.additions_in_salary, 700);
  assert.equal(result.total, 500);
});

test('legacy Paid records without payment rows fall back to saved cash/bank', () => {
  const result = computeTotalExpense({ ...base, fallbackCashPaid: 8000, fallbackBankPaid: 2000 });
  assert.equal(result.components.salary_paid, 10000);
  assert.equal(result.total, 10000);
});

test('unpaid month: nothing paid means no salary expense yet', () => {
  const result = computeTotalExpense({ ...base, kafalat: 400 });
  assert.equal(result.components.salary_paid, 0);
  assert.equal(result.total, 400);
});

test('a loan continued after an edit in a later month is a recovery, not a new loan', () => {
  const result = computeTotalExpense({
    ...base,
    recurringAdjustments: [
      { action_type: 'Deduct', custom_label: 'Advance Salary / Loan', amount: '700', remaining_amount: '2100', principal_amount: null, continued_from: 12, start_date: '2026-12-01' }
    ]
  });
  assert.equal(result.components.new_loans, 0);
  assert.equal(result.untracked_loans, 0);
  assert.equal(result.not_added.loan_recoveries, 700);
});

test('Internet deduction never adds to Total Expense', () => {
  const withNet = computeTotalExpense({ ...base, payments: [{ payment_method: 'cash', amount: '1000' }], internet: 300 });
  const without = computeTotalExpense({ ...base, payments: [{ payment_method: 'cash', amount: '1000' }], internet: 0 });
  assert.equal(withNet.total, without.total);
  assert.equal(withNet.total, 1000);
  // Internet entered as a spreadsheet column or a one-time adjustment is ignored as well
  const viaColumn = computeTotalExpense({ ...base, internet: 0, adjustmentTypes: [{ label: 'Internet', action: 'Deduct' }], dynamicAdjustments: { Internet: 250 },
    financialAdjustments: [{ action_type: 'Deduct', custom_label: 'Internet', amount: '200', date: '2026-12-02' }] });
  assert.equal(viaColumn.total, 0);
});

test('Khata credit returned through the salary is not counted as extra expense', () => {
  // Salary 1000; employee took 5 on Khata and paid 10 in, so 5 credit is added: 1005 paid.
  const r = computeTotalExpense({
    month: '2026-12', baseSalary: 1000,
    payments: [{ payment_method: 'Cash', amount: 1005 }],
    kafalat: 0, internet: 0, khataDeduction: -5,
    dynamicAdjustments: {}, adjustmentTypes: [], recurringAdjustments: [], financialAdjustments: []
  });
  assert.equal(r.total, 1000);
});
