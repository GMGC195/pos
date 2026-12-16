import React from 'react';
import { formatBranchLabel } from './storeUtils';
import { levelError } from './stockLevels';

const KEYS = [['min', 'Minimum Stock Level'], ['max', 'Maximum Stock Level']];

// Minimum (LOW STOCK alert) and maximum (HIGH STOCK alert) of every branch. "All" fills every
// branch at once.
export default function StockLevelFields({ branches, unit, value, onChange }) {
  const set = (list, key, v) => onChange({ ...value, ...Object.fromEntries(list.map(b => [b, { ...value[b], [key]: v }])) });
  const common = (key) => {
    const list = branches.map(b => value[b]?.[key] ?? '');
    return list.every(v => v === list[0]) ? list[0] : null;
  };
  const error = levelError(value, branches);
  const row = (id, label, list, valueOf) => (
    <React.Fragment key={id}>
      <span className="lvl-branch">{label}</span>
      {KEYS.map(([key, name]) => {
        const v = valueOf(key);
        return (
          <input
            key={key} type="number" inputMode="decimal" step="any" min="0" className="store-form-input"
            aria-label={`${name} ${label}`} value={v ?? ''} placeholder={v === null ? 'Different' : 'None'}
            onChange={e => set(list, key, e.target.value)}
          />
        );
      })}
    </React.Fragment>
  );
  return (
    <div className="store-form-group col-full">
      <label className="store-form-label">Stock Alerts per Branch (Optional{unit ? `, in ${unit}` : ''})</label>
      <div className="lvl-grid">
        <span />{KEYS.map(([key, name]) => <span key={key} className="lvl-head">{name}</span>)}
        {branches.length > 1 && row('all', 'All', branches, common)}
        {branches.map(b => row(b, formatBranchLabel(b), [b], (key) => value[b]?.[key] ?? ''))}
      </div>
      <span className="lvl-note">LOW STOCK shows at or below the minimum, HIGH STOCK at or above the maximum.</span>
      {error && <span className="field-error" role="alert">{error}</span>}
    </div>
  );
}
