import React, { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import ItemStatementModal from './ItemStatementModal';
import { OPENING_LABEL, openingOf } from './stockPeriodText';
import { fmtQty, num } from './stockMath';

// Every item of the branch with its figures in the chosen period. An item opens its full
// statistics and history.
export default function PeriodItemsTable({ stock, matches }) {
  const [openItem, setOpenItem] = useState(null);
  const { current, isTotal, isPast, period } = stock;
  if (stock.error) return null;
  const rows = (current?.rows || []).filter(matches);
  const lastLabel = isPast ? 'Closing' : 'Available';
  // Counted above the stock, or corrected by hand: shown so that the line still adds up
  const adjustment = (r) => (num(r.adjustment) !== 0
    ? <div className="pit-note">{num(r.adjustment) > 0 ? '+' : ''}{fmtQty(r.adjustment)} adjustment</div> : null);

  let body;
  if (!current) body = <div className="monthly-empty">Loading items…</div>;
  else if (rows.length === 0) body = <div className="monthly-empty">No items match.</div>;
  else {
    body = (
      <>
        <div className="monthly-table-wrap">
          <table className="monthly-table pit-table">
            <thead>
              <tr>
                <th style={{ textAlign: 'left' }}>Item</th>
                <th>{OPENING_LABEL[period]}</th>
                <th>{isTotal ? 'Total Received' : 'Received'}</th>
                <th>Consumed</th>
                <th>{lastLabel}</th>
                <th style={{ textAlign: 'left' }}>Unit</th>
                <th aria-label="Open"></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.item_id} className="pit-row" onClick={() => setOpenItem(r)}>
                  <td style={{ textAlign: 'left' }}>
                    <button type="button" className="pit-name" onClick={(e) => { e.stopPropagation(); setOpenItem(r); }}>{r.item_name}</button>
                    <div className="pit-sub">{[r.item_code, r.category_name].filter(Boolean).join(' • ')}</div>
                  </td>
                  <td>{fmtQty(openingOf(r, isTotal))}</td>
                  <td className={num(r.purchased) > 0 ? 'is-in' : ''}>{fmtQty(r.purchased)}</td>
                  <td className={num(r.consumed) > 0 ? 'is-out' : ''}>{fmtQty(r.consumed)}</td>
                  <td><strong>{fmtQty(r.remaining)}</strong>{adjustment(r)}</td>
                  <td style={{ textAlign: 'left' }}>{r.primary_unit}</td>
                  <td><ChevronRight size={16} aria-hidden="true" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="monthly-cards">
          {rows.map(r => (
            <button type="button" key={r.item_id} className="monthly-card pit-card" onClick={() => setOpenItem(r)}>
              <span className="pit-card-head">
                <strong>{r.item_name} <small>{r.primary_unit}</small></strong>
                <ChevronRight size={16} aria-hidden="true" />
              </span>
              <span className="monthly-card-grid">
                <div><span>{isTotal ? 'Previous' : 'Opening'}</span><strong>{fmtQty(openingOf(r, isTotal))}</strong></div>
                <div><span>Received</span><strong className={num(r.purchased) > 0 ? 'is-in' : ''}>{fmtQty(r.purchased)}</strong></div>
                <div><span>Consumed</span><strong className={num(r.consumed) > 0 ? 'is-out' : ''}>{fmtQty(r.consumed)}</strong></div>
                <div><span>{lastLabel}</span><strong>{fmtQty(r.remaining)}</strong></div>
              </span>
              {adjustment(r)}
            </button>
          ))}
        </div>
      </>
    );
  }
  return (
    <div className="store-card pit">
      {body}
      {openItem && <ItemStatementModal item={openItem} onClose={() => setOpenItem(null)} />}
    </div>
  );
}
