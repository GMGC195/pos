import { formatSaudiDateTime } from './timezone.js';

const money = (value) => {
  const amount = parseFloat(value);
  return Number.isFinite(amount) ? amount : 0;
};

const round2 = (value) => Math.round(value * 100) / 100;

export const getKhataTransactionFillColor = (transactionNumber) =>
  transactionNumber % 2 === 1 ? 'EAF2F8' : 'FFF3E0';

const TRANSACTION_LABELS = {
  CHARGE: 'Khata Charge',
  CREDIT_ORDER: 'Order on Khata',
  PAYMENT: 'Payment',
  PAYMENT_CANCELLED: 'Payment Reversed',
  ORDER_CANCELLED: 'Order Cancelled',
  SETTLEMENT_NOTICE: 'Salary Settlement'
};

const getOrderDetails = (transaction, currency) => {
  const orderId = transaction.linked_order_id ?? transaction.order_id;
  if (orderId === undefined || orderId === null) return [];

  const lines = [
    `Order: ${transaction.slip_number ? `#${transaction.slip_number} ` : ''}(ID: ${orderId})`
  ];
  const orderDate = transaction.linked_order_created_at;
  if (orderDate) lines.push(`Order Date: ${formatSaudiDateTime(orderDate)}`);
  if (transaction.linked_order_reference_id) {
    lines.push(`Reference ID: ${transaction.linked_order_reference_id}`);
  }
  if (transaction.order_type) lines.push(`Order Type: ${transaction.order_type}`);
  if (transaction.order_status) lines.push(`Order Status: ${transaction.order_status}`);

  const items = Array.isArray(transaction.order_items) ? transaction.order_items : [];
  if (items.length > 0) {
    lines.push('Items:');
    items.forEach((item) => {
      const quantity = money(item.qty);
      const unitPrice = money(item.unit_price);
      const lineTotal = item.line_total === undefined || item.line_total === null
        ? round2(quantity * unitPrice)
        : money(item.line_total);
      lines.push(
        `  - ${item.item_name || item.name || 'Item'} | Qty: ${item.qty ?? ''} | Unit Price: ${currency} ${unitPrice.toFixed(2)} | Line Total: ${currency} ${lineTotal.toFixed(2)}`
      );
      if (item.description) lines.push(`    Item Details: ${item.description}`);
    });
  } else {
    lines.push('Items: No item details recorded');
  }

  const orderTotals = [
    transaction.linked_order_subtotal !== null && transaction.linked_order_subtotal !== undefined
      ? `Subtotal: ${currency} ${money(transaction.linked_order_subtotal).toFixed(2)}`
      : '',
    transaction.linked_order_tax !== null && transaction.linked_order_tax !== undefined
      ? `Tax: ${currency} ${money(transaction.linked_order_tax).toFixed(2)}`
      : '',
    transaction.linked_order_discount !== null && transaction.linked_order_discount !== undefined
      ? `Discount: ${currency} ${money(transaction.linked_order_discount).toFixed(2)}`
      : '',
    transaction.linked_order_grand_total !== null && transaction.linked_order_grand_total !== undefined
      ? `Order Total: ${currency} ${money(transaction.linked_order_grand_total).toFixed(2)}`
      : ''
  ].filter(Boolean);
  if (orderTotals.length > 0) lines.push(orderTotals.join(' | '));
  return lines;
};

const formatKhataTransactionEntry = (transaction, index, currency) => {
  const type = TRANSACTION_LABELS[transaction.type] || transaction.type || 'Transaction';
  const classification = transaction.classification && transaction.classification !== 'Regular'
    ? ` (${transaction.classification})`
    : '';
  const lines = [
    `${index + 1}. ${formatSaudiDateTime(transaction.created_at)} | ${type}${classification} | Amount: ${currency} ${Math.abs(money(transaction.amount)).toFixed(2)}`,
    `Description: ${transaction.comments || transaction.description || 'No description recorded'}`
  ];

  if (transaction.payment_method) {
    lines.push(`Payment Method: ${transaction.payment_method}`);
  }

  lines.push(...getOrderDetails(transaction, currency));
  return lines.join('\n');
};

export function formatKhataTransactionHistory(transactions, currency = 'SAR') {
  return transactions
    .map((transaction, index) => formatKhataTransactionEntry(transaction, index, currency))
    .join('\n\n');
}

export function buildKhataTransactionDetailRows(accounts, currency = 'SAR') {
  return accounts.flatMap((account) => {
    const transactions = Array.isArray(account.transactions) ? account.transactions : [];
    return transactions.map((transaction, index) => ({
      accountHolderName: account.account_holder_name || account.name || 'Unknown',
      accountType: account.account_type || 'Customer',
      accountId: account.id,
      transactionNumber: index + 1,
      details: formatKhataTransactionEntry(transaction, index, currency)
    }));
  });
}

export function buildKhataAccountExportRows(accounts, includeTransactionHistory, currency = 'SAR') {
  return accounts.map((account) => {
    const transactions = Array.isArray(account.transactions) ? account.transactions : [];
    const cancelledOrderIds = new Set(
      transactions
        .filter((transaction) =>
          transaction.type === 'ORDER_CANCELLED' &&
          transaction.order_id !== undefined &&
          transaction.order_id !== null
        )
        .map((transaction) => String(transaction.order_id))
    );
    const totalPayments = round2(transactions
      .filter((transaction) => transaction.type === 'PAYMENT')
      .reduce((sum, transaction) => sum + Math.abs(money(transaction.amount)), 0));
    const totalKhataAmount = round2(transactions
      .filter((transaction) =>
        transaction.type === 'CHARGE' ||
        (transaction.type === 'CREDIT_ORDER' &&
          !(transaction.order_id !== undefined &&
            transaction.order_id !== null &&
            cancelledOrderIds.has(String(transaction.order_id))))
      )
      .reduce((sum, transaction) => sum + Math.abs(money(transaction.amount)), 0));
    const row = [
      account.account_holder_name || account.name || 'Unknown',
      account.account_type || 'Customer',
      account.id,
      totalPayments,
      transactions.length,
      totalKhataAmount,
      money(account.balance)
    ];
    if (includeTransactionHistory) {
      row.push(formatKhataTransactionHistory(transactions, currency));
    }
    return row;
  });
}
