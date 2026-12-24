import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, Clock, PackageCheck, Send, Truck, Volume2, VolumeX, AlertTriangle, X } from 'lucide-react';

// Internal Branch alerts in the top bar and the sidebar. The data, counts and sounds are in
// utils/internalBranchAlerts.js (useInternalBranchAlerts, used once in the Layout).

const LEVEL_TEXT = { passed: 'Overdue', due: 'Due now', upcoming: 'Due soon' };

/** Top bar: the alert button with its dropdown, the NEED BY message and Pending Receiving. */
export function InternalBranchTopBar({ alerts, onOpen }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  if (!alerts?.enabled || !alerts.ready) return null;

  const go = (e, target) => { setOpen(false); onOpen(e, target); };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // One message, the most urgent first
  const message = alerts.overdueCount > 0
    ? { level: 'passed', text: `You have ${plural(alerts.overdueCount, 'request that needs', 'requests that need')} to be dispatched`, target: { tab: 'incoming', filter: 'overdue' } }
    : alerts.newCount > 0
      ? { level: 'new', text: `You have ${plural(alerts.newCount, 'new request', 'new requests')}`, target: { tab: 'incoming' } }
      : alerts.dueSoonCount > 0
        ? { level: alerts.needByLevel, text: `${plural(alerts.dueSoonCount, 'request is', 'requests are')} due soon (NEED BY)`, target: { tab: 'incoming', filter: 'overdue' } }
        : null;

  return (
    <div className="ib-alerts" ref={wrapRef}>
      {message && (
        <button type="button" className={`ib-alert-msg level-${message.level}`} onClick={e => go(e, message.target)} title="Open Incoming Requests">
          {message.level === 'new' ? <Truck size={14} /> : <AlertTriangle size={14} />}
          <span>{message.text}</span>
        </button>
      )}
      {alerts.receivingCount > 0 && (
        <button type="button" className="ib-receive-pill" onClick={e => go(e, { tab: 'receivals' })} title="Open Pending Receiving">
          <span className="ib-pulse-dot" aria-hidden="true" />
          <span>Pending Receiving: {alerts.receivingCount}</span>
        </button>
      )}
      <button
        type="button"
        className={`icon-btn ib-alert-btn${alerts.total > 0 ? ' has-alerts' : ''}${open ? ' active' : ''}`}
        onClick={(e) => { e.stopPropagation(); setOpen(o => !o); }}
        title="Internal Branch requests"
        aria-label={`Internal Branch requests: ${alerts.total} need attention`}
        aria-expanded={open}
      >
        <ArrowLeftRight size={19} strokeWidth={2.2} />
        {alerts.total > 0 && <span className={`notif-badge${alerts.overdueCount > 0 ? ' ib-badge-red' : ''}`}>{alerts.total > 99 ? '99+' : alerts.total}</span>}
      </button>

      {open && (
        <div className="ib-dropdown" role="dialog" aria-label="Internal Branch requests">
          <div className="ib-dd-head">
            <strong>Internal Branch</strong>
            <div className="ib-dd-head-actions">
              <button type="button" className="ib-dd-icon" onClick={alerts.toggleMute} title={alerts.muted ? 'Unmute alert sounds' : 'Mute alert sounds'} aria-label={alerts.muted ? 'Unmute alert sounds' : 'Mute alert sounds'}>
                {alerts.muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
              </button>
              <button type="button" className="ib-dd-icon" onClick={() => setOpen(false)} aria-label="Close"><X size={16} /></button>
            </div>
          </div>
          {alerts.soundBlocked && !alerts.muted && (
            <button type="button" className="ib-enable-sound" onClick={alerts.enableSound}>
              <Volume2 size={14} /> Your browser blocked the alert sound. Tap to enable sound.
            </button>
          )}
          <div className="ib-dd-sections">
            <button type="button" className="ib-dd-sec" onClick={e => go(e, { tab: 'incoming' })}>
              <Truck size={16} /><span>Incoming Requests</span>
              <em>{alerts.newCount > 0 ? `${alerts.newCount} new` : ''}</em><b>{alerts.pendingCount}</b>
            </button>
            <button type="button" className="ib-dd-sec" onClick={e => go(e, { tab: 'receivals' })}>
              <PackageCheck size={16} /><span>Pending Receiving</span><em /><b>{alerts.receivingCount}</b>
            </button>
            <button type="button" className="ib-dd-sec" onClick={e => go(e, { tab: 'incoming', filter: 'to_send' })}>
              <Send size={16} /><span>Requests To Send</span><em /><b>{alerts.toSendCount}</b>
            </button>
            <button type="button" className={`ib-dd-sec${alerts.overdueCount > 0 ? ' is-red' : ''}`} onClick={e => go(e, { tab: 'incoming', filter: 'overdue' })}>
              <Clock size={16} /><span>Overdue / NEED BY</span>
              <em>{alerts.dueSoonCount > 0 ? `${alerts.dueSoonCount} due soon` : ''}</em><b>{alerts.overdueCount}</b>
            </button>
          </div>
          <div className="ib-dd-recent">
            {alerts.recent.length === 0 ? (
              <div className="ib-dd-empty">No requests need attention.</div>
            ) : alerts.recent.map(r => (
              <button type="button" key={r.id} className="ib-dd-item" onClick={e => go(e, { tab: r.tab })}>
                <span className="ib-dd-item-main">
                  <strong>{r.dishes}</strong>
                  <small>#{r.code} · {r.tab === 'receivals' ? `from ${r.to}` : `for ${r.from}`} · {r.status}{r.isNew ? ' · New' : ''}</small>
                </span>
                <span className={`ib-needby${r.level ? ` level-${r.level}` : ''}`} title={r.level ? LEVEL_TEXT[r.level] : 'NEED BY'}>
                  <Clock size={11} /> {r.needBy}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Sidebar: the counts under the Internal Branch link (each opens its screen). */
export function InternalBranchSidebarCounts({ alerts, onOpen }) {
  if (!alerts?.enabled || !alerts.ready) return null;
  const rows = [
    { key: 'new', label: 'New Incoming', n: alerts.newCount, target: { tab: 'incoming' } },
    { key: 'receive', label: 'Pending To Receive', n: alerts.receivingCount, target: { tab: 'receivals' } },
    { key: 'send', label: 'Requests To Send', n: alerts.toSendCount, target: { tab: 'incoming', filter: 'to_send' } },
    { key: 'overdue', label: 'Overdue', n: alerts.overdueCount, target: { tab: 'incoming', filter: 'overdue' } }
  ].filter(r => r.n > 0);
  if (rows.length === 0) return null;
  return (
    <div className="ib-side-counts">
      {rows.map(r => (
        <button type="button" key={r.key} className={`ib-side-count is-${r.key}`} onClick={e => onOpen(e, r.target)}>
          <span>{r.label}</span><b>{r.n}</b>
        </button>
      ))}
    </div>
  );
}

/** Total for the badge on the sidebar link itself. */
export function InternalBranchNavBadge({ alerts }) {
  if (!alerts?.enabled || !alerts.ready || alerts.total === 0) return null;
  return <span className={`ib-nav-badge${alerts.overdueCount > 0 ? ' is-red' : ''}`}>{alerts.total > 99 ? '99+' : alerts.total}</span>;
}
