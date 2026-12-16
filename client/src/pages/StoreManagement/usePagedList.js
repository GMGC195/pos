import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import axios from '../../api';

const PAGE_SIZE = 20;

/** The value after it has not changed for a moment (a search that is being typed). */
export function useDebounced(value, ms = 300) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * One page of a server list (?page=&limit=20). A change of `params` goes back to page 1.
 * list = the server's answer { rows, total, page, pages, … }; null until the first one.
 */
export default function usePagedList(url, params) {
  const key = JSON.stringify(params);
  const [at, setAt] = useState({ key, page: 1 });
  const page = at.key === key ? at.page : 1;
  const [list, setList] = useState(null);
  const [loading, setLoading] = useState(true);
  const loadIdRef = useRef(0);

  const reload = useCallback(async () => {
    const loadId = ++loadIdRef.current;
    setLoading(true);
    try {
      const { data } = await axios.get(url, { params: { ...JSON.parse(key), page, limit: PAGE_SIZE } });
      if (loadId === loadIdRef.current) setList(data);
    } catch (err) {
      console.error(`Error fetching ${url}:`, err);
      if (loadId === loadIdRef.current) toast.error(err.response?.data?.error || 'Failed to load the list');
    } finally {
      if (loadId === loadIdRef.current) setLoading(false);
    }
  }, [url, key, page]);
  useEffect(() => { reload(); }, [reload]);

  const setPage = useCallback((next) => setAt({ key, page: next }), [key]);
  return { list, loading, setPage, reload };
}
