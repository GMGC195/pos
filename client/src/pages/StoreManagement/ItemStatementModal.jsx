import React, { useCallback, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import axios from '../../api';
import { BRAND_CURRENCY } from '../../branding';
import { formatBranchLabel } from './storeUtils';
import { fmtMoney, fmtQty, num } from './stockMath';
import useStockSync from './useStockSync';

const TYPE_LABELS = { PURCHASE: 'Purchase', STOCK_ENTRY: 'Stock Entry', MANUAL_ADJUSTMENT: 'Manual Adjustment' };
const typeLabel = (e) => `${TYPE_LABELS[e.type] || e.type.replace(/_/g, ' ')}${e.shift ? ` (${e.shift})` : ''}`;
const signed = (v) => `${v > 0 ? '+' : ''}${fmtQty(v)}`;

// One item's history in order: Opening + Received − Consumed (± Adjustment) = Remaining.
export default function ItemStatementModal({ item, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const res = await axios.get(`/api/store/inventory/${item.item_id}/statement`, { params: { store_id: item.store_id } });
      setData(res.data);
      setError('');
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to load item history');
    }
  }, [item.item_id, item.store_id]);
  useEffect(() => { load(); }, [load]);
  useStockSync(load);

  const events = data?.events || [];
  const showAdjustment = events.some(e => num(e.adjustment) !== 0);

  let body;
  if (error) body = <div className="monthly-empty">{error}</div>;
  else if (!data) body = <div className="monthly-empty">Loading…</div>;
  else if (events.length === 0) body = <div className="monthly-empty">No stock movements yet.</div>;
  else {
    body = (
      <>
        <div className="monthly-table-wrap">
          <table className="monthly-table">
            <thead>
              <tr>
                <th style={{ textAlign: 'left' }}>Date</th>
                <th style={{ textAlign: 'left' }}>Movement</th>
                <th>Opening</th>
                <th>Received</th>
                <th>Consumed</th>
                {showAdjustment && <th>Adjustment</th>}
                <th>Remaining</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e, i) => (
                <tr key={`${e.reference}-${i}`}>
                  <td style={{ textAlign: 'left', whiteSpace: 'nowrap' }}>{e.date}</td>
                  <td style={{ textAlign: 'left' }}>
                    <div style={{ fontWeight: 700 }}>{typeLabel(e)}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {e.reference}
                      {e.total_price !== null && ` • ${BRAND_CURRENCY}${fmtMoney(e.total_price)} (${fmtMoney(e.unit_price, 4)} each)`}
                    </div>
                  </td>
                  <td>{fmtQty(e.opening)}</td>
                  <td className={e.received > 0 ? 'is-in' : ''}>{e.received > 0 ? signed(e.received) : '0'}</td>
                  <td className={e.consumed > 0 ? 'is-out' : ''}>{fmtQty(e.consumed)}</td>
                  {showAdjustment && <td>{signed(e.adjustment)}</td>}
                  <td><strong>{fmtQty(e.remaining)}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="monthly-cards">
          {events.map((e, i) => (
            <div key={`c-${e.reference}-${i}`} className="monthly-card">
              <div className="monthly-card-head">
                <div style={{ fontWeight: 800 }}>{typeLabel(e)}</div>
                <div style={{ fontSize: 12 }}>{e.date}</div>
              </div>
              <div className="monthly-card-grid">
                <div><span>Opening</span><strong>{fmtQty(e.opening)}</strong></div>
                <div><span>Received</span><strong className="is-in">{fmtQty(e.received)}</strong></div>
                <div><span>Consumed</span><strong className="is-out">{fmtQty(e.consumed)}</strong></div>
                <div><span>Remaining</span><strong>{fmtQty(e.remaining)}</strong></div>
              </div>
              {num(e.adjustment) !== 0 && <div style={{ fontSize: 12 }}>Adjustment: {signed(e.adjustment)}</div>}
            </div>
          ))}
        </div>
      </>
    );
  }

  return (
    <div className="store-modal-overlay" onClick={onClose}>
      <div className="store-modal-dialog store-modal-dialog-lg" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="store-modal-header">
          <div style={{ minWidth: 0 }}>
            <h3 className="store-modal-title">{item.item_name}</h3>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {formatBranchLabel(item.store_branch)} • Available now: <strong>{data ? fmtQty(data.current_stock) : '…'} {item.primary_unit}</strong>
            </div>
          </div>
          <button type="button" className="store-modal-close" onClick={onClose} title="Close"><X size={18} /></button>
        </div>
        <div className="store-modal-body" style={{ padding: 0 }}>{body}</div>
      </div>
    </div>
  );
}
