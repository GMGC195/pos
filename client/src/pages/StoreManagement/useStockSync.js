import { useEffect, useRef } from 'react';
import axios from '../../api';

const POLL_MS = 15000;

/**
 * Keeps an open screen in step with the stock: calls onChange when any stock changed
 * (another user, device or tab), checked every few seconds while the page is visible and at
 * once when it regains focus. The live host has no WebSockets, so this works by polling one
 * small value.
 */
export default function useStockSync(onChange) {
  const callbackRef = useRef(onChange);
  useEffect(() => { callbackRef.current = onChange; });

  useEffect(() => {
    let version = null;
    let stopped = false;
    let busy = false;
    const check = async () => {
      if (busy || document.visibilityState === 'hidden') return;
      busy = true;
      try {
        const res = await axios.get('/api/store/inventory/version');
        if (stopped) return;
        const next = res.data?.version;
        if (version !== null && next !== version) callbackRef.current?.();
        version = next;
      } catch {
        // offline or signed out: the next check tries again
      } finally {
        busy = false;
      }
    };
    check();
    const timer = setInterval(check, POLL_MS);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
}
