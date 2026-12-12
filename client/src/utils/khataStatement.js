import { formatSaudiDateTime } from './timezone.js';

const money = (value) => {
  const amount = parseFloat(value);
  return Number.isFinite(amount) ? amount : 0;
};

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}[char]));

const ADDITION_TYPES = new Set(['CHARGE', 'CREDIT_ORDER', 'PAYMENT_CANCELLED']);
const DEDUCTION_TYPES = new Set(['PAYMENT', 'ORDER_CANCELLED']);
const TRANSACTION_LABELS = {
  CHARGE: 'Khata Charge',
  CREDIT_ORDER: 'Order on Khata',
  PAYMENT: 'Payment',
  PAYMENT_CANCELLED: 'Payment Reversed',
  ORDER_CANCELLED: 'Order Cancelled',
  SETTLEMENT_NOTICE: 'Salary Settlement'
};

export function calculateKhataStatementTotals(transactions, openingBalance, liveBalance) {
  const additions = transactions.reduce((sum, transaction) =>
    sum + (ADDITION_TYPES.has(transaction.type) ? Math.abs(money(transaction.amount)) : 0), 0);
  const deductions = transactions.reduce((sum, transaction) =>
    sum + (DEDUCTION_TYPES.has(transaction.type) ? Math.abs(money(transaction.amount)) : 0), 0);
  const activity = Math.round((additions - deductions) * 100) / 100;
  const opening = money(openingBalance);

  return {
    totalAdditions: Math.round(additions * 100) / 100,
    totalDeductions: Math.round(deductions * 100) / 100,
    periodActivity: activity,
    periodClosingBalance: Math.round((opening + activity) * 100) / 100,
    totalOutstanding: money(liveBalance)
  };
}

