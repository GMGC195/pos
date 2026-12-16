import React from 'react';
import { Check, Plus, RotateCcw, SkipForward } from 'lucide-react';
import { FIELD_NAMES } from './scan';
import { editLine, titleOf, withItem } from './scanLines';
import { num, purchaseUnits } from './stockMath';

const STATES = {
  ready: 'Ready', skipped: 'Skipped', refused: 'Skipped', missing: 'Not in Menu Items', elsewhere: 'Not in this branch', ask: 'Not allowed yet', incomplete: 'Fill in', check: 'Please check'
};
const TONES = { ready: 'ready', skipped: 'skipped', refused: 'skipped', check: 'check' };

/** One row of a scanned invoice: what was read, its item, and what is still to decide. */
export default function ScanRow({ row, state, item, choices, canAllow, onChange, onAdd }) {
  const names = [row.name, row.urdu_name, row.arabic_name].filter(Boolean);
  const label = titleOf(row);
  const off = state === 'skipped' || state === 'refused';
  const unread = row.unclear.filter(f => f !== 'name' && FIELD_NAMES[f] && row[f] === '');
  const similar = row.similar.filter(id => choices.usable.has(id));
  const skipButton = (
    <button type="button" className="store-btn store-btn-secondary" onClick={() => onChange({ ...row, skip: true })}><SkipForward size={14} /> Skip Item</button>
  );
  const number = (field, name) => {
    const empty = field === 'quantity' ? !(num(row.quantity) > 0) : row.total_price === '';
    return (
      <label className={empty ? 'is-wrong' : undefined}>
        <span>{name}</span>
        <input
          type="number" inputMode="decimal" step="any" min="0" className="store-form-input" aria-label={`${name} ${label}`}
          value={row[field]} onChange={e => onChange(editLine(row, field, e.target.value))}
        />
        {row.calculated.includes(field) && <small>calculated</small>}
      </label>
    );
  };

  return (
    <li className={`imp-row is-${TONES[state] || 'invalid'}`} aria-label={`Scanned ${label}`}>
      <div className="imp-head">
        <strong>{names.map((n, i) => <React.Fragment key={n}>{i > 0 && ' / '}<bdi>{n}</bdi></React.Fragment>)}{names.length === 0 && label}</strong>
        {row.unclear.includes('name') && <small className="scan-hint">hard to read</small>}
        <span className="imp-state">{STATES[state]}</span>
      </div>

      {state === 'refused' && <p className="imp-warning">Item skipped: This item is not allowed for the selected vendor.</p>}
      {!off && (
        <div className="scan-fields">
          <label className={`scan-item${item ? '' : ' is-wrong'}`}>
            <span>Item</span>
            <select className="store-form-select" aria-label={`Item for ${label}`} value={row.item_id || ''} onChange={e => onChange(withItem(row, choices.byId.get(Number(e.target.value))))}>
              <option value="">Choose the item…</option>
              {similar.length > 0 && <optgroup label="Similar">{similar.map(id => <option key={id} value={id}>{choices.byId.get(id).name}</option>)}</optgroup>}
              <optgroup label="Items of this supplier">{choices.allowed.map(i => <option key={i.id} value={i.id}>{i.name} ({i.item_code})</option>)}</optgroup>
              {canAllow && <optgroup label="Other items">{choices.others.map(i => <option key={i.id} value={i.id}>{i.name} ({i.item_code})</option>)}</optgroup>}
              {item && !choices.usable.has(item.id) && <option value={item.id}>{item.name}</option>}
            </select>
          </label>
          {number('quantity', 'Quantity')}
          <label className={item && !row.buy_unit ? 'is-wrong' : undefined}>
            <span>Unit</span>
            {item ? (
              <select className="store-form-select" aria-label={`Unit ${label}`} value={row.buy_unit} onChange={e => onChange({ ...row, buy_unit: e.target.value })}>
                {!row.buy_unit && <option value="">Choose…</option>}
                {purchaseUnits(item).map(o => <option key={o.unit} value={o.unit}>{o.unit}</option>)}
              </select>
            ) : <span className="scan-unit">{row.printed_unit || '—'}</span>}
            {item && row.printed_unit && !row.buy_unit && <small>invoice: <bdi>{row.printed_unit}</bdi></small>}
          </label>
          {number('unit_price', 'Price per Unit')}
          {number('total_price', 'Total Price')}
        </div>
      )}

      {!off && unread.length > 0 && <p className="imp-note">Could not be read and was left empty: {unread.map(f => FIELD_NAMES[f]).join(', ')}.</p>}
      {!off && row.problems.length > 0 && <p className="imp-note">{row.problems.join(' ')}</p>}
      {state === 'missing' && (
        <div className="scan-ask">
          <span>{canAllow ? 'This item does not exist in your Menu Items. Would you like to add it first?' : 'This item does not exist in the Menu Items. An Admin has to add it first.'}</span>
          {canAllow && <button type="button" className="store-btn store-btn-primary" onClick={onAdd}><Plus size={14} /> Add Menu Item</button>}
          {skipButton}
        </div>
      )}
      {state === 'elsewhere' && <div className="scan-ask"><span>{item.name} is not used in this branch.</span>{skipButton}</div>}
      {state === 'ask' && (
        <div className="scan-ask">
          <span>This item is not currently allowed for this vendor. Do you want to allow it?</span>
          <button type="button" className="store-btn store-btn-primary" onClick={() => onChange({ ...row, allow: true })}><Check size={14} /> Allow for This Vendor</button>
          {skipButton}
        </div>
      )}
      {['ready', 'incomplete', 'check'].includes(state) && (
        <div className="imp-actions">
          {row.allow && <span className="scan-new">New for this vendor</span>}
          {state === 'check' && <button type="button" className="store-btn store-btn-outline" onClick={() => onChange({ ...row, checked: true })}><Check size={14} /> It Is Right</button>}
          {skipButton}
        </div>
      )}
      {state === 'skipped' && (
        <div className="imp-actions"><button type="button" className="store-btn store-btn-secondary" onClick={() => onChange({ ...row, skip: false })}><RotateCcw size={14} /> Use Again</button></div>
      )}
    </li>
  );
}
