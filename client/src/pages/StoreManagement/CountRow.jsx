import React, { memo } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import RowMenu from './RowMenu';
import { FIELDS, isDone, problemOf, rowMath } from './countRows';
import { consumedText, fmtQty, num } from './stockMath';

const signed = (v) => (v < 0 ? `−${fmtQty(-v)}` : fmtQty(v));

// One item of a stock count: Previous, Receive, In Hand and the live consumption. A card on
// phones, a table row on larger screens.
function CountRow({ row, phone, locked, busy, saving, showProblem, canDelete, onEdit, onSave, onReset, onDelete }) {
  const m = rowMath(row);
  const done = isDone(row);
  const problem = showProblem && !done ? problemOf(row) : null;

  const note = (key) => {
    if (key === 'previous') return <>Available: <strong>{fmtQty(row.book)} {row.unit}</strong></>;
    return key === 'receive' ? 'Optional' : 'Counted now';
  };
  const input = (f) => (locked ? (
    <strong className="se-readonly">{row[f.key] === '' ? (f.key === 'receive' ? '0' : '—') : fmtQty(row[f.key])}</strong>
  ) : (
    <input
      type="number" inputMode="decimal" step="any" min="0"
      className={`se-qty${f.key === 'in_hand' ? ' is-inhand' : ''}${problem?.field === f.key ? ' is-missing' : ''}`}
      value={row[f.key]}
      placeholder={f.key === 'receive' ? '0' : ''}
      required={f.key !== 'receive'}
      aria-invalid={problem?.field === f.key}
      aria-label={`${f.label} ${row.item_name}`}
      onChange={e => onEdit(row.item_id, f.key, e.target.value)}
    />
  ));

  const consumption = (
    <span className={`cr-consumption${!m.entered || m.consumed === 0 ? '' : (m.consumed > 0 ? ' is-out' : ' is-up')}`}>
      <strong>{m.entered ? `${signed(m.consumed)} ${row.unit}` : '—'}</strong>
      {m.entered && m.consumed < 0 && <small>Stock increase</small>}
      {consumedText(m.consumed, row) && <small>{consumedText(m.consumed, row)}</small>}
    </span>
  );
  const later = num(row.new_received) > 0 && (
    <div className="se-new-received">+{fmtQty(row.new_received)} {row.unit} received after this count. Enter In Hand again to include it.</div>
  );
  const menu = [
    row.edited && row.is_saved && { label: 'Undo changes', icon: <RotateCcw size={15} />, onClick: () => onReset(row) },
    row.is_saved && canDelete && { label: 'Delete count', icon: <Trash2 size={15} />, danger: true, onClick: () => onDelete(row) }
  ].filter(Boolean);
  const actions = !locked && (
    <span className="se-row-actions">
      {done ? <span className="se-chip se-chip-ok">✓ Saved</span> : (
        <button type="button" className={`se-save${row.edited ? ' is-dirty' : ''}`} disabled={busy || !row.edited} onClick={() => onSave(row)}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      )}
      {menu.length > 0 && <RowMenu label={`Actions for the count of ${row.item_name}`} disabled={busy} items={menu} />}
    </span>
  );
  const tone = done ? ' is-done' : (row.edited ? ' is-dirty' : '');
  const name = <div className="se-card-sub">{[row.item_code, row.arabic_name].filter(Boolean).join(' • ')}{row.item_code ? ' • ' : ''}<strong>{row.unit}</strong></div>;

  if (phone) {
    return (
      <div className={`se-card${tone}`} data-count-item={row.item_id}>
        <div className="se-card-head">
          <div style={{ minWidth: 0 }}><div className="se-card-name">{row.item_name}</div>{name}</div>
          {actions}
        </div>
        <div className="se-inputs">
          {FIELDS.map(f => (
            <label key={f.key}>
              <span>{f.label}{f.key !== 'receive' && !locked && <i aria-hidden="true"> *</i>}</span>
              {input(f)}
              <small className="se-field-note">{note(f.key)}</small>
            </label>
          ))}
        </div>
        {problem && <div className="cr-problem">{problem.text}</div>}
        {later}
        <div className="cr-foot">
          <span>Consumption</span>
          {m.entered && <small className="se-sum">{fmtQty(row.previous)} + {fmtQty(row.receive)} − {fmtQty(row.in_hand)} =</small>}
          {consumption}
        </div>
      </div>
    );
  }
  return (
    <tr className={tone.trim()} data-count-item={row.item_id}>
      <td style={{ textAlign: 'left' }}>
        <div className="se-card-name">{row.item_name}</div>{name}
        {later}
        {problem && <div className="cr-problem">{problem.text}</div>}
      </td>
      {FIELDS.map(f => <td key={f.key}>{input(f)}<small className="se-field-note">{note(f.key)}</small></td>)}
      <td>{consumption}</td>
      {!locked && <td className="cr-actions">{actions}</td>}
    </tr>
  );
}

export default memo(CountRow);
