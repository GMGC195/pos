import React, { useState } from 'react';
import { X } from 'lucide-react';
import { BRAND_CURRENCY } from '../../branding';
import { isFilled, rowMath } from './countRows';
import { fmtMoney, num } from './stockMath';

function Dialog({ title, onClose, busy, children, footer }) {
  return (
    <div className="store-modal-overlay" onClick={busy ? undefined : onClose}>
      <div className="store-modal-dialog" style={{ maxWidth: 460 }} role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}>
        <div className="store-modal-header">
          <h3 className="store-modal-title">{title}</h3>
          <button type="button" className="store-modal-close" onClick={onClose} disabled={busy} title="Close"><X size={18} /></button>
        </div>
        <div className="store-modal-body">{children}</div>
        <div className="store-modal-footer">{footer}</div>
      </div>
    </div>
  );
}

export function SubmitShiftDialog({ rows, progress, branchName, shift, date, busy, onClose, onSubmit }) {
  const counted = rows.filter(r => isFilled(r.in_hand));
  const consumed = counted.filter(r => rowMath(r).consumed > 0);
  const value = consumed.reduce((sum, r) => sum + rowMath(r).consumed * num(r.unit_cost), 0);
  const pending = progress.filter(c => !c.complete);
  const facts = [
    ['Items counted', `${counted.length} of ${rows.length}`],
    ['Categories completed', `${progress.length - pending.length} of ${progress.length}`],
    ['Items consumed', consumed.length],
    ['Est. consumption cost', `${BRAND_CURRENCY}${fmtMoney(value)}`]
  ];
  return (
    <Dialog
      title="Submit Shift" onClose={onClose} busy={busy}
      footer={<>
        <button type="button" className="store-btn store-btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="store-btn store-btn-primary" disabled={busy} onClick={onSubmit}>{busy ? 'Submitting…' : 'Submit Shift'}</button>
      </>}
    >
      <p className="sed-text">{shift} shift of <strong>{branchName}</strong>, {date}.</p>
      <dl className="sed-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {pending.length > 0 && (
        <p className="sed-warn">Not completed: {pending.map(c => c.name).join(', ')}. Items that were not counted keep their current stock.</p>
      )}
      <p className="sed-text">After submitting, the sheet is locked until it is reopened.</p>
    </Dialog>
  );
}

export function ReopenShiftDialog({ busy, onClose, onReopen }) {
  const [reason, setReason] = useState('');
  return (
    <Dialog
      title="Reopen Submitted Shift" onClose={onClose} busy={busy}
      footer={<>
        <button type="button" className="store-btn store-btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="store-btn store-btn-primary sae-danger" disabled={busy || !reason.trim()} onClick={() => onReopen(reason)}>{busy ? 'Reopening…' : 'Confirm Reopen'}</button>
      </>}
    >
      <label className="store-form-label" htmlFor="reopen-reason">Reason for reopening <span style={{ color: '#ef4444' }}>*</span></label>
      <textarea id="reopen-reason" className="store-form-input" style={{ height: 'auto' }} rows={3} value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Chicken was counted wrong" />
    </Dialog>
  );
}