export function buildKhataStatementHtml({
  employee,
  monthLabel,
  transactions,
  openingBalance,
  liveBalance,
  currency = 'SAR'
}) {
  const totals = calculateKhataStatementTotals(transactions, openingBalance, liveBalance);
  const employeeName = employee.name || employee.employee_name || 'Employee';
  const employeeCode = employee.employee_code || employee.employee_id || employee.id || 'N/A';
  const printedOrderTransactions = new Map();
  const orderedTransactions = [...transactions].sort((a, b) => {
    const timeDifference = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
    return timeDifference || Number(a.id || 0) - Number(b.id || 0);
  });
  const transactionRows = orderedTransactions.map((transaction) => {
    const amount = Math.abs(money(transaction.amount));
    const typeLabel = [
      TRANSACTION_LABELS[transaction.type] || transaction.type,
      transaction.classification && transaction.classification !== 'Regular' ? transaction.classification : ''
    ].filter(Boolean).join(' - ');
    const reference = transaction.order_id
      ? `Order #${transaction.slip_number || transaction.order_id}`
      : `TX-${transaction.id}`;
    const description = [
      transaction.comments || transaction.description || '',
      transaction.order_id ? reference : ''
    ].filter(Boolean).join(' | ');
    const isPayment = transaction.type === 'PAYMENT' || transaction.type === 'PAYMENT_CANCELLED';
    const linkedOrder = transaction.linked_order_id ? {
      id: transaction.linked_order_id,
      slip_number: transaction.slip_number,
      created_at: transaction.linked_order_created_at,
      reference_id: transaction.linked_order_reference_id,
      subtotal: transaction.linked_order_subtotal,
      tax: transaction.linked_order_tax,
      discount: transaction.linked_order_discount,
      grand_total: transaction.linked_order_grand_total,
      order_type: transaction.order_type,
      status: transaction.order_status,
      items: transaction.order_items
    } : null;
    const linkedOrders = Array.isArray(transaction.related_orders) && transaction.related_orders.length > 0
      ? transaction.related_orders
      : (linkedOrder ? [linkedOrder] : []);
    const orderRows = linkedOrders.map((order) => {
      const orderId = order.id ?? order.order_id ?? order.linked_order_id;
      if (orderId === undefined || orderId === null) return '';
      const orderKey = String(orderId);
      if (printedOrderTransactions.has(orderKey)) {
        return `<div class="order-reference">
          Order #${escapeHtml(order.slip_number || orderId)} details are listed with transaction
          #${escapeHtml(printedOrderTransactions.get(orderKey))}.
        </div>`;
      }
      printedOrderTransactions.set(orderKey, transaction.id);

      const items = Array.isArray(order.items)
        ? order.items
        : (Array.isArray(order.order_items) ? order.order_items : []);
      const itemRows = items.map((item) => {
        const quantity = money(item.qty);
        const unitPrice = money(item.unit_price);
        const lineTotal = item.line_total === undefined || item.line_total === null
          ? Math.round(quantity * unitPrice * 100) / 100
          : money(item.line_total);
        return `<div class="order-item">
          <div class="order-item-name">${escapeHtml(item.item_name || item.name || 'Item')}</div>
          <div class="order-item-pricing">Qty: ${escapeHtml(item.qty ?? '')} | Unit Price: ${currency} ${unitPrice.toFixed(2)}</div>
          <div class="order-item-total">Line Total: ${currency} ${lineTotal.toFixed(2)}</div>
        </div>`;
      }).join('');
      const orderDate = order.created_at || order.linked_order_created_at || transaction.created_at;
      const orderSlipNumber = order.slip_number || order.linked_order_slip_number;
      const referenceId = order.reference_id || order.client_order_id || order.linked_order_reference_id;
      const subtotal = order.subtotal ?? order.linked_order_subtotal;
      const tax = order.tax ?? order.linked_order_tax;
      const discount = order.discount ?? order.linked_order_discount;
      const grandTotal = order.grand_total ?? order.linked_order_grand_total;
      const orderDetails = [
        `<strong>Order ID:</strong> ${escapeHtml(orderId)}`,
        orderSlipNumber ? `<strong>Order Number:</strong> ${escapeHtml(orderSlipNumber)}` : '',
        `<strong>Order Date:</strong> ${escapeHtml(formatSaudiDateTime(orderDate))}`,
        referenceId ? `<strong>Reference ID:</strong> ${escapeHtml(referenceId)}` : '',
        order.order_type ? `<strong>Order Type:</strong> ${escapeHtml(order.order_type)}` : '',
        order.status || order.order_status ? `<strong>Status:</strong> ${escapeHtml(order.status || order.order_status)}` : ''
      ].filter(Boolean).join(' <span class="separator">|</span> ');
      const totals = [
        subtotal !== undefined && subtotal !== null ? `Subtotal: ${currency} ${money(subtotal).toFixed(2)}` : '',
        tax !== undefined && tax !== null ? `Tax: ${currency} ${money(tax).toFixed(2)}` : '',
        discount !== undefined && discount !== null ? `Discount: ${currency} ${money(discount).toFixed(2)}` : '',
        grandTotal !== undefined && grandTotal !== null ? `Order Total: ${currency} ${money(grandTotal).toFixed(2)}` : ''
      ].filter(Boolean).join(' | ');

      return `<section class="order-details">
        <div class="order-heading">Linked Order Details</div>
        <div class="order-meta">${orderDetails}</div>
        ${items.length > 0 ? `<div class="order-items">${itemRows}</div>` : '<div class="order-meta">No item details recorded for this order.</div>'}
        <div class="order-total">${escapeHtml(totals)}</div>
      </section>`;
    }).join('');

    return `<article class="transaction-row">
      <div class="transaction-heading">
        <div><strong>${escapeHtml(typeLabel || 'Transaction')}</strong><time>${escapeHtml(formatSaudiDateTime(transaction.created_at))}</time></div>
        <div class="transaction-amount"><span>Amount:</span> <strong>${currency} ${amount.toFixed(2)}</strong></div>
      </div>
      <div class="transaction-description">${escapeHtml(description)}</div>
      ${isPayment && transaction.payment_method
        ? `<div class="payment-method"><strong>Payment Method:</strong> ${escapeHtml(transaction.payment_method)}</div>`
        : ''}
      ${orderRows}
    </article>`;
  }).join('');

  return `<!doctype html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <title>Khata Account Statement - ${escapeHtml(employeeName)}</title>
      <style>
        @page { size: 80mm auto; margin: 0; }
        * { box-sizing: border-box; color: #000 !important; }
        html, body { width: 80mm; max-width: 80mm; margin: 0; padding: 0; }
        body {
          color: #000;
          font-family: Arial, Helvetica, sans-serif;
          font-size: 12px;
          font-weight: 600;
          line-height: 1.35;
          background: #fff;
          -webkit-font-smoothing: antialiased;
          -moz-osx-font-smoothing: grayscale;
          text-rendering: optimizeLegibility;
        }
        .statement { width: 80mm; padding: 3mm 3mm 4mm; }
        h1 { margin: 0; font-size: 16px; }
        h2 { margin: 11px 0 5px; font-size: 13px; }
        .subtitle { color: #000; font-size: 11px; font-weight: 700; }
        .header { display: flex; align-items: baseline; justify-content: space-between; gap: 5px; border-bottom: 2px solid #000; padding-bottom: 6px; }
        .employee-line { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px; margin: 8px 0; padding: 5px 6px; border: 1.5px solid #000; font-size: 12px; font-weight: 700; }
        .employee-line strong { margin-right: 2px; }
        .employee-separator { font-weight: 700; }
        .summary { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; }
        .summary-item { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: 5px; min-width: 0; padding: 4px 0; border-bottom: 1px dashed #000; }
        .label { display: block; color: #000; font-size: 11px; font-weight: 700; text-transform: uppercase; overflow-wrap: anywhere; }
        .value { display: block; margin-top: 0; font-size: 13px; font-weight: 800; text-align: right; overflow-wrap: anywhere; }
        .transaction-row { padding: 7px 0; border-top: 1px dashed #000; }
        .transaction-heading { display: grid; grid-template-columns: minmax(0, 1fr); gap: 3px; }
        .transaction-heading > div:first-child { display: flex; flex-wrap: wrap; align-items: baseline; gap: 3px 6px; min-width: 0; }
        .transaction-heading time { color: #000; font-size: 11px; font-weight: 600; }
        .transaction-amount { text-align: left; }
        .transaction-description, .payment-method { margin-top: 3px; overflow-wrap: anywhere; }
        .order-details { margin-top: 5px; padding: 6px; border: 1px solid #000; }
        .order-heading { font-weight: 700; font-size: 12px; margin-bottom: 3px; }
        .order-meta { color: #000; line-height: 1.4; overflow-wrap: anywhere; }
        .separator { padding: 0 2px; }
        .order-items { margin: 5px 0 3px; }
        .order-item { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1px; padding: 4px 0; border-top: 1px dotted #000; }
        .order-item-name { font-weight: 700; overflow-wrap: anywhere; }
        .order-item-pricing { color: #000; font-size: 11px; font-weight: 600; overflow-wrap: anywhere; }
        .order-item-total { font-weight: 700; overflow-wrap: anywhere; }
        .order-total { margin-top: 4px; font-weight: 700; overflow-wrap: anywhere; }
        .order-reference { margin-top: 4px; font-size: 11px; font-style: italic; }
        .empty { padding: 10px 0; text-align: center; border-top: 1px dashed #000; }
        @media print {
          html, body, .statement {
            width: 80mm;
            max-width: 80mm;
            height: auto;
            min-height: 0;
            max-height: none;
            overflow: visible;
          }
          .transaction-row, .order-details { break-inside: auto; page-break-inside: auto; }
          body {
            color: #000;
            font-weight: 600;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
        }
      </style>
    </head>
    <body>
      <main class="statement">
        <header class="header">
          <h1>Khata Account Statement</h1>
          <div class="subtitle">${escapeHtml(monthLabel)}</div>
        </header>
        <section class="employee-line">
          <span><strong>Employee Name:</strong> ${escapeHtml(employeeName)}</span>
          <span class="employee-separator">/</span>
          <span><strong>Employee ID:</strong> ${escapeHtml(employeeCode)}</span>
        </section>
        <h2>Account Summary</h2>
        <section class="summary">
          <div class="summary-item"><span class="label">Previous Khata Balance</span><span class="value">${currency} ${money(openingBalance).toFixed(2)}</span></div>
          <div class="summary-item"><span class="label">This Month's Khata Activity</span><span class="value">${totals.periodActivity < 0 ? '-' : ''}${currency} ${Math.abs(totals.periodActivity).toFixed(2)}</span></div>
          <div class="summary-item"><span class="label">Total Additions</span><span class="value">${currency} ${totals.totalAdditions.toFixed(2)}</span></div>
          <div class="summary-item"><span class="label">Total Deductions / Payments</span><span class="value">${currency} ${totals.totalDeductions.toFixed(2)}</span></div>
          <div class="summary-item"><span class="label">Current Khata Balance (Period Close)</span><span class="value">${currency} ${totals.periodClosingBalance.toFixed(2)}</span></div>
          <div class="summary-item"><span class="label">Total Outstanding (Live Account)</span><span class="value">${currency} ${totals.totalOutstanding.toFixed(2)}</span></div>
        </section>
        <h2>Transactions - ${escapeHtml(monthLabel)}</h2>
        ${transactions.length > 0 ? transactionRows : '<div class="empty">No transactions recorded for this period.</div>'}
      </main>
    </body>
    </html>`;
}
