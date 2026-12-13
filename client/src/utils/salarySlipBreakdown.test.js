import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SALARY_SLIP_LAYOUT_CSS,
  buildAttendanceSummaryHtml,
  buildCarryForwardSummaryHtml,
  buildKhataDetailsHtml,
  getSalarySlipExtras
} from './salarySlipBreakdown.js';

test('uses the salary-period Khata transaction and suppresses Khata for unlinked employees', () => {
  const linkedExtras = getSalarySlipExtras({
    slip: {
      is_khata_registered: true,
      khata_transaction_deduction: 125.5,
      khata_deduction: 140,
      this_month_khata: 300,
      prev_month_remaining_khata: 25,
      khata_balance: 400,
      khata_account_balance: 75,
      khata_transactions: [{
        created_at: '2026-11-12T08:43:00.000Z',
        type: 'PAYMENT',
        classification: 'Salary Deduction',
        amount: 125.5
      }]
    }
  });
  const unlinkedExtras = getSalarySlipExtras({
    slip: {
      is_khata_registered: false,
      khata_deduction: 90
    }
  });
  const transactionLinkedExtras = getSalarySlipExtras({
    slip: {
      is_khata_registered: false,
      khata_transaction_deduction: -45.25,
      khata_deduction: 90
    }
  });
  const transactionHistoryLinkedExtras = getSalarySlipExtras({
    slip: {
      is_khata_registered: false,
      khata_transactions: [{ type: 'CHARGE', amount: 25 }]
    }
  });
  const linkedWithoutTransactionExtras = getSalarySlipExtras({
    slip: {
      is_khata_registered: true,
      khata_transaction_deduction: 0,
      khata_deduction: 90
    }
  });

  assert.equal(linkedExtras.khataDeduction, 125.5);
  const khataDetails = buildKhataDetailsHtml(linkedExtras);
  assert.match(khataDetails, /Total Khata Deduction:/);
  assert.match(khataDetails, /-SAR 125\.50/);
  assert.doesNotMatch(khataDetails, /This Month Net Activity:|Previous Khata Balance:|Current Khata Balance:|KHATA TRANSACTIONS/);
  assert.equal((khataDetails.match(/class="row"/g) || []).length, 1);
  assert.equal(unlinkedExtras.isKhataLinked, false);
  assert.equal(buildKhataDetailsHtml(unlinkedExtras), '');
  assert.equal(transactionLinkedExtras.isKhataLinked, true);
  assert.match(buildKhataDetailsHtml(transactionLinkedExtras), /Total Khata Deduction:<\/span>\s*<span[^>]*>-SAR 45\.25/);
  assert.equal(transactionHistoryLinkedExtras.isKhataLinked, true);
  assert.equal(linkedWithoutTransactionExtras.khataDeduction, 90);
  const linkedWithoutTransactions = buildKhataDetailsHtml(linkedWithoutTransactionExtras);
  assert.match(linkedWithoutTransactions, /Total Khata Deduction:/);
  assert.match(linkedWithoutTransactions, /-SAR 90\.00/);
});

test('shows carry-forward and remaining payable values in the slip summary', () => {
  const extras = getSalarySlipExtras({
    slip: {
      last_month_balance: 85,
      carried_forward_to_next: 35
    },
    netSalary: 700,
    totalPaid: 600
  });
  const summary = buildCarryForwardSummaryHtml(extras);

  assert.equal(extras.previousCarryForward, 85);
  assert.match(summary, /Remaining Payable:/);
  // 700 net - 600 paid - 35 carried to next month = 65 still remaining here.
  assert.equal(extras.remainingPayable, 65);
  assert.match(summary, /SAR 65\.00/);
  assert.match(summary, /Carried Forward to Next Month:/);
  assert.match(summary, /SAR 35\.00/);
});

test('prints full attendance status names in a readable two-line grid', () => {
  const summary = buildAttendanceSummaryHtml({
    presents: 22,
    absents: 1,
    leaves: 2,
    holidays: 1,
    overtime: 3,
    late: 4
  });

  for (const label of ['Present: 22', 'Absent: 1', 'Leave: 2', 'Holiday: 1', 'Only OT Days: 3', 'Late: 4']) {
    assert.ok(summary.includes(label), `Expected attendance summary to include ${label}`);
  }
  assert.doesNotMatch(summary, /\b(?:P|A|L|H|OOT):/);
  assert.equal((summary.match(/attendance-summary-item/g) || []).length, 6);
  assert.match(SALARY_SLIP_LAYOUT_CSS, /grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
});

test('uses full 80 mm width, larger text, and no horizontal content margins', () => {
  const printMediaStart = SALARY_SLIP_LAYOUT_CSS.indexOf('@media print');
  assert.match(SALARY_SLIP_LAYOUT_CSS, /width: 80mm/);
  assert.match(SALARY_SLIP_LAYOUT_CSS, /font-size: 13px/);
  assert.ok(printMediaStart > SALARY_SLIP_LAYOUT_CSS.indexOf('.salary-slip [style*="font-size"]'));
  assert.match(SALARY_SLIP_LAYOUT_CSS, /padding-right: 0 !important/);
  assert.match(SALARY_SLIP_LAYOUT_CSS, /margin: 0 !important/);
  assert.match(SALARY_SLIP_LAYOUT_CSS, /break-inside: avoid-page/);
  assert.doesNotMatch(SALARY_SLIP_LAYOUT_CSS, /A4|fit-compact|fit-condensed|max-height|transform:\s*scale/);
});

test('leaves page height to the browser and printer so long slips can continue', () => {
  assert.match(SALARY_SLIP_LAYOUT_CSS, /@page\s*\{\s*margin: 2mm 0;/);
  assert.doesNotMatch(SALARY_SLIP_LAYOUT_CSS, /@page\s*\{[^}]*size:/);
  assert.doesNotMatch(SALARY_SLIP_LAYOUT_CSS, /max-height\s*:/);
});

test('a negative Khata deduction is shown as credit added to the salary', () => {
  const extras = getSalarySlipExtras({
    slip: { is_khata_registered: true, khata_deduction: -5, khata_transaction_deduction: 5 },
    netSalary: 1005,
    totalPaid: 0
  });
  assert.equal(extras.khataDeduction, -5);
  const html = buildKhataDetailsHtml(extras);
  assert.match(html, /Khata Credit \(added to salary\):<\/span>\s*<span[^>]*>\+SAR 5\.00/);
  assert.doesNotMatch(html, /Total Khata Deduction/);
});
