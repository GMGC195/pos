const test = require('node:test');
const assert = require('node:assert/strict');
const { isSalaryMonthLocked, editableWindow, salaryLockMessage, ksaCurrentMonth, monthOfDate } = require('./salaryLock');

test('current month and the two before it are editable; older months are locked', () => {
  const cur = '2026-12';
  assert.equal(isSalaryMonthLocked('2026-12', cur), false);
  assert.equal(isSalaryMonthLocked('2026-11', cur), false);
  assert.equal(isSalaryMonthLocked('2026-10', cur), false);
  assert.equal(isSalaryMonthLocked('2026-09', cur), true);
  assert.equal(isSalaryMonthLocked('2026-08', cur), true);
  assert.equal(isSalaryMonthLocked('2025-12', cur), true);
  assert.equal(isSalaryMonthLocked('2027-01', cur), false);
});

test('window rolls across a year boundary', () => {
  assert.deepEqual(editableWindow('2027-01'), { earliest: '2026-11', current: '2027-01' });
  assert.deepEqual(editableWindow('2027-02'), { earliest: '2026-12', current: '2027-02' });
  assert.equal(isSalaryMonthLocked('2026-10', '2027-01'), true);
  assert.equal(isSalaryMonthLocked('2026-11', '2027-01'), false);
});

test('invalid month strings are not treated as locked (validated elsewhere)', () => {
  assert.equal(isSalaryMonthLocked(undefined, '2026-12'), false);
  assert.equal(isSalaryMonthLocked('2026-13', '2026-12'), false);
});

test('KSA month switches at midnight Riyadh time, not UTC', () => {
  // 2026-11-30 21:30 UTC = 2026-12-01 00:30 in Riyadh
  assert.equal(ksaCurrentMonth(new Date(Date.UTC(2026, 10, 30, 21, 30))), '2026-12');
  assert.equal(ksaCurrentMonth(new Date(Date.UTC(2026, 10, 30, 20, 30))), '2026-11');
});

test('message names the month and the editable range', () => {
  const msg = salaryLockMessage('2026-09', '2026-12');
  assert.match(msg, /September 2026 salary is permanently locked/);
  assert.match(msg, /October 2026 to December 2026/);
});

test('monthOfDate reads date strings and Date objects', () => {
  assert.equal(monthOfDate('2026-09-15'), '2026-09');
  assert.equal(monthOfDate(new Date(2026, 8, 15)), '2026-09');
  assert.equal(monthOfDate(null), null);
});
