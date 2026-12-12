// Helpers for the salary financial activity log (salary_audit_logs).
//
// Every entry stores:
//   previous_amount / new_amount / difference  the headline money change
//   details (JSONB)
//     info:  [{ label, value }]             facts of the action (method, adjustment, ...)
//     changes: [{ label, old, new }]        every value that changed, before and after
//     salary_before / salary_after          the employee's month totals around the change
// Only money is logged: attendance and time figures never go into these entries.

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};

const lower = (v) => String(v || '').toLowerCase();

function adjustmentCategory(adj = {}) {
  const label = lower(adj.custom_label || adj.type);
  const type = lower(adj.type);
  if (label.includes('advance') || label.includes('loan') || label === 'this m. adv' || label === 'adv'
    || type.includes('advance') || type.includes('loan')) return 'Loan / Advance';
  if (label.includes('bonus')) return 'Bonus';
  if (label.includes('internet') || label === 'net' || label.includes('wifi')) return 'Internet';
  if (label.includes('kafalat')) return 'Kafalat';
  if (label.includes('last month')) return 'Last Month Adjustment';
  return 'Other';
}

const isGive = (adj) => adj.action_type === 'Give' || adj.action_type === 'Add';

// Action recorded when an adjustment is created.
//  - recurring loan deduction with a total limit: the loan amount was handed over now
//  - one-time advance deduction ("This M. Adv") or an advance added to salary: advance given
function adjustmentAddAction(adj = {}, isRecurring = false) {
  if (adjustmentCategory(adj) !== 'Loan / Advance') return 'ADJUSTMENT_ADDED';
  if (isGive(adj)) return 'ADVANCE_GIVEN';
  if (isRecurring) {
    return (adj.remaining_amount !== null && adj.remaining_amount !== undefined && num(adj.remaining_amount) > 0)
      ? 'LOAN_GIVEN'
      : 'ADJUSTMENT_ADDED';
  }
  return 'ADVANCE_GIVEN';
}

function adjustmentName(adj = {}) {
  return adj.custom_label || adj.type || 'Adjustment';
}

function adjustmentInfo(adj = {}, isRecurring = false) {
  const info = [
    { label: 'Adjustment', value: adjustmentName(adj) },
    { label: 'Category', value: adjustmentCategory(adj) },
    { label: 'Direction', value: isGive(adj) ? 'Added to salary' : 'Deducted from salary' },
    { label: 'Repeats', value: isRecurring ? 'Every month' : 'This month only' }
  ];
  if (isRecurring && adj.remaining_amount !== null && adj.remaining_amount !== undefined && adj.remaining_amount !== '') {
    info.push({ label: 'Total limit / remaining', value: round2(adj.remaining_amount) });
  }
  if (adj.notes) info.push({ label: 'Note', value: String(adj.notes) });
  return info;
}

// Money fields of one employee's payroll row for a month (from computeMonthlyPayrollReport).
function salarySnapshot(row) {
  if (!row) return null;
  const net = round2(row.net_salary);
  const paid = round2(row.paid_amount);
  return {
    base_salary: round2(row.base_salary),
    payable_salary: round2(row.payable_salary),
    total_adjustments: round2(row.total_adjustments),
    khata_deduction: round2(row.khata_deduction),
    net_payable: net,
    paid,
    remaining: round2(net - paid - num(row.carried_out)),
    status: row.status || 'Pending',
    total_expense: row.total_expense === undefined ? null : round2(row.total_expense)
  };
}

// Only the fields that changed, as { label, old, new } rows.
function diffRows(pairs) {
  return pairs
    .filter(([, oldV, newV]) => {
      if (typeof oldV === 'number' || typeof newV === 'number') return round2(oldV) !== round2(newV);
      return String(oldV ?? '') !== String(newV ?? '');
    })
    .map(([label, oldV, newV]) => ({
      label,
      old: typeof oldV === 'number' ? round2(oldV) : (oldV ?? null),
      new: typeof newV === 'number' ? round2(newV) : (newV ?? null)
    }));
}

const money = (n, currency = 'SAR') => `${currency} ${round2(n).toFixed(2)}`;

module.exports = {
  round2,
  num,
  adjustmentCategory,
  adjustmentAddAction,
  adjustmentName,
  adjustmentInfo,
  salarySnapshot,
  diffRows,
  money
};
