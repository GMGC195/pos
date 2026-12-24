import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import axios from '../api';
import { socket } from '../socket';
import { playIncomingTransferAlert, playDispatchedAlert, unlockAudio, isAudioBlocked } from './audioAlert';

// Internal Branch alerts for the top bar and the sidebar (every screen, the Order Taking screen
// included). Read-only: the same lists and branch scope as the Internal Branch page
// (GET /api/internal-branch/transfers?tab=incoming | receivals), refreshed by the existing
// socket events. Nothing here changes a request.

export const IB_ROLES = ['developer', 'admin', 'management', 'cashier', 'order taker'];

// Accepted / being prepared, not sent yet
const TO_SEND = ['Accepted', 'Partially Accepted', 'In Progress', 'Ready to Process', 'Ready for Dispatch', 'Partially Ready'];
// Not dispatched at all yet: these can be late for NEED BY
const NOT_DISPATCHED = ['Pending', ...TO_SEND];
const RECEIVING = ['Dispatched', 'In-Transit', 'Partially Received', 'Partially Dispatched'];

// NEED BY levels, from the request's expected delivery time (the page's countdown uses the same
// time and the same 10-minute warning): upcoming within 30 minutes, due within 10, passed.
const UPCOMING_MS = 30 * 60 * 1000;
const DUE_MS = 10 * 60 * 1000;

const VIEWED_KEY = 'ibViewedIncoming';
const MUTE_KEY = 'ibAlertsMuted';

const readViewed = () => {
  try { return new Set(JSON.parse(localStorage.getItem(VIEWED_KEY) || '[]').map(String)); } catch { return new Set(); }
};

/** Mark incoming requests as seen (the Incoming Requests screen calls this for what it shows). */
export function markIncomingViewed(ids) {
  const seen = readViewed();
  let changed = false;
  ids.forEach(id => { const k = String(id); if (!seen.has(k)) { seen.add(k); changed = true; } });
  if (!changed) return;
  localStorage.setItem(VIEWED_KEY, JSON.stringify([...seen].slice(-500)));
  window.dispatchEvent(new Event('ib-viewed-changed'));
}

const needByLevel = (t, now) => {
  if (!NOT_DISPATCHED.includes(t.status) || !t.expected_delivery_at) return null;
  const left = new Date(t.expected_delivery_at).getTime() - now;
  if (!Number.isFinite(left)) return null;
  if (left <= 0) return 'passed';
  if (left <= DUE_MS) return 'due';
  if (left <= UPCOMING_MS) return 'upcoming';
  return null;
};

/** The quick filters the alerts open on the Incoming Requests screen. */
export function matchesAlertFilter(t, filter, now = Date.now()) {
  if (filter === 'to_send') return TO_SEND.includes(t.status);
  if (filter === 'overdue') return needByLevel(t, now) !== null;
  return true;
}
export const ALERT_FILTER_LABEL = { to_send: 'Requests To Send', overdue: 'Overdue / NEED BY' };

const dishSummary = (t) => {
  const names = (t.items || []).map(i => i?.dish_name).filter(Boolean);
  if (names.length === 0) return `Request #${t.transfer_id || t.id}`;
  return names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ');
};

