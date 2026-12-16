import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import axios from '../../api';
import { errorText } from './scan';

const LANGUAGES = { name: 'en', urdu_name: 'ur', arabic_name: 'ar' };
const NAMES = Object.keys(LANGUAGES);
const VALUES = ['row_no', 'item_code', ...NAMES, 'category', 'primary_unit', 'secondary_unit', 'conversion_ratio', 'min_stock', 'max_stock', 'branches', 'status', 'auto'];
const BATCH = 50; // names per translation request
const toSend = (row) => Object.fromEntries(VALUES.map(k => [k, row[k]]));

/** 'skipped', 'invalid', 'check' (read by a scan and not confirmed yet) or 'ready'. */
export const stateOf = (row) => {
  if (row.skip) return 'skipped';
  if (!row.result?.valid) return 'invalid';
  return row.doubts?.length > 0 ? 'check' : 'ready';
};

/**
 * The rows of an item import between reading the file and saving. The server checks them
 * (row.result) and nothing is saved before save(). Missing languages are translated first.
 */
export default function useItemImport({ onImported }) {
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(''); // what is being done now; '' = nothing
  const [note, setNote] = useState('');
  const [saved, setSaved] = useState(0);
  const runRef = useRef(0);
  const idRef = useRef(0);
  useEffect(() => { const run = runRef; return () => { run.current += 1; }; }, []);

  const applyResults = (list, results) => list.map((row, i) => {
    const result = results[i];
    // A name in the wrong language column was moved by the server
    return { ...row, ...Object.fromEntries(NAMES.map(f => [f, result.values[f]])), result };
  });
  // Skipped rows are left out of the check, so that they do not count as duplicates
  const check = async (list) => {
    const active = list.filter(r => !r.skip);
    if (active.length === 0) return list;
    const { data } = await axios.post('/api/store/items/import/preview', { rows: active.map(toSend) });
    const checked = new Map(applyResults(active, data.rows).map(r => [r.id, r]));
    return list.map(r => checked.get(r.id) || r);
  };

  const translateMissing = async (list, isStopped) => {
    const jobs = list.filter(r => !r.skip && r.result?.missing_names.length > 0).map(r => {
      const from = NAMES.find(f => r[f]);
      return { id: r.id, text: r[from], source: LANGUAGES[from], targets: r.result.missing_names.map(f => LANGUAGES[f]) };
    });
    const found = new Map();
    for (let i = 0; i < jobs.length; i += BATCH) {
      if (isStopped()) return null;
      setBusy(`Translating names: ${i} of ${jobs.length}…`);
      const part = jobs.slice(i, i + BATCH);
      const { data } = await axios.post('/api/store/translate/batch', { items: part.map(({ text, source, targets }) => ({ text, source, targets })) });
      part.forEach((job, n) => found.set(job.id, data.results[n]));
      if (data.failed > 0) {
        setNote(`Some names could not be translated (${data.reason}). You can type them with Edit, or save the items with the names they have.`);
        break;
      }
    }
    return list.map(r => {
      const got = NAMES.filter(f => !r[f] && found.get(r.id)?.[LANGUAGES[f]]);
      return got.length === 0 ? r : { ...r, ...Object.fromEntries(got.map(f => [f, found.get(r.id)[LANGUAGES[f]]])), auto: [...(r.auto || []), ...got] };
    });
  };

  // Check, translate what is missing, check again
  const process = async (list, { translate = true } = {}) => {
    const run = ++runRef.current;
    const isStopped = () => run !== runRef.current;
    setBusy('Checking the rows…');
    if (list.every(r => r.result)) setRows(list); // a removed or saved row leaves the screen at once
    try {
      let next = await check(list);
      if (isStopped()) return;
      setRows(next);
      if (translate && next.some(r => !r.skip && r.result?.missing_names.length > 0)) {
        let translated = null;
        try {
          translated = await translateMissing(next, isStopped);
        } catch (err) {
          setNote(`The names could not be translated: ${errorText(err, 'the service did not answer')}`);
        }
        if (isStopped()) return;
        if (translated) {
          setBusy('Checking the rows…');
          next = await check(translated);
          if (!isStopped()) setRows(next);
        }
      }
    } catch (err) {
      if (!isStopped()) {
        setRows(list);
        toast.error(errorText(err, 'The rows could not be checked'));
      }
    } finally {
      if (!isStopped()) setBusy('');
    }
  };

  const start = (list) => {
    setNote('');
    setSaved(0);
    return process(list.map(r => ({ auto: [], ...r, id: ++idRef.current })));
  };
  /** Stop translating: the rows stay with the names they have. */
  const stop = () => { runRef.current += 1; setBusy(''); };
  const clear = () => { stop(); setRows([]); setNote(''); };

  const change = (id, values) => process(rows.map(r => (r.id === id ? { ...r, ...values, doubts: [] } : r)));
  const confirm = (id) => setRows(prev => prev.map(r => (r.id === id ? { ...r, doubts: [] } : r)));
  const skip = (id, on) => process(rows.map(r => (r.id === id ? { ...r, skip: on } : r)), { translate: false });
  const remove = (id) => process(rows.filter(r => r.id !== id), { translate: false });

  /** Save these rows: all of them, or none. Resolves to true when they are saved. */
  const save = async (list) => {
    if (list.length === 0 || busy) return false;
    setBusy(`Saving ${list.length} ${list.length === 1 ? 'item' : 'items'}…`);
    const ids = new Set(list.map(r => r.id));
    try {
      const { data } = await axios.post('/api/store/items/import', { rows: list.map(toSend) });
      toast.success(`${data.count} ${data.count === 1 ? 'item' : 'items'} saved`);
      setSaved(n => n + data.count);
      onImported();
      await process(rows.filter(r => !ids.has(r.id)), { translate: false });
      return true;
    } catch (err) {
      const results = err.response?.status === 409 && err.response.data.rows;
      if (results) {
        const checked = new Map(applyResults(list, results).map(r => [r.id, r]));
        setRows(prev => prev.map(r => checked.get(r.id) || r));
      }
      toast.error(errorText(err, 'The items could not be saved. Nothing was saved.'));
      setBusy('');
      return false;
    }
  };
  /** A row that was saved with the normal item form. */
  const savedOutside = (id) => { setSaved(n => n + 1); onImported(); return process(rows.filter(r => r.id !== id), { translate: false }); };

  return { rows, busy, note, saved, start, stop, clear, change, confirm, skip, remove, save, savedOutside };
}
