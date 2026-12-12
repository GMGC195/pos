/**
 * Rolling salary editing window.
 *
 * The current month and the two calendar months before it are editable. Anything
 * older is permanently locked from the application (every role, Admin and
 * Developer included). The window moves with the real (KSA) calendar month.
 */

const EDITABLE_MONTHS = 3; // current + two previous

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const isMonthStr = (m) => typeof m === 'string' && MONTH_RE.test(m);

function shiftMonth(month, delta) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

// KSA (UTC+3) calendar month, independent of the server's own timezone
function ksaCurrentMonth(now = new Date()) {
  const ksa = new Date(now.getTime() + 3 * 60 * 60000);
  return `${ksa.getUTCFullYear()}-${String(ksa.getUTCMonth() + 1).padStart(2, '0')}`;
}

function editableWindow(currentMonth = ksaCurrentMonth()) {
  return { earliest: shiftMonth(currentMonth, -(EDITABLE_MONTHS - 1)), current: currentMonth };
}

function isSalaryMonthLocked(month, currentMonth = ksaCurrentMonth()) {
  if (!isMonthStr(month)) return false;
  return month < editableWindow(currentMonth).earliest;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthLabel = (m) => {
  if (!isMonthStr(m)) return String(m || '');
  const [y, mm] = m.split('-').map(Number);
  return `${MONTH_NAMES[mm - 1]} ${y}`;
};

function salaryLockMessage(month, currentMonth = ksaCurrentMonth()) {
  const { earliest } = editableWindow(currentMonth);
  return `${monthLabel(month)} salary is permanently locked because it is older than the permitted editing period ` +
    `(only ${monthLabel(earliest)} to ${monthLabel(currentMonth)} can be edited). It can still be viewed, printed and exported.`;
}

// Month (YYYY-MM) of a DATE / timestamp / 'YYYY-MM-DD' value, using its calendar date
function monthOfDate(value) {
  if (!value) return null;
  if (value instanceof Date) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}`;
  }
  const s = String(value).slice(0, 7);
  return isMonthStr(s) ? s : null;
}

module.exports = {
  EDITABLE_MONTHS,
  shiftMonth,
  ksaCurrentMonth,
  editableWindow,
  isSalaryMonthLocked,
  salaryLockMessage,
  monthOfDate
};
