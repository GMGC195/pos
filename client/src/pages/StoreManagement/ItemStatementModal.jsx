import React, { useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { BRAND_CURRENCY } from '../../branding';
import StockRecordModal from './StockRecordModal';
import { formatBranchLabel } from './storeUtils';
import { dateText, dateTimeText } from './stockPeriodText';
import { changeTone, isBackdated, recordTitle, signedQty } from './stockRecordText';
import { fmtMoney, fmtQty, num } from './stockMath';
import StockPeriodSummary from './StockPeriodSummary';
import useStockPeriod from './useStockPeriod';
import useStockSync from './useStockSync';

const monthText = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthBefore = (m) => {
  const d = new Date(`${m}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};

const NO_ROWS = [];

// One item: its figures (Total / Today / Weekly / Monthly / Custom) and every movement behind
// them. item: { item_id, store_id, item_name, primary_unit, store_branch }. A record opens its details.
export default function ItemStatementModal({ item, onClose }) {
  const stock = useStockPeriod({
    url: `/api/store/inventory/${item.item_id}/ledger`, params: { store_id: item.store_id }, initialPeriod: 'month'
  });
  const [record, setRecord] = useState(null);
  useStockSync(stock.reload);

  const data = stock.current;
  const known = stock.latest; // the item and its months stay on screen while a period loads
  const current = known?.current_month;
  const last = current && monthBefore(current);
  const shown = stock.date.slice(0, 7);
  const older = (known?.months || []).filter(m => m < last);
  const inOlder = !!last && shown < last;
  const setMonth = (m) => stock.pickDate(`${m}-01`);
  const monthPicker = (
    <div className="ih-months" role="group" aria-label="Month">
      <button type="button" aria-pressed={!!current && shown === current} disabled={!current} onClick={() => setMonth(current)}>Current Month</button>
      <button type="button" aria-pressed={!!last && shown === last} disabled={!last} onClick={() => setMonth(last)}>Last Month</button>
      <select
        aria-label="Previous Months" className={inOlder ? 'is-on' : ''} disabled={older.length === 0}
        value={inOlder ? shown : ''} onChange={e => e.target.value && setMonth(e.target.value)}
      >
        <option value="">Previous Months</option>
        {older.map(m => <option key={m} value={m}>{monthText(m)}</option>)}
      </select>
    </div>
  );
  const unit = known?.item.primary_unit || item.primary_unit;
  const where = (r) => [r.reference_id, isBackdated(r) && `for ${dateText(r.stock_date)}`].filter(Boolean).join(' • ');

  let body;
  if (stock.error) body = null; // shown by the summary
  else if (!data) body = <div className="monthly-empty">Loading…</div>;
  else if (data.rows.length === 0) body = <div className="monthly-empty">No stock movements in this period.</div>;
  else {
    body = (
      <>
        <div className="monthly-table-wrap">
          <table className="monthly-table ih-table">
            <thead>
              <tr>
                <th style={{ textAlign: 'left' }}>Date &amp; Time</th>
                <th style={{ textAlign: 'left' }}>Record</th>
                <th>Quantity</th>
                <th>Stock After</th>
                <th style={{ textAlign: 'left' }}>User</th>
                <th aria-label="Open"></th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map(r => (
                <tr key={r.id} className="pit-row" onClick={() => setRecord(r)}>
                  <td style={{ textAlign: 'left', whiteSpace: 'nowrap' }}>{dateTimeText(r.created_at)}</td>
                  <td style={{ textAlign: 'left' }}>
                    <button type="button" className="pit-name" onClick={(e) => { e.stopPropagation(); setRecord(r); }}>{recordTitle(r)}</button>
                    <div className="pit-sub">{where(r)}</div>
                  </td>
                  <td className={changeTone(r.change)}><strong>{signedQty(r.change)}</strong></td>
                  <td>{fmtQty(r.stock_after)}</td>
                  <td style={{ textAlign: 'left' }}>{r.performed_by_name || '—'}</td>
                  <td><ChevronRight size={16} aria-hidden="true" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="monthly-cards">
          {data.rows.map(r => (
            <button type="button" key={r.id} className="monthly-card pit-card ih-card" onClick={() => setRecord(r)}>
              <span className="ih-card-main">
                <strong>{recordTitle(r)}</strong>
                <span className="pit-sub">{dateTimeText(r.created_at)} • {r.performed_by_name || '—'}</span>
                <span className="pit-sub">{where(r)}</span>
              </span>
              <span className="ih-card-qty">
                <strong className={changeTone(r.change)}>{signedQty(r.change)} {unit}</strong>
                <span className="pit-sub">After: {fmtQty(r.stock_after)}</span>
              </span>
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          ))}
        </div>
      </>
    );
  }

  return (
    <>
      <div className="store-modal-overlay" onClick={onClose}>
        <div className="store-modal-dialog store-modal-dialog-lg" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Stock history of ${item.item_name}`}>
          <div className="store-modal-header">
            <div style={{ minWidth: 0 }}>
              <h3 className="store-modal-title">{item.item_name}</h3>
              <div className="pit-sub">
                {[formatBranchLabel(item.store_branch), `Unit: ${unit}`,
                  num(known?.item.last_purchase_price) > 0 && `Cost price: ${BRAND_CURRENCY}${fmtMoney(known.item.last_purchase_price, 4)}`].filter(Boolean).join(' • ')}
              </div>
            </div>
            <button type="button" className="store-modal-close" onClick={onClose} title="Close"><X size={18} /></button>
          </div>
          <div className="store-modal-body" style={{ padding: 0 }}>
            <StockPeriodSummary stock={stock} rows={data?.summary ? [data.summary] : NO_ROWS} monthPicker={monthPicker} />
            {body}
            {data?.has_more && <div className="monthly-empty">Only the newest {data.rows.length} records are shown. Choose a shorter period for the others.</div>}
          </div>
        </div>
      </div>
      {record && <StockRecordModal record={record} onClose={() => setRecord(null)} />}
    </>
  );
}
