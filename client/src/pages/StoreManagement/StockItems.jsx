import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { formatBranchLabel } from './storeUtils';
import { fmtQty } from './stockMath';

const ALERTS = { LOW: { cls: ' is-low', text: 'LOW STOCK' }, HIGH: { cls: ' is-high', text: 'HIGH STOCK' } };
const items = (n) => `${n} ${n === 1 ? 'Item' : 'Items'}`;

function Cell({ branch, cell, unit }) {
  const label = <span className="si-branch">{formatBranchLabel(branch)}</span>;
  if (!cell) return <td className="si-cell is-none" title="Not used in this branch">{label}—</td>;
  const alert = ALERTS[cell.state];
  const limit = cell.state === 'LOW' ? `Minimum ${fmtQty(cell.min)} ${unit}` : `Maximum ${fmtQty(cell.max)} ${unit}`;
  return (
    <td className={`si-cell${alert ? alert.cls : ''}`} title={alert ? limit : undefined}>
      {label}
      <span className="si-values">
        <strong>{fmtQty(cell.consumed)}</strong>
        <small>Avail: {fmtQty(cell.available)} {unit}</small>
      </span>
      {alert && <span className="si-alert"><AlertTriangle size={11} aria-hidden="true" /> {alert.text}</span>}
    </td>
  );
}

/**
 * Every item with today's consumption and the available stock of each branch. `data` comes from
 * GET /dashboard/stock-items, already sorted: LOW first, then HIGH, then the rest. Shows the
 * first `shown` items until it is expanded.
 */
export default function StockItems({ data, shown, expanded, onToggle }) {
  const rows = expanded ? data?.rows : data?.rows.slice(0, shown);
  return (
    <section className="card sd-panel" aria-label="Stock Items">
      <div className="sd-head">
        <h3>Stock Items {data && <span className="si-total">{data.total}</span>}</h3>
        <div className="si-summary">
          {data && <span className={`si-chip${data.low_count > 0 ? ' is-low' : ''}`}>Low Stock: {items(data.low_count)}</span>}
          {data && <span className={`si-chip${data.high_count > 0 ? ' is-high' : ''}`}>High Stock: {items(data.high_count)}</span>}
          {data && data.total > shown && (
            <button type="button" className="btn btn-outline sd-more" aria-expanded={expanded} onClick={onToggle}>{expanded ? 'Show Less' : 'View All'}</button>
          )}
        </div>
      </div>
      <p className="sd-note">Large number: consumed today. Below it: available stock.</p>
      {!data || rows.length === 0 ? <div className="sd-empty">{data ? 'No active items yet.' : 'Loading…'}</div> : (
        <div className={`si-scroll${expanded ? ' is-all' : ''}`} tabIndex={expanded ? 0 : undefined}>
          <table className="si-table">
            <thead>
              <tr><th scope="col">Item</th>{data.branches.map(b => <th key={b} scope="col">{formatBranchLabel(b)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.item_id}>
                  <th scope="row"><span>{r.name}</span><small>{r.item_code}</small></th>
                  {data.branches.map(b => <Cell key={b} branch={b} cell={r.branches[b]} unit={r.unit} />)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && !expanded && data.total > rows.length && <div className="sd-foot"><span>{rows.length} of {data.total} items</span></div>}
    </section>
  );
}
