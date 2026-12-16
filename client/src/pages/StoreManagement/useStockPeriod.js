import { useCallback, useEffect, useRef, useState } from 'react';
import axios from '../../api';
import { getSaudiTodayDate } from '../../utils/timezone';

const shiftDate = (date, days) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * A reporting period (Total / Today / Weekly / Monthly / Custom) and the server's figures in it:
 * of every item of a branch, or of one item. `params` are added to every request; without them
 * (null) nothing is loaded. Changing the period only changes what is shown.
 */
export default function useStockPeriod({ url, params: fixed, refreshKey, initialPeriod = 'total' }) {
  const [period, setPeriodState] = useState(initialPeriod);
  const [date, setDate] = useState(() => getSaudiTodayDate()); // any day of the chosen week / month
  const [from, setFrom] = useState(() => getSaudiTodayDate());
  const [to, setTo] = useState(() => getSaudiTodayDate());
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const loadIdRef = useRef(0);
  const fixedKey = fixed ? JSON.stringify(fixed) : '';
  const key = [url, fixedKey, period, date, from, to].join('|');

  const load = useCallback(async () => {
    const loadId = ++loadIdRef.current;
    const params = { ...JSON.parse(fixedKey), period };
    if (period === 'week' || period === 'month') params.date = date;
    if (period === 'custom') Object.assign(params, { from, to });
    try {
      const res = await axios.get(url, { params });
      if (loadId !== loadIdRef.current) return;
      setData({ ...res.data, key });
      setError('');
    } catch (err) {
      if (loadId !== loadIdRef.current) return;
      setData(null);
      setError(err.response?.data?.error || 'Failed to load the stock summary');
    }
  }, [url, fixedKey, period, date, from, to, key]);

  useEffect(() => { if (fixedKey) load(); }, [load, refreshKey, fixedKey]);

  // Never the figures of one period under the name of another while loading
  const current = data && data.key === key ? data : null;
  return {
    period, date, from, to, setFrom, setTo, error, current, reload: load,
    latest: data, // of the period shown before, while another one loads
    isTotal: period === 'total',
    isPast: !!current?.to && current.to < current.today,
    atCurrent: !!current?.to && current.to >= current.today,
    setPeriod: (next) => { setPeriodState(next); setDate(getSaudiTodayDate()); },
    pickDate: setDate,
    move: (dir) => setDate(d => {
      if (period === 'week') return shiftDate(d, 7 * dir);
      return dir < 0 ? shiftDate(`${d.slice(0, 7)}-01`, -1) : `${shiftDate(`${d.slice(0, 7)}-28`, 5).slice(0, 7)}-01`;
    })
  };
}
