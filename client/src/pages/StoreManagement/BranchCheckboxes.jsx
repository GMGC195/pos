import React from 'react';
import { BRANCH_CHOICES } from './storeUtils';

// B1 / B2 / B3 branch checkboxes (suppliers and store items). At least one stays selected.
export default function BranchCheckboxes({ value, onChange, label = 'Available in Branches', disabled = false, required = true }) {
  const selected = Array.isArray(value) ? value : [];
  const toggle = (id) => {
    const next = selected.includes(id) ? selected.filter(b => b !== id) : [...selected, id];
    onChange(BRANCH_CHOICES.map(b => b.id).filter(b => next.includes(b)));
  };
  const allOn = BRANCH_CHOICES.every(b => selected.includes(b.id));
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
        <label className="store-form-label" style={{ margin: 0 }}>
          {label} {required && <span style={{ color: '#ef4444' }}>*</span>}
        </label>
        {!disabled && (
          <button
            type="button"
            onClick={() => onChange(allOn ? [] : BRANCH_CHOICES.map(b => b.id))}
            style={{ background: 'none', border: 'none', color: 'var(--primary-dark, #b45309)', fontSize: 11, fontWeight: 700, cursor: 'pointer', padding: 0 }}
          >
            {allOn ? 'Clear' : 'Select all'}
          </button>
        )}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} role="group" aria-label={label}>
        {BRANCH_CHOICES.map(b => {
          const checked = selected.includes(b.id);
          return (
            <label
              key={b.id}
              title={b.id}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderRadius: 8,
                fontSize: 13, fontWeight: 700, cursor: disabled ? 'not-allowed' : 'pointer',
                background: checked ? 'rgba(244, 180, 0, 0.14)' : 'var(--white, #fff)',
                border: checked ? '1.5px solid var(--primary)' : '1px solid var(--surface-2, #e5e7eb)',
                opacity: disabled ? 0.7 : 1
              }}
            >
              <input type="checkbox" checked={checked} disabled={disabled} onChange={() => toggle(b.id)} />
              <span>{b.label}</span>
            </label>
          );
        })}
      </div>
      {required && selected.length === 0 && (
        <div style={{ fontSize: 11, color: '#dc2626', marginTop: 4 }}>Select at least one branch.</div>
      )}
    </div>
  );
}
