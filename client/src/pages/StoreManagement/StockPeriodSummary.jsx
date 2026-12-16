import React, { useMemo } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { getSaudiTodayDate } from '../../utils/timezone';
import { OPENING_LABEL, dateText, openingOf } from './stockPeriodText';
import { fmtQty, num, r3 } from './stockMath';

const PERIODS = [
  { id: 'total', label: 'Total' },
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'Weekly' },
  { id: 'month', label: 'Monthly' },
  { id: 'custom', label: 'Custom' }
];

// Quantities of different units are never added together: "860 KG · 12 PCS"
function sumByUnit(rows, valueOf) {
  const totals = new Map();
  rows.forEach(r => {
    const v = num(valueOf(r));
    if (v !== 0) totals.set(r.primary_unit, r3(num(totals.get(r.primary_unit)) + v));
  });
  return Array.from(totals, ([unit, value]) => ({ unit, value })).filter(t => t.value !== 0);
}
const unitsText = (totals) => (totals.length > 0 ? totals.map(t => `${fmtQty(t.value)} ${t.unit}`).join(' · ') : '0');

// The period filter and the combined figures of `rows` (every item, or a single one). `stock`
// comes from useStockPeriod. monthPicker replaces the arrows of the Monthly period;
// cards={false} leaves only the filter.
export default function StockPeriodSummary({ stock, rows, monthPicker, cards: showCards = true }) {
  const { period, current, isTotal, isPast } = stock;
  const cards = useMemo(() => {
    const list = rows || current?.rows || [];
    const sum = (valueOf) => sumByUnit(list, valueOf);
    const adjustment = rows ? sum(r => r.adjustment) : [];
    return [
      { key: 'opening', label: OPENING_LABEL[period], value: sum(r => openingOf(r, isTotal)), sub: isTotal ? 'Before the latest delivery' : 'Carried forward' },
      {
        key: 'received', label: 'Total Received', value: sum(r => r.purchased), tone: 'is-in',
        sub: isTotal
          ? `Latest delivery: ${unitsText(sum(r => r.new_receiving))}`
          : `With opening stock: ${unitsText(sum(r => num(r.opening_stock) + num(r.purchased)))}`
      },
      { key: 'consumed', label: 'Total Consumed', value: sum(r => r.consumed), tone: 'is-out', sub: isTotal ? 'All time' : 'In this period only' },
      ...(adjustment.length > 0 ? [{ key: 'adjustment', label: 'Adjustment', value: adjustment, sub: 'Stock increase or correction' }] : []),
      {
        key: 'remaining', label: isPast ? 'Closing Stock' : 'Available / In-Hand', value: sum(r => r.remaining),
        sub: isPast ? `At the end of ${dateText(current.to)}` : 'Now'
      }
    ];
  }, [rows, current, period, isTotal, isPast]);

  const today = getSaudiTodayDate();
  let range = <span>{isTotal ? 'All records' : (current ? dateText(current.from) : '…')}</span>;
  if (period === 'custom') {
    range = (
      <>
        <input type="date" aria-label="From date" value={stock.from} max={today} onChange={e => stock.setFrom(e.target.value)} />
        <span>to</span>
        <input type="date" aria-label="To date" value={stock.to} max={today} onChange={e => stock.setTo(e.target.value)} />
      </>
    );
  } else if (period === 'month' && monthPicker) {
    range = monthPicker;
  } else if (period === 'week' || period === 'month') {
    range = (
      <>
        <button type="button" onClick={() => stock.move(-1)} aria-label={`Previous ${period}`}><ChevronLeft size={16} /></button>
        <span>{current ? `${dateText(current.from)} – ${dateText(current.to)}` : '…'}</span>
        <button type="button" onClick={() => stock.move(1)} disabled={!current || stock.atCurrent} aria-label={`Next ${period}`}><ChevronRight size={16} /></button>
      </>
    );
  }

  return (
    <section className="store-card sps" aria-label="Stock summary">
      <div className="sps-head">
        <div className="sps-periods" role="group" aria-label="Period">
          {PERIODS.map(p => (
            <button key={p.id} type="button" aria-pressed={period === p.id} onClick={() => stock.setPeriod(p.id)}>{p.label}</button>
          ))}
        </div>
        <div className="sps-range">{range}</div>
      </div>
      {stock.error ? <div className="monthly-empty">{stock.error}</div> : showCards && (
        <div className={`sps-cards${cards.length > 4 ? ' has-five' : ''}`}>
          {cards.map(c => (
            <div key={c.key} className="sps-card" data-card={c.key}>
              <span className="sps-label">{c.label}</span>
              <strong className={`${c.tone || ''}${c.value.length > 1 ? ' is-multi' : ''}`}>{current ? unitsText(c.value) : '…'}</strong>
              <span className="sps-sub">{current ? c.sub : ' '}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
