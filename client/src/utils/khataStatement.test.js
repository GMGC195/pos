import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildKhataStatementHtml,
  calculateKhataStatementTotals
} from './khataStatement.js';

const transactions = [
  {
    id: 1,
    created_at: '2026-11-02T08:00:00.000Z',
    type: 'CHARGE',
    amount: 100,
    comments: 'Credit order',
    order_id: 48,
    linked_order_id: 48,
    linked_order_created_at: '2026-11-02T07:30:00.000Z',
    linked_order_reference_id: 'web-order-48',
    linked_order_subtotal: 90,
    linked_order_tax: 10,
    linked_order_discount: 0,
    linked_order_grand_total: 100,
    order_type: 'Takeaway',
    order_status: 'Completed',
    slip_number: 'S-48',
    order_items: [{ qty: 2, item_name: 'Lunch', unit_price: 50, line_total: 100 }],
    running_balance: 150
  },
  {
    id: 2,
    created_at: '2026-11-12T08:00:00.000Z',
    type: 'PAYMENT',
    amount: 25,
    payment_method: 'Cash',
    order_id: 48,
    linked_order_id: 48,
    classification: 'Salary Deduction',
    comments: 'Deducted <from salary>',
    running_balance: 125
  },
  {
    id: 3,
    created_at: '2026-11-14T08:00:00.000Z',
    type: 'PAYMENT_CANCELLED',
    amount: 5,
    comments: 'Payment reversed',
    running_balance: 130
  },
  {
    id: 4,
    created_at: '2026-11-18T08:00:00.000Z',
    type: 'ORDER_CANCELLED',
    amount: 3,
    comments: 'Order cancelled',
    running_balance: 127
  },
  {
    id: 5,
    created_at: '2026-11-20T08:00:00.000Z',
    type: 'SETTLEMENT_NOTICE',
    amount: 20,
    classification: 'Settlement History',
    comments: 'Informational payroll record',
    running_balance: 127
  },
  {
    id: 6,
    created_at: '2026-11-25T08:00:00.000Z',
    type: 'CREDIT_ORDER',
    amount: 40,
    order_id: 49,
    linked_order_id: 49,
    linked_order_created_at: '2026-11-25T07:30:00.000Z',
    linked_order_reference_id: 'web-order-49',
    linked_order_subtotal: 40,
    linked_order_tax: 0,
    linked_order_discount: 0,
    linked_order_grand_total: 40,
    order_type: 'Dine In',
    order_status: 'Completed',
    slip_number: 'S-49',
    order_items: [{ qty: 1, item_name: 'Dinner', unit_price: 40, line_total: 40 }],
    running_balance: 167
  }
];

test('calculates monthly Khata activity from transaction types and retains live balance', () => {
  assert.deepEqual(
    calculateKhataStatementTotals(transactions, 50, 140),
    {
      totalAdditions: 145,
      totalDeductions: 28,
      periodActivity: 117,
      periodClosingBalance: 167,
      totalOutstanding: 140
    }
  );
});

test('prints readable 80 mm employee details and every transaction activity', () => {
  const html = buildKhataStatementHtml({
    employee: {
      name: 'Employee <One>',
      employee_id: 'EMP-01',
      khata_account_name: 'Employee Account'
    },
    monthLabel: 'November 2026',
    transactions,
    openingBalance: 50,
    liveBalance: 140
  });

  assert.equal((html.match(/class="transaction-row"/g) || []).length, transactions.length);
  assert.match(html, /Employee &lt;One&gt;/);
  assert.match(html, /Employee Name:<\/strong> Employee &lt;One&gt;<\/span>\s*<span class="employee-separator">\/<\/span>\s*<span><strong>Employee ID:<\/strong> EMP-01/);
  assert.match(html, /November 2026/);
  assert.doesNotMatch(html, /Khata Account Name|Khata Account ID/);
  assert.match(html, /Salary Deduction/);
  assert.match(html, /Deducted &lt;from salary&gt;/);
  assert.match(html, /Payment Method:<\/strong> Cash/);
  assert.match(html, /Payment - Salary Deduction/);
  assert.match(html, /Order on Khata/);
  assert.match(html, /Amount:<\/span> <strong>SAR 25\.00/);
  assert.doesNotMatch(html, /Balance Effect|Running Balance/);
  assert.equal((html.match(/class="order-details"/g) || []).length, 2);
  assert.equal((html.match(/class="order-reference"/g) || []).length, 1);
  assert.match(html, /Order ID:<\/strong> 48/);
  assert.match(html, /Order Number:<\/strong> S-48/);
  assert.match(html, /Order Date:<\/strong>/);
  assert.match(html, /Reference ID:<\/strong> web-order-48/);
  assert.match(html, /class="order-item-name">Lunch/);
  assert.match(html, /Qty: 2 \| Unit Price: SAR 50\.00/);
  assert.match(html, /Line Total: SAR 100\.00/);
  assert.match(html, /Order Total: SAR 100\.00/);
  assert.match(html, /Order ID:<\/strong> 49/);
  assert.match(html, /Total Additions/);
  assert.match(html, /Total Deductions \/ Payments/);
  assert.match(html, /Total Outstanding \(Live Account\).*SAR 140\.00/s);
  assert.match(html, /@page \{ size: 80mm auto; margin: 0/);
  assert.match(html, /html, body \{ width: 80mm; max-width: 80mm; margin: 0; padding: 0; \}/);
  assert.match(html, /\.statement \{ width: 80mm; padding: 3mm/);
  assert.match(html, /font-family: Arial, Helvetica, sans-serif;/);
  assert.match(html, /font-weight: 600;/);
  assert.match(html, /class="employee-line"/);
  assert.match(html, /max-height: none/);
  assert.match(html, /overflow: visible/);
  assert.doesNotMatch(html, /210mm|297mm|overflow:\s*hidden/);
});

test('keeps every transaction in a long 80 mm statement without height clipping', () => {
  const manyTransactions = Array.from({ length: 125 }, (_, index) => ({
    id: index + 1,
    created_at: `2026-11-${String((index % 28) + 1).padStart(2, '0')}T08:00:00.000Z`,
    type: 'PAYMENT',
    amount: 1,
    payment_method: 'Cash',
    comments: `Long statement activity ${index + 1}`
  }));
  const html = buildKhataStatementHtml({
    employee: { name: 'Employee', employee_id: 'EMP-01' },
    monthLabel: 'November 2026',
    transactions: manyTransactions,
    openingBalance: 0,
    liveBalance: 0
  });

  assert.equal((html.match(/class="transaction-row"/g) || []).length, manyTransactions.length);
  assert.match(html, /Long statement activity 125/);
  assert.match(html, /height: auto/);
  assert.match(html, /overflow: visible/);
  assert.doesNotMatch(html, /overflow:\s*hidden|[;{]\s*height:\s*\d+(?:px|mm)/);
});
