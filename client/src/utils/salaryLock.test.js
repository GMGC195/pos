import test from 'node:test';
import assert from 'node:assert/strict';
import { isSalaryMonthLocked, earliestEditableMonth, salaryLockMessage } from './salaryLock.js';

test('client lock window matches the server rule', () => {
  assert.equal(isSalaryMonthLocked('2026-12', '2026-12'), false);
  assert.equal(isSalaryMonthLocked('2026-11', '2026-12'), false);
  assert.equal(isSalaryMonthLocked('2026-10', '2026-12'), false);
  assert.equal(isSalaryMonthLocked('2026-09', '2026-12'), true);
  assert.equal(earliestEditableMonth('2027-01'), '2026-11');
  assert.match(salaryLockMessage('2026-09', '2026-12'), /September 2026 salary is permanently locked/);
});
