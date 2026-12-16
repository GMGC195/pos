import React from 'react';
import { BRAND_CURRENCY } from '../../branding';
import { consumedText, fmtMoney, fmtQty, num } from './stockMath';

// Saved stock-entry items with their quantities and the price of what was received.
// Used for "Newly received items" (Stock Entry) and the sheet details (Stock History).
export default function EntryItemsTable({ rows, emptyText = 'No items.' }) {
  const price = (it, value, digits) => (num(it.received_stock) > 0 ? `${BRAND_CURRENCY}${fmtMoney(value, digits)}` : '—');
  if (!rows || rows.length === 0) return <div className="monthly-empty">{emptyText}</div>;
  return (
    <>
      <div className="monthly-table-wrap">
        <table className="monthly-table">
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>Item</th>
              <th>Previous</th>
              <th>Received</th>
              <th>In-Hand</th>
              <th>Consumed</th>
              <th>Total Price</th>
              <th>Per Item</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(it => (
              <tr key={it.id}>
                <td style={{ textAlign: 'left' }}>
                  <div style={{ fontWeight: 700 }}>{it.item_name}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{it.item_code} • {it.unit}</div>
                </td>
                <td>{fmtQty(it.previous_stock)}</td>
                <td className={num(it.received_stock) > 0 ? 'is-in' : ''}>{num(it.received_stock) > 0 ? `+${fmtQty(it.received_stock)}` : '0'}</td>
                <td><strong>{fmtQty(it.in_hand_stock)}</strong></td>
                <td className={num(it.calculated_consumption) > 0 ? 'is-out' : ''}>
                  {fmtQty(it.calculated_consumption)}
                  {consumedText(it.calculated_consumption, it) && <div style={{ fontSize: 11, fontWeight: 500 }}>{consumedText(it.calculated_consumption, it)}</div>}
                  {num(it.surplus_stock) > 0 && <div style={{ fontSize: 11, color: '#b45309' }}>+{fmtQty(it.surplus_stock)} surplus</div>}
                </td>
                <td>{price(it, it.purchase_total)}</td>
                <td>{price(it, it.per_item_price, 4)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="monthly-cards">
        {rows.map(it => (
          <div key={`c-${it.id}`} className="monthly-card">
            <div style={{ fontWeight: 800 }}>{it.item_name} <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-muted)' }}>{it.unit}</span></div>
            <div className="monthly-card-grid">
              <div><span>Previous</span><strong>{fmtQty(it.previous_stock)}</strong></div>
              <div><span>Received</span><strong className="is-in">+{fmtQty(it.received_stock)}</strong></div>
              <div><span>In-Hand</span><strong>{fmtQty(it.in_hand_stock)}</strong></div>
              <div><span>Consumed</span><strong className="is-out">{fmtQty(it.calculated_consumption)} <small>{consumedText(it.calculated_consumption, it)}</small></strong></div>
            </div>
            {num(it.surplus_stock) > 0 && <div style={{ fontSize: 12, color: '#b45309' }}>+{fmtQty(it.surplus_stock)} surplus (stock adjustment)</div>}
            {num(it.received_stock) > 0 && (
              <div style={{ fontSize: 12, display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <span>Total: <strong>{price(it, it.purchase_total)}</strong></span>
                <span>Per item: <strong>{price(it, it.per_item_price, 4)}</strong></span>
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
