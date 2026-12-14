// Earlier Khata that the salary of `month` must deduct on top of the month's own Khata.
//
// Why this exists: Khata can be entered back-dated into a month whose salary was already
// settled (paid, Khata closed). The old rule only looked at earlier Khata when the employee
// had no payroll record for the previous month, so such late entries were never deducted
// anywhere. This function is the single rule used by the payroll report and by the Khata
// settlement that runs when salary is paid, so both always agree.
//
// Rule:
//  - No payroll record for the previous month: every earlier Khata entry still open on the
//    ledger is due (unchanged behaviour).
//  - Otherwise walk back over the closed months before `month` (salary Paid, or a locked
//    month that was fully paid). Khata that was settled with those salaries is not counted
//    again; only entries created AFTER that settlement ("late" Khata) are due now.
//    The walk stops at the first month that is still open (its own live salary deducts
//    its Khata and carries any remainder forward), or at a month with no record (entries
//    created after the later settlement are late as well).

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};

const monthOfEntry = (t) => {
  if (t.billing_month) return String(t.billing_month).substring(0, 7);
  const d = t.created_at instanceof Date ? t.created_at : new Date(t.created_at);
  if (Number.isNaN(d.getTime())) return null;
  // Same as the SQL TO_CHAR(created_at, 'YYYY-MM') fallback in the database time zone
  // (Asia/Riyadh, UTC+3, no daylight saving).
  const riyadh = new Date(d.getTime() + 3 * 60 * 60 * 1000);
  return `${riyadh.getUTCFullYear()}-${String(riyadh.getUTCMonth() + 1).padStart(2, '0')}`;
};

const timeOf = (v) => {
  if (!v) return null;
  const ms = (v instanceof Date ? v : new Date(v)).getTime();
  return Number.isFinite(ms) ? ms : null;
};

const isSalaryDeduction = (t) => t.classification === 'Salary Deduction' || t.payment_method === 'Salary Deduction';

// Khata effect of one ledger entry, excluding salary-deduction settlements
// (same as the "this month Khata" SQL in routes/payroll.js).
function khataAmount(t) {
  const amount = num(t.amount);
  if (['CHARGE', 'CREDIT_ORDER', 'PAYMENT_CANCELLED'].includes(t.type)) return amount;
  if (['PAYMENT', 'ORDER_CANCELLED'].includes(t.type) && !isSalaryDeduction(t)) return -amount;
  return 0;
}

// Ledger effect including salary-deduction settlements (the SQL "earlier" figure).
function ledgerAmount(t) {
  const amount = num(t.amount);
  if (['CHARGE', 'CREDIT_ORDER', 'PAYMENT_CANCELLED'].includes(t.type)) return amount;
  if (['PAYMENT', 'ORDER_CANCELLED'].includes(t.type)) return -amount;
  return 0;
}

// A salary month whose Khata is closed: salary Paid (Khata settled), or a locked month
// that was fully paid. Khata entered into it after that is "late".
function isClosedSalaryMonth(rec, m, { paidByMonth = {}, isLocked = () => false } = {}) {
  if (!rec) return false;
  if (rec.status === 'Paid') return true;
  const net = num(rec.net_salary);
  const paid = Math.max(num(rec.paid_amount), num(paidByMonth[m]));
  return isLocked(m) && net > 0 && paid >= net;
}

// When the salary of month m was settled (ms): latest of paid date, last payment and the
// month's Khata salary-deduction entry. null when nothing records it.
function salarySettledAt(m, rec, { lastPaymentAt = {}, entries = [] } = {}) {
  const times = [timeOf(rec?.paid_date), timeOf(lastPaymentAt[m])];
  entries.forEach(t => { if (monthOfEntry(t) === m && isSalaryDeduction(t)) times.push(timeOf(t.created_at)); });
  const valid = times.filter(v => v !== null);
  return valid.length ? Math.max(...valid) : null;
}

const previousMonth = (month) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

/**
 * @param {object}   p
 * @param {string}   p.month         salary month 'YYYY-MM'
 * @param {Array}    p.entries       the employee's credit_transactions (any months)
 * @param {Array}    p.records       the employee's employee_payroll_records rows
 *                                   ({ month, status, net_salary, paid_amount, paid_date })
 * @param {object}   [p.lastPaymentAt] { [month]: last employee_payroll_payments.created_at }
 * @param {object}   [p.paidByMonth] { [month]: sum of employee_payroll_payments }
 * @param {function} [p.isLocked]    month => true when the month is closed for editing
 * @returns {number} signed amount: positive = owed by the employee, negative = credit
 */
function khataCarryIn({ month, entries = [], records = [], lastPaymentAt = {}, paidByMonth = {}, isLocked = () => false }) {
  const prev = previousMonth(month);
  const recByMonth = {};
  records.forEach(r => { recByMonth[String(r.month)] = r; });
  const earlier = entries
    .map(t => ({ t, m: monthOfEntry(t) }))
    .filter(x => x.m && x.m < month);

  if (!recByMonth[prev]) {
    return round2(earlier.reduce((s, x) => s + ledgerAmount(x.t), 0));
  }

  const isClosed = (rec, m) => isClosedSalaryMonth(rec, m, { paidByMonth, isLocked });
  const settledAt = (m) => salarySettledAt(m, recByMonth[m], { lastPaymentAt, entries: earlier.map(x => x.t) });
  const lateSum = (pick, cutoff) => earlier
    .filter(x => pick(x.m) && !isSalaryDeduction(x.t) && (timeOf(x.t.created_at) ?? -Infinity) > cutoff)
    .reduce((s, x) => s + khataAmount(x.t), 0);

  const oldest = [...earlier.map(x => x.m), ...records.map(r => String(r.month))].sort()[0] || prev;
  let total = 0;
  let cutoff = null;
  for (let m = prev; m >= oldest; m = previousMonth(m)) {
    const rec = recByMonth[m];
    if (!rec) {
      if (cutoff !== null) total += lateSum(em => em <= m, cutoff);
      break;
    }
    if (!isClosed(rec, m)) break;
    const t = settledAt(m);
    if (t !== null) cutoff = cutoff === null ? t : Math.max(cutoff, t);
    if (cutoff !== null) total += lateSum(em => em === m, cutoff);
  }
  return round2(total);
}

const nextMonth = (month) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

module.exports = {
  khataCarryIn,
  khataAmount,
  ledgerAmount,
  previousMonth,
  nextMonth,
  monthOfEntry,
  timeOf,
  isSalaryDeduction,
  isClosedSalaryMonth,
  salarySettledAt
};