const needByText = (t) => {
  if (t.expected_delivery_at) {
    const d = new Date(t.expected_delivery_at);
    if (!Number.isNaN(d.getTime())) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return t.needed_by_time || 'ASAP';
};

const uniq = (rows) => {
  const seen = new Set();
  return (Array.isArray(rows) ? rows : []).filter(t => t && t.id && !seen.has(t.id) && seen.add(t.id));
};

/** One instance (in the Layout): the counts, sounds and the list for the dropdown. */
export function useInternalBranchAlerts(user, { onInternalBranchPage = false } = {}) {
  const role = String(user?.role || '').trim().toLowerCase();
  const enabled = !!user && IB_ROLES.includes(role);
  const userKey = `${user?.id || ''}-${user?.branch || ''}`;
  const queryClient = useQueryClient();

  const incomingQ = useQuery({
    queryKey: ['ibAlerts', 'incoming', userKey],
    queryFn: () => axios.get('/api/internal-branch/transfers', { params: { tab: 'incoming' } }).then(r => r.data),
    enabled, refetchInterval: 60 * 1000, refetchOnWindowFocus: true, staleTime: 15 * 1000, retry: 1
  });
  const receiveQ = useQuery({
    queryKey: ['ibAlerts', 'receivals', userKey],
    queryFn: () => axios.get('/api/internal-branch/transfers', { params: { tab: 'receivals' } }).then(r => r.data),
    enabled, refetchInterval: 60 * 1000, refetchOnWindowFocus: true, staleTime: 15 * 1000, retry: 1
  });

  // Live: any Internal Branch socket event refreshes the counts (once per burst of events)
  useEffect(() => {
    if (!enabled || !socket) return undefined;
    let timer = null;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => queryClient.invalidateQueries({ queryKey: ['ibAlerts'] }), 600);
    };
    const events = ['internal_transfer_created', 'internal_transfer_dispatched', 'internal_transfer_received', 'internal_transfer_cancelled',
      'internal_transfer_updated', 'internal_transfer_ready', 'internal_transfer_item_accepted', 'internal_transfer_item_rejected',
      'internal_transfer_request_modified', 'internal_transfer_time_updated', 'internal_transfer_time_approved',
      'internal_transfer_extension_accepted', 'internal_transfers_refresh'];
    events.forEach(e => socket.on(e, refresh));
    return () => { clearTimeout(timer); events.forEach(e => socket.off(e, refresh)); };
  }, [enabled, queryClient]);

  // The clock for the NEED BY levels
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return undefined;
    const id = setInterval(() => setNow(Date.now()), 30 * 1000);
    return () => clearInterval(id);
  }, [enabled]);

  const [viewed, setViewed] = useState(readViewed);
  useEffect(() => {
    const update = () => setViewed(readViewed());
    window.addEventListener('ib-viewed-changed', update);
    window.addEventListener('storage', update);
    return () => { window.removeEventListener('ib-viewed-changed', update); window.removeEventListener('storage', update); };
  }, []);

  const data = useMemo(() => {
    const incoming = uniq(incomingQ.data);
    const receiving = uniq(receiveQ.data).filter(t => RECEIVING.includes(t.status));
    const pending = incoming.filter(t => t.status === 'Pending');
    const fresh = pending.filter(t => !viewed.has(String(t.id)));
    const toSend = incoming.filter(t => TO_SEND.includes(t.status));
    const leveled = incoming.map(t => ({ t, level: needByLevel(t, now) })).filter(x => x.level);
    const overdue = leveled.filter(x => x.level === 'passed').map(x => x.t);
    const dueSoon = leveled.filter(x => x.level !== 'passed');
    const worst = overdue.length ? 'passed' : dueSoon.some(x => x.level === 'due') ? 'due' : dueSoon.length ? 'upcoming' : null;
    // The badge counts each request once, whatever lists it is in
    const attention = new Set([...fresh, ...toSend, ...overdue, ...receiving].map(t => t.id));
    const levelOf = new Map(leveled.map(x => [x.t.id, x.level]));
    const recent = [...fresh, ...overdue, ...dueSoon.map(x => x.t), ...toSend, ...receiving]
      .filter((t, i, arr) => arr.findIndex(x => x.id === t.id) === i)
      .slice(0, 6)
      .map(t => ({
        id: t.id, code: t.transfer_id || t.id, dishes: dishSummary(t), needBy: needByText(t),
        level: levelOf.get(t.id) || null, status: t.status, from: t.from_branch, to: t.to_branch,
        tab: RECEIVING.includes(t.status) && receiving.some(r => r.id === t.id) ? 'receivals' : 'incoming',
        isNew: fresh.some(f => f.id === t.id)
      }));
    return {
      ready: incomingQ.isSuccess || receiveQ.isSuccess,
      newCount: fresh.length, pendingCount: pending.length, toSendCount: toSend.length,
      overdueCount: overdue.length, dueSoonCount: dueSoon.length, needByLevel: worst,
      receivingCount: receiving.length, total: attention.size, recent,
      freshIds: fresh.map(t => t.id), pendingIds: pending.map(t => t.id), receivingIds: receiving.map(t => t.id)
    };
  }, [incomingQ.data, receiveQ.data, incomingQ.isSuccess, receiveQ.isSuccess, viewed, now]);

  // Sounds: once per new request / new shipment to receive. What is already there when the
  // page loads never sounds, so a refresh is silent. Muted: no sound, counts still update.
  const [muted, setMuted] = useState(() => localStorage.getItem(MUTE_KEY) === '1');
  const [soundBlocked, setSoundBlocked] = useState(false);
  const known = useRef({ incoming: null, receiving: null });
  useEffect(() => {
    if (!incomingQ.isSuccess) return;
    const ids = new Set(data.pendingIds);
    if (known.current.incoming === null) { known.current.incoming = ids; return; }
    const added = [...ids].filter(id => !known.current.incoming.has(id));
    added.forEach(id => known.current.incoming.add(id));
    // On the Internal Branch page its own alert sounds for a new request
    if (added.length > 0 && !muted && !onInternalBranchPage) {
      if (isAudioBlocked()) setSoundBlocked(true);
      playIncomingTransferAlert();
    }
  }, [data.pendingIds, incomingQ.isSuccess, muted, onInternalBranchPage]);
  useEffect(() => {
    if (!receiveQ.isSuccess) return;
    const ids = new Set(data.receivingIds);
    if (known.current.receiving === null) { known.current.receiving = ids; return; }
    const added = [...ids].filter(id => !known.current.receiving.has(id));
    added.forEach(id => known.current.receiving.add(id));
    if (added.length > 0 && !muted && !onInternalBranchPage) {
      if (isAudioBlocked()) setSoundBlocked(true);
      playDispatchedAlert();
    }
  }, [data.receivingIds, receiveQ.isSuccess, muted, onInternalBranchPage]);

  // The first tap anywhere allows sound (browsers block it until then)
  useEffect(() => {
    if (!enabled) return undefined;
    const unlock = () => unlockAudio().then(ok => { if (ok) setSoundBlocked(false); });
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => { window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); };
  }, [enabled]);

  const toggleMute = () => setMuted(m => {
    const next = !m;
    localStorage.setItem(MUTE_KEY, next ? '1' : '0');
    if (!next) unlockAudio().then(ok => { if (ok) { setSoundBlocked(false); playIncomingTransferAlert(); } });
    return next;
  });
  const enableSound = () => unlockAudio().then(ok => { setSoundBlocked(!ok); if (ok) playIncomingTransferAlert(); });

  return { enabled, ...data, muted, toggleMute, soundBlocked, enableSound };
}

