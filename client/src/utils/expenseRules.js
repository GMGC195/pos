// Total Expense helpers shared by the Payroll page and ExpenseBreakdownModal.
// Server side: server/utils/totalExpense.js

// Same order and labels as server/utils/totalExpense.js EXPENSE_COMPONENTS. Used until the
// server list has loaded, and as the fallback for rows calculated before rules existed.
export const EXPENSE_COMPONENTS_FALLBACK = [
  { key: 'salary', label: 'Salary Paid' },
  { key: 'khata', label: 'Khata' },
  { key: 'kafalat', label: 'Kafalat' },
  { key: 'adjustments', label: 'Adjustments (deductions)' },
  { key: 'loans', label: 'Loans Given' },
  { key: 'advances', label: 'Advances Given' },
  { key: 'internet', label: 'Internet' }
];

export const RULE_SOURCE_LABELS = {
  default: 'Default',
  all_users: 'All Users',
  custom: 'Custom Users',
  individual: 'Individual User'
};

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Salary paid is taken from the row's live payment list (payments are patched into the row right
// after they are recorded); every other amount comes from the server breakdown.
export function salaryPaidFromRow(row) {
  const payments = Array.isArray(row?.payments) ? row.payments : [];
  if (payments.length > 0) return round2(payments.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0));
  return round2(parseFloat(row?.cash_paid || 0) + parseFloat(row?.bank_paid || 0));
}

// The parts of one employee's Total Expense with the given rules applied.
export function buildExpenseParts(row, rules) {
  const exp = row?.expense_breakdown;
  if (!exp) return null;
  const effectiveRules = rules || exp.rules || {};
  const salaryNow = salaryPaidFromRow(row);
  const parts = Array.isArray(exp.parts)
    ? exp.parts.map(p => (p.key === 'salary' ? { ...p, amount: salaryNow } : p))
    : null;
  if (!parts) return null;
  return parts.map(p => ({ ...p, included: !!effectiveRules[p.key] }));
}

// Total Expense shown for a payroll row; follows the row's effective rules.
export function displayedTotalExpense(row) {
  const exp = row?.expense_breakdown;
  if (!exp) return null;
  const parts = buildExpenseParts(row);
  if (!parts) {
    // Older server response without parts: keep the previous behaviour.
    return round2(parseFloat(exp.total || 0) - parseFloat(exp.components?.salary_paid || 0) + salaryPaidFromRow(row));
  }
  return round2(parts.reduce((s, p) => s + (p.included ? p.amount : 0), 0));
}
