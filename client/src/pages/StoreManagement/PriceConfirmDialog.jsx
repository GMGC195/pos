import React, { useRef, useState } from 'react';
import { X } from 'lucide-react';
import { BRAND_CURRENCY } from '../../branding';
import PriceStatus, { priceStatus } from './PriceStatus';
import { editPriceLine, fmtMoney, fmtQty, num, r2, r3 } from './stockMath';

// What is still missing in a line: { field, text }, or null.
const problemOf = (line) => {
  if (!(num(line.quantity) > 0)) return { field: 'quantity', text: 'Enter a quantity above 0' };
  if (line.total_price === '' && line.unit_price === '') return { field: 'total_price', text: 'Enter the purchase price' };
  if (!(num(line.total_price) > 0) || !(num(line.unit_price) > 0)) {
    return { field: line.price_source === 'unit' ? 'unit_price' : 'total_price', text: 'The price must be above 0' };
  }
  return null;
};

/**
 * The purchase prices of everything received in a count, before it is saved. Nothing is saved
 * until "Confirm & Save"; Cancel leaves the count as it was.
 * items: [{ item_id, item_name, unit, quantity, last_price }]
 * onConfirm(lines) gets { item_id, quantity, total_price, unit_price, price_source } per item.
 */
export default function PriceConfirmDialog({ items, busy, onCancel, onConfirm }) {
  const [lines, setLines] = useState(() => items.map(it => ({
    ...it, quantity: String(it.quantity), total_price: '', unit_price: '', price_source: 'total'
  })));
  const [showProblems, setShowProblems] = useState(false);
  const bodyRef = useRef(null);

  const edit = (itemId, field, value) => {
    if (value !== '' && !(parseFloat(value) >= 0)) return;
    setLines(prev => prev.map(l => (l.item_id === itemId ? editPriceLine(l, field, value) : l)));
  };
  const total = r2(lines.reduce((sum, l) => sum + num(l.total_price), 0));
  const missing = lines.filter(problemOf).length;

  const confirm = () => {
    const bad = lines.find(problemOf);
    if (bad) {
      setShowProblems(true);
      bodyRef.current?.querySelector(`[data-price-item="${bad.item_id}"] [data-field="${problemOf(bad).field}"]`)?.focus();
      return;
    }
    onConfirm(lines.map(l => ({
      item_id: l.item_id, quantity: r3(l.quantity), total_price: num(l.total_price), unit_price: num(l.unit_price), price_source: l.price_source
    })));
  };
  // Enter goes to the next field, it never saves
  const onKeyDown = (e) => {
    if (e.key !== 'Enter' || !e.target.matches('input')) return;
    e.preventDefault();
    const inputs = Array.from(bodyRef.current.querySelectorAll('input'));
    inputs[inputs.indexOf(e.target) + 1]?.focus();
  };

  const input = (line, field, label, unit) => {
    const problem = showProblems ? problemOf(line) : null;
    return (
      <label className="pc-field">
        <span>{label}</span>
        <span className="pc-input">
          <input
            type="number" inputMode="decimal" step="any" min="0" placeholder="0" data-field={field}
            className={`store-form-input${problem?.field === field ? ' is-missing' : ''}`}
            aria-label={`${label}, ${line.item_name}`} aria-invalid={problem?.field === field || undefined}
            value={line[field]} disabled={busy} onChange={e => edit(line.item_id, field, e.target.value)}
          />
          <small>{unit}</small>
        </span>
      </label>
    );
  };

  return (
    <div className="store-modal-overlay">
      <div className="store-modal-dialog pc-dialog" role="dialog" aria-modal="true" aria-label="Confirm purchase prices">
        <div className="store-modal-header">
          <div>
            <h3 className="store-modal-title">Confirm Purchase Prices</h3>
            <p className="pc-intro">{lines.length} received item{lines.length === 1 ? '' : 's'}. Type the total or the price per piece; the other one is calculated.</p>
          </div>
          <button type="button" className="store-modal-close" onClick={onCancel} disabled={busy} title="Cancel"><X size={18} /></button>
        </div>
        <div className="store-modal-body pc-body" ref={bodyRef} onKeyDown={onKeyDown}>
          {lines.map(line => {
            const problem = showProblems ? problemOf(line) : null;
            return (
              <div key={line.item_id} className="pc-line" data-price-item={line.item_id}>
                <div className="pc-name">
                  <strong>{line.item_name}</strong>
                  <span>
                    {num(line.last_price) > 0 ? <>Last: {BRAND_CURRENCY}{fmtMoney(line.last_price, 4)} / {line.unit}</> : 'No earlier price'}
                    <PriceStatus status={priceStatus(line.last_price, line.unit_price)} />
                  </span>
                </div>
                {input(line, 'quantity', 'Received Quantity', line.unit)}
                {input(line, 'total_price', 'Total Purchase Price', BRAND_CURRENCY.trim())}
                {input(line, 'unit_price', 'Price Per Piece', `/ ${line.unit}`)}
                {problem && <div className="pc-problem" role="alert">{problem.text}</div>}
              </div>
            );
          })}
        </div>
        <div className="store-modal-footer pc-footer">
          <div className="pc-total">
            <span>Total Purchase Amount</span>
            <strong>{BRAND_CURRENCY}{fmtMoney(total)}</strong>
            {missing > 0 && <small>{fmtQty(missing)} price{missing === 1 ? '' : 's'} missing</small>}
          </div>
          <button type="button" className="store-btn store-btn-secondary" disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="button" className="store-btn store-btn-primary" disabled={busy} onClick={confirm}>{busy ? 'Saving…' : 'Confirm & Save'}</button>
        </div>
      </div>
    </div>
  );
}
