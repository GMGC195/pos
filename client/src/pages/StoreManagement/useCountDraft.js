import { useCallback, useEffect, useRef, useState } from 'react';
import axios from '../../api';

const WAIT_MS = 700;
const RETRY_MS = 8000;

// One after the other, also across pages: loading a sheet waits until its last change is kept.
let queue = Promise.resolve();
export const draftsSettled = () => queue;

/**
 * Keeps what is typed on a counting sheet on the server while it is being typed, so it can be
 * continued later and on another device. It never changes stock.
 * status: '' | 'saving' | 'saved' | 'error'
 */
export default function useCountDraft() {
  const [status, setStatus] = useState('');
  const pendingRef = useRef(null); // the newest body that is not on the server yet
  const timerRef = useRef(null);
  const aliveRef = useRef(true);
  const flushRef = useRef(null);

  const flush = useCallback(() => {
    clearTimeout(timerRef.current);
    queue = queue.then(async () => {
      const body = pendingRef.current;
      if (!body) return true;
      try {
        await axios.put('/api/store/entries/draft', body);
        if (pendingRef.current === body) pendingRef.current = null;
        if (aliveRef.current && !pendingRef.current) setStatus('saved');
        return true;
      } catch {
        if (aliveRef.current) {
          setStatus('error');
          clearTimeout(timerRef.current);
          timerRef.current = setTimeout(() => flushRef.current?.(), RETRY_MS);
        }
        return false;
      }
    });
    return queue;
  }, []);

  const keep = useCallback((body) => {
    pendingRef.current = body;
    setStatus('saving');
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(flush, WAIT_MS);
  }, [flush]);

  const cancel = useCallback(() => {
    clearTimeout(timerRef.current);
    pendingRef.current = null;
    setStatus('');
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    flushRef.current = flush;
    const onHide = () => { if (document.visibilityState === 'hidden' && pendingRef.current) flush(); };
    const onUnload = (e) => {
      if (!pendingRef.current) return;
      flush();
      e.preventDefault();
      e.returnValue = '';
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      aliveRef.current = false;
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('beforeunload', onUnload);
      if (pendingRef.current) flush();
      clearTimeout(timerRef.current);
    };
  }, [flush]);

  return { status, keep, flush, cancel };
}
