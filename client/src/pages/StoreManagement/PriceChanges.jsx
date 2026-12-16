import React, { useState } from 'react';
import { BRAND_CURRENCY } from '../../branding';
import PriceStatus from './PriceStatus';
import { dateText } from './stockPeriodText';
import { formatBranchLabel } from './storeUtils';
import { fmtMoney } from './stockMath';

const SHOWN = 8;
const VIEWS = {
  daily: { label: 'Today', text: 'Received today, compared with the last delivery before it.', empty: 'No item with an earlier price was received today.' },
  weekly: { label: 'Last 7 days', text: 'Latest price compared with the first price of the last 7 days.', empty: 'No item with an earlier price was received in the last 7 days.' }
};

// Dashboard: how the purchase price per unit changed. data = /dashboard/price-changes
export default function PriceChanges({ data, showBranch }) {
  const [picked, setPicked] = useState(null);
  const [all, setAll] = useState(false);
  // Nothing received yet today: the week is shown first
  const view = picked || (data && data.daily.length === 0 && data.weekly.length > 0 ? 'weekly' : 'daily');
  const rows = data?.[view] || [];
  const increased = rows.filter(r => r.status === 'HIGH').length;
  const visible = all ? rows : rows.slice(0, SHOWN);

  return (
    <section className="card sd-panel" aria-label="Price Difference">
      <div className="sd-head">
        <h3>Price Difference {increased > 0 && <span className="sd-count is-high">{increased} up</span>}</h3>
        <div className="sps-periods sd-switch" role="group" aria-label="Compare">
          {Object.entries(VIEWS).map(([id, v]) => (
            <button key={id} type="button" aria-pressed={view === id} onClick={() => { setPicked(id); setAll(false); }}>{v.label}</button>
          ))}
        </div>
      </div>
      <p className="sd-note">{VIEWS[view].text} Prices are per stock unit.</p>
      {rows.length === 0 ? <div className="sd-empty">{data ? VIEWS[view].empty : 'Loading prices…'}</div> : (
        <table className="sd-prices">
          <thead>
            <tr>
              <th scope="col">Item Name</th>
              <th scope="col">Previous Price</th>
              <th scope="col">Latest Price</th>
              <th scope="col">Price Difference</th>
              <th scope="col">Price Status</th>
            </tr>
          </thead>
          <tbody>
            {visible.map(r => (
              <tr key={`${r.store_id}-${r.item_id}`} className={r.status === 'HIGH' ? 'is-high' : ''}>
                <td>
                  <strong>{r.item_name}</strong>
                  <small>per {r.unit}{showBranch ? ` • ${formatBranchLabel(r.branch)}` : ''}</small>
                </td>
                <td title={dateText(r.previous_date)}>{fmtMoney(r.previous_price, 4)}</td>
                <td title={dateText(r.latest_date)}><strong>{fmtMoney(r.latest_price, 4)}</strong></td>
                <td className={`sd-diff is-${r.status.toLowerCase()}`}>
                  {r.difference > 0 ? '+' : ''}{fmtMoney(r.difference, 4)}
                  {r.difference !== 0 && <small>{r.percent > 0 ? '+' : ''}{r.percent}%</small>}
                </td>
                <td><PriceStatus status={r.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows.length > 0 && (
        <div className="sd-foot">
          <span>Amounts in {BRAND_CURRENCY.trim()}</span>
          {rows.length > SHOWN && <button type="button" className="se-link" onClick={() => setAll(v => !v)}>{all ? 'Show less' : `Show all ${rows.length}`}</button>}
        </div>
      )}
    </section>
  );
}
