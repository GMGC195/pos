import React, { useState } from 'react';
import { Check, Edit3, RotateCcw, Save, SkipForward, Trash2 } from 'lucide-react';
import BranchCheckboxes from './BranchCheckboxes';
import { IMPORT_FIELDS } from './itemSheet';
import { stateOf } from './useItemImport';
import { CANONICAL_BRANCHES, formatBranchLabel } from './storeUtils';
import { fmtMoney, fmtQty } from './stockMath';

const STATES = { ready: 'Ready', invalid: 'Needs correction', check: 'Please check', skipped: 'Skipped' };
const REQUIRED = { name: true, category: true, primary_unit: true };
const LABELS = Object.fromEntries(IMPORT_FIELDS.map(f => [f.key, f.label]));
const NAMES = ['name', 'urdu_name', 'arabic_name'];

function RowEditor({ row, lists, onDone, onCancel }) {
  const values = row.result?.values || row;
  const [form, setForm] = useState(() => ({
    ...Object.fromEntries(IMPORT_FIELDS.map(({ key }) => [key, values[key] || ''])),
    branches: row.result?.branches || [...CANONICAL_BRANCHES], status: row.result?.status || 'Enabled'
  }));
  const set = (key, value) => setForm(prev => ({ ...prev, [key]: value }));
  const errors = Object.fromEntries((row.result?.errors || []).map(e => [e.field, e]));
  const choices = {
    category: lists.categories.map(c => [c.name, c.name]),
    primary_unit: lists.units.map(u => [u.short_code, `${u.name} (${u.short_code})`]),
    secondary_unit: lists.units.map(u => [u.short_code, `${u.name} (${u.short_code})`]),
    status: [['Enabled', 'Enabled'], ['Disabled', 'Disabled']]
  };
  const submit = (e) => {
    e.preventDefault();
    if (form.branches.length === 0) return;
    const auto = (row.auto || []).filter(f => form[f] === values[f]);
    onDone({ ...form, branches: form.branches.join(', '), auto });
  };
  return (
    <form className="imp-editor" onSubmit={submit}>
      {IMPORT_FIELDS.filter(f => f.key !== 'branches').map(({ key, label }) => {
        const wrong = errors[key];
        const props = { 'aria-label': label, 'aria-invalid': wrong ? true : undefined, value: form[key], onChange: e => set(key, e.target.value) };
        const known = !form[key] || choices[key]?.some(([v]) => v === form[key]);
        return (
          <label key={key} className={wrong ? 'is-wrong' : undefined}>
            <span>{label}{REQUIRED[key] ? ' *' : ''}</span>
            {choices[key] ? (
              <select className="store-form-select" {...props}>
                {key !== 'status' && <option value="">{REQUIRED[key] ? 'Choose…' : 'None'}</option>}
                {!known && <option value={form[key]}>{form[key]} (does not exist)</option>}
                {choices[key].map(([v, text]) => <option key={v} value={v}>{text}</option>)}
              </select>
            ) : (
              <input
                type="text" inputMode={/stock|ratio/.test(key) ? 'decimal' : undefined} dir={/urdu|arabic/.test(key) ? 'rtl' : undefined}
                placeholder={key === 'item_code' ? 'Automatic' : undefined} className="store-form-input" {...props}
              />
            )}
          </label>
        );
      })}
      <div className="imp-editor-wide"><BranchCheckboxes value={form.branches} onChange={v => set('branches', v)} label="Branches" /></div>
      <div className="imp-editor-wide imp-actions">
        <button type="submit" className="store-btn store-btn-primary"><Check size={14} /> Done</button>
        <button type="button" className="store-btn store-btn-secondary" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

/** One row of the import preview: its values, what is wrong with it, and its buttons. */
export default function ImportRow({ row, lists, busy, actions }) {
  const [editing, setEditing] = useState(false);
  const state = stateOf(row);
  const v = row.result?.values || row;
  const { result } = row;
  const ratio = v.conversion_ratio && v.secondary_unit ? ` (1 ${v.secondary_unit} = ${v.conversion_ratio} ${v.primary_unit})` : '';
  const facts = [
    ['Item Code', v.item_code || (result?.generated_code ? `${result.generated_code} (automatic)` : 'Automatic')],
    ['Category', v.category], ['Primary Unit', v.primary_unit], ['Secondary Unit', v.secondary_unit && `${v.secondary_unit}${ratio}`],
    ['Minimum Stock', v.min_stock], ['Maximum Stock', v.max_stock],
    ['Branches', (result?.branches || []).map(formatBranchLabel).join(', ')], ['Status', result?.status]
  ];
  const seen = row.purchase && [
    row.purchase.quantity !== null && `quantity ${fmtQty(row.purchase.quantity)}`, row.purchase.unit_price !== null && `price ${fmtMoney(row.purchase.unit_price, 4)}`,
    row.purchase.total_price !== null && `total ${fmtMoney(row.purchase.total_price)}`
  ].filter(Boolean).join(', ');
  const title = NAMES.map(f => v[f]).find(Boolean);

  return (
    <li className={`imp-row is-${state}`} aria-label={`Row ${row.row_no}`}>
      <div className="imp-head">
        <span className="imp-no">{row.source || 'Row'} {row.row_no}</span>
        <strong>{title || 'No name'}</strong>
        <span className="imp-state">{STATES[state]}</span>
      </div>
      {editing ? (
        <RowEditor row={row} lists={lists} onCancel={() => setEditing(false)} onDone={(values) => { setEditing(false); actions.change(row.id, values); }} />
      ) : (
        <>
          <div className="imp-names">
            {NAMES.map(f => (
              <span key={f}>
                <small>{LABELS[f]}</small>
                <bdi>{v[f] || '—'}</bdi>{v[f] && (row.auto || []).includes(f) && <em>translated</em>}
              </span>
            ))}
          </div>
          <div className="imp-facts">{facts.map(([label, value]) => <span key={label}><small>{label}</small>{value || '—'}</span>)}</div>
          {state !== 'skipped' && result?.errors.length > 0 && (
            <ul className="imp-errors">{result.errors.map(e => <li key={`${e.field}-${e.message}`}><strong>{e.message}</strong> {e.fix}</li>)}</ul>
          )}
          {state === 'check' && <ul className="imp-doubts">{row.doubts.map(d => <li key={d}>{d}</li>)}</ul>}
          {result?.notes.length > 0 && <p className="imp-note">{result.notes.join(' ')}</p>}
          {seen && <p className="imp-note">Seen on the document, not saved with the item: {seen}.</p>}
          <div className="imp-actions">
            {state !== 'skipped' && <button type="button" className="store-btn store-btn-outline" disabled={busy} onClick={() => setEditing(true)}><Edit3 size={14} /> Edit</button>}
            {state === 'check' && <button type="button" className="store-btn store-btn-outline" disabled={busy} onClick={() => actions.confirm(row.id)}><Check size={14} /> It Is Right</button>}
            {state === 'ready' && <button type="button" className="store-btn store-btn-primary" disabled={busy} onClick={() => actions.save([row])}><Save size={14} /> Save</button>}
            <button type="button" className="store-btn store-btn-secondary" disabled={busy} onClick={() => actions.skip(row.id, !row.skip)}>
              {row.skip ? <><RotateCcw size={14} /> Use Again</> : <><SkipForward size={14} /> Skip</>}
            </button>
            <button type="button" className="store-btn store-btn-secondary imp-delete" disabled={busy} onClick={() => actions.remove(row.id)}><Trash2 size={14} /> Delete</button>
          </div>
        </>
      )}
    </li>
  );
}
