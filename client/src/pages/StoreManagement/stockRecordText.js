import { fmtQty, num } from './stockMath';

// Wording and colours of one stock movement (store_stock_history row), shared by every list.
const TYPE_LABEL = {
  PURCHASE_RECEIPT: 'Receiving (purchase)', STOCK_RECEIPT: 'Receiving (stock added)', MANUAL_RECEIPT: 'Receiving (stock entry)',
  PURCHASE_EDIT: 'Purchase edited', STOCK_RECEIPT_EDIT: 'Receiving edited', MANUAL_RECEIPT_EDIT: 'Receiving edited',
  PURCHASE_DELETED: 'Purchase deleted', STOCK_RECEIPT_DELETED: 'Receiving deleted', MANUAL_RECEIPT_DELETED: 'Receiving deleted',
  SHIFT_CONSUMPTION: 'Consumption', STOCK_COUNT_EDIT: 'In-Hand count edited', STOCK_COUNT_DELETED: 'In-Hand count deleted',
  STOCK_COUNT_RECALC: 'Consumption recalculated', MANUAL_ADJUSTMENT: 'Manual adjustment'
};

export const recordTitle = (r) => {
  if (r.movement_type === 'STOCK_COUNT') {
    if (num(r.change) < 0) return 'Consumption';
    return num(r.change) > 0 ? 'In-Hand adjustment' : 'In-Hand count';
  }
  return TYPE_LABEL[r.movement_type] || r.movement_type.replace(/_/g, ' ').toLowerCase();
};

export const signedQty = (v) => `${num(v) > 0 ? '+' : ''}${fmtQty(v)}`;
export const changeTone = (v) => (num(v) > 0 ? 'is-in' : (num(v) < 0 ? 'is-out' : ''));

/** The stock date differs from the day it was typed in. */
export const isBackdated = (r) => r.stock_date !== new Date(r.created_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Riyadh' });
