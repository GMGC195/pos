import { useEffect, useState } from 'react';

const QUERY = '(max-width: 767px)';

/** True on phone-sized screens (the same limit as the styles). */
export default function usePhone() {
  const [phone, setPhone] = useState(() => window.matchMedia(QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(QUERY);
    const on = () => setPhone(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return phone;
}
