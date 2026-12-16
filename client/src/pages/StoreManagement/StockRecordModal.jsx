import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import axios from '../../api';
import { BRAND_CURRENCY } from '../../branding';
import InvoiceFiles from './InvoiceFiles';
import { formatBranchLabel } from './storeUtils';
import { dateText, dateTimeText } from './stockPeriodText';
import { changeTone, recordTitle, signedQty } from './stockRecordText';
import { fmtMoney, fmtQty, num } from './stockMath';

const money = (v, digits) => `${BRAND_CURRENCY}${fmtMoney(v, digits)}`;

function Facts({ title, rows }) {
  const shown = rows.filter(([, value]) => value !== null && value !== undefined && value !== '' && value !== false);
  if (shown.length === 0) return null;
  return (
    <section className="rec-section">
      {title && <h4>{title}</h4>}
      <dl>{shown.map(([label, value, tone]) => <div key={label}><dt>{label}</dt><dd className={tone || undefined}>{value}</dd></div>)}</dl>
    </section>
  );
}

// One stock movement in full: quantities, dates, user, and the purchase or stock entry behind it.
export default function StockRecordModal({ record: listed, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let gone = false;
    axios.get(`/api/store/inventory/transactions/${listed.id}`)
      .then(res => { if (!gone) setData(res.data); })
      .catch(err => { if (!gone) setError(err.response?.data?.error || 'The details could not be loaded'); });
    return () => { gone = true; };
  }, [listed.id]);

  const r = data?.record || listed;
  const { purchase, count, related = [] } = data || {};
  const received = /RECEIPT|PURCHASE/.test(r.movement_type);
  const qty = (v) => `${fmtQty(v)} ${r.unit}`;

  return (
    <div className="store-modal-overlay store-sheet-overlay" onClick={onClose}>
      <div className="store-modal-dialog store-sheet rec" role="dialog" aria-modal="true" aria-label={recordTitle(r)} onClick={e => e.stopPropagation()}>
        <div className="store-modal-header">
          <div style={{ minWidth: 0 }}>
            <h3 className="store-modal-title">{recordTitle(r)}</h3>
            <div className="pit-sub">{r.item_name} • {formatBranchLabel(r.branch)}</div>
          </div>
          <button type="button" className="store-modal-close" onClick={onClose} title="Close"><X size={18} /></button>
        </div>
        <div className="store-modal-body">
          <div className="rec-flow">
            <div><span>Before</span><strong>{qty(r.stock_before)}</strong></div>
            <div><span>Change</span><strong className={changeTone(r.change)}>{signedQty(r.change)} {r.unit}</strong></div>
            <div><span>After</span><strong>{qty(r.stock_after)}</strong></div>
          </div>
          {num(r.change) !== 0 && num(r.stock_before) === num(r.stock_after) && (
            <p className="pit-sub">The available stock did not move: a later In-Hand count already sets it.</p>
          )}
          <Facts rows={[
            ['Recorded', dateTimeText(r.created_at)],
            ['Stock date', dateText(r.stock_date)],
            ['By', r.performed_by_name || '—'],
            ['Reference', r.reference_id],
            ['Price per unit', received && num(r.unit_price) > 0 && `${money(r.unit_price, 4)} / ${r.unit}`],
            ['Value', received && num(r.total_value) !== 0 && money(r.total_value)],
            ['Note', r.reason]
          ]} />
          {error && <div className="monthly-empty">{error}</div>}
          {!data && !error && <div className="pit-sub">Loading details…</div>}
          {purchase && (
            <>
              <Facts title="Purchase" rows={[
                ['Supplier', purchase.vendor_name],
                ['Purchase #', purchase.purchase_number],
                ['Invoice #', purchase.invoice_number],
                ['Invoice date', dateText(purchase.invoice_date)],
                ['Payment', `${purchase.payment_status} (${purchase.payment_method})`],
                ['Invoice total', money(purchase.total_amount)],
                ['Status', purchase.status === 'Cancelled' && 'Cancelled']
              ]} />
              <InvoiceFiles saved={purchase.attachments} />
            </>
          )}
          {count && (
            <Facts title={`Stock entry of ${dateText(count.entry_date)}, ${count.shift} (as it is now)`} rows={[
              ['Previous', qty(count.previous_stock)],
              ['Received', qty(count.received_stock), num(count.received_stock) > 0 ? 'is-in' : ''],
              ['In Hand', qty(count.in_hand_stock)],
              ['Consumed', qty(count.calculated_consumption), num(count.calculated_consumption) > 0 ? 'is-out' : ''],
              ['Surplus', num(count.surplus_stock) > 0 && qty(count.surplus_stock)]
            ]} />
          )}
          {related.length > 0 && (
            <Facts title="Related changes" rows={related.map(x => [
              `${recordTitle(x)}, ${dateTimeText(x.created_at)}`, `${signedQty(x.change)} ${x.unit} (${x.performed_by_name || '—'})`
            ])} />
          )}
        </div>
      </div>
    </div>
  );
}
