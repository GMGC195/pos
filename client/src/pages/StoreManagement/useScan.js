import { useCallback, useEffect, useRef, useState } from 'react';
import axios from '../../api';
import { errorText, readDocument, readPages } from './scan';

/**
 * Scanning for one dialog. status: { ready, used, limit, max_pages } of the server, null while it
 * loads. scan(kind, files) resolves to the rows that were read, or null after a problem (then
 * `error` says what it is; scanning again goes on where it stopped).
 */
export default function useScan() {
  const [status, setStatus] = useState(null);
  const [progress, setProgress] = useState(''); // what is being done now; '' = nothing
  const [error, setError] = useState('');
  const cacheRef = useRef(new Map());
  const runRef = useRef(0);

  useEffect(() => {
    const run = runRef;
    axios.get('/api/store/ocr').then(r => setStatus(r.data)).catch(err => setError(errorText(err, 'The scan settings could not be loaded.')));
    return () => { run.current += 1; };
  }, []);

  const stop = useCallback(() => { runRef.current += 1; setProgress(''); }, []);

  const scan = useCallback(async (kind, files) => {
    const run = ++runRef.current;
    const isStopped = () => run !== runRef.current;
    setError('');
    setProgress('Opening the files…');
    try {
      const pages = await readPages(files, {
        maxPages: status?.max_pages || 30, cache: cacheRef.current, isStopped,
        onProgress: ({ page, pages: all }) => { if (!isStopped()) setProgress(`Reading page ${page} of ${all}…`); }
      });
      if (!pages) return null;
      setProgress('Finding the items…');
      const result = await readDocument(kind, pages);
      return isStopped() ? null : result;
    } catch (err) {
      console.error('Scan failed:', err);
      if (!isStopped()) setError(errorText(err, 'The files could not be read.'));
      return null;
    } finally {
      if (!isStopped()) setProgress('');
    }
  }, [status]);

  return { status, progress, error, scan, stop };
}
