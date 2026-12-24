import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, RefreshCw, X } from 'lucide-react';
import toast from 'react-hot-toast';
import axios from '../api';

// The statuses the existing Admin status override accepts (PUT /transfers/:id/admin-status).
// That endpoint sets the item quantities to match the new status and writes the audit log
// (who, previous status, new status, reason, time); nothing is calculated here.
const ADMIN_TRANSFER_STATUSES = ['Pending', 'Accepted', 'Ready to Process', 'Dispatched', 'Received', 'Completed', 'Cancelled', 'Rejected'];

const STATUS_HINT = {
  Pending: 'Accepted, dispatched and received quantities are cleared; the request waits for the supplying branch again.',
  Accepted: 'Dispatch and receiving are cleared; accepted quantities stay (or become the requested quantity).',
  'Ready to Process': 'Dispatch and receiving are cleared; the request is ready to be prepared and sent.',
  Dispatched: 'Items count as sent and wait at the requesting branch; received quantities are cleared.',
  Received: 'Items count as fully received (received = dispatched).',
  Completed: 'Items count as fully received and the request is closed.',
  Cancelled: 'The request is cancelled. Quantities stay as recorded.',
  Rejected: 'The request is rejected. Quantities stay as recorded.'
};

const wordCount = (s) => s.trim().split(/\s+/).filter(Boolean).length;

/** Admin / Developer only: change a transfer's status, with a confirmation step. */
export default function ModifyTransferStatusModal({ transfer, onClose, onChanged }) {
  const options = ADMIN_TRANSFER_STATUSES.filter(s => s !== transfer.status);
  const [next, setNext] = useState(options[0] || '');
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);

  const mutation = useMutation({
    mutationFn: () => axios.put(`/api/internal-branch/transfers/${transfer.id}/admin-status`, { status: next, reason: reason.trim() }).then(r => r.data),
    onSuccess: (updated) => {
      toast.success(`Status changed: ${transfer.status} → ${next}`);
      onChanged?.(updated);
      onClose();
    },
    onError: (err) => {
      setConfirming(false);
      toast.error(err.response?.data?.error || 'Failed to update transfer status.');
    }
  });

  const reasonOk = wordCount(reason) >= 3;
  const busy = mutation.isPending;
  const close = () => { if (!busy) onClose(); };

  return createPortal(
    <div className="ibt-modal-overlay" onClick={close} role="presentation">
      <div className="ibt-modal" role="dialog" aria-modal="true" aria-labelledby="ibt-modify-status-title" onClick={e => e.stopPropagation()}>
        <div className="ibt-modal-head">
          <h3 id="ibt-modify-status-title">Modify Status · #{transfer.transfer_id || transfer.id}</h3>
          <button type="button" className="ibt-modal-x" onClick={close} aria-label="Close" disabled={busy}><X size={18} /></button>
        </div>

        {!confirming ? (
          <div className="ibt-modal-body">
            <div className="ibt-status-current">Current status: <strong>{transfer.status}</strong></div>
            <label className="ibt-field">
              New status
              <select value={next} onChange={e => setNext(e.target.value)}>
                {options.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            {next && <p className="ibt-hint">{STATUS_HINT[next]}</p>}
            <label className="ibt-field">
              Reason (at least three words)
              <textarea rows={2} value={reason} onChange={e => setReason(e.target.value)} placeholder="Why is the status changing?" />
            </label>
          </div>
        ) : (
          <div className="ibt-modal-body">
            <div className="ibt-confirm-box">
              <AlertTriangle size={20} />
              <div>
                <div className="ibt-confirm-change">
                  <span>{transfer.status}</span><ArrowRight size={14} /><strong>{next}</strong>
                </div>
                <p>{STATUS_HINT[next]}</p>
                <p className="ibt-confirm-reason">Reason: {reason.trim()}</p>
                <p>This change is saved in the audit log with your name and the time.</p>
              </div>
            </div>
          </div>
        )}

        <div className="ibt-modal-foot">
          {!confirming ? (
            <>
              <button type="button" className="ibt-btn" onClick={close}>Cancel</button>
              <button type="button" className="ibt-btn ibt-btn-primary" disabled={!next || !reasonOk} onClick={() => setConfirming(true)}
                title={reasonOk ? '' : 'Enter a reason of at least three words'}>
                Continue
              </button>
            </>
          ) : (
            <>
              <button type="button" className="ibt-btn" onClick={() => setConfirming(false)} disabled={busy}>Back</button>
              <button type="button" className="ibt-btn ibt-btn-danger" disabled={busy} onClick={() => !busy && mutation.mutate()}>
                {busy && <RefreshCw size={14} className="spin" />} Confirm Change
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
