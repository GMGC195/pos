/**
 * Rolling salary editing window (mirror of server/utils/salaryLock.js, which is the
 * one that actually enforces it): the current month and the two months before it can
 * be edited; older months are read-only for every role. Viewing, printing and
 * exporting are never restricted.
 */

const EDITABLE_MONTHS = 3;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function shiftMonth(month, delta) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

// KSA (UTC+3) calendar month
export function ksaCurrentMonth(now = new Date()) {
  const ksa = new Date(now.getTime() + 3 * 60 * 60000);
  return `${ksa.getUTCFullYear()}-${String(ksa.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function earliestEditableMonth(currentMonth = ksaCurrentMonth()) {
  return shiftMonth(currentMonth, -(EDITABLE_MONTHS - 1));
}

export function isSalaryMonthLocked(month, currentMonth = ksaCurrentMonth()) {
  if (typeof month !== 'string' || !MONTH_RE.test(month)) return false;
  return month < earliestEditableMonth(currentMonth);
}

const label = (m) => {
  const [y, mm] = m.split('-').map(Number);
  return `${MONTH_NAMES[mm - 1]} ${y}`;
};

export function salaryLockMessage(month, currentMonth = ksaCurrentMonth()) {
  if (typeof month !== 'string' || !MONTH_RE.test(month)) return '';
  return `${label(month)} salary is permanently locked because it is older than the permitted editing period ` +
    `(only ${label(earliestEditableMonth(currentMonth))} to ${label(currentMonth)} can be edited). ` +
    'You can still view, print and export it.';
}
