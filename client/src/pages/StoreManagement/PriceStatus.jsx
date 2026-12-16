import React from 'react';
import { num } from './stockMath';

const LABEL = { HIGH: 'Price went up', LOW: 'Price went down', EQUAL: 'Same price' };

/** 'HIGH' | 'LOW' | 'EQUAL' for two prices per stock unit, or null when one of them is missing. */
export const priceStatus = (previous, latest) => {
  if (!(num(previous) > 0) || !(num(latest) > 0)) return null;
  if (num(latest) > num(previous)) return 'HIGH';
  return num(latest) < num(previous) ? 'LOW' : 'EQUAL';
};

// HIGH / LOW / EQUAL. Only an increase gets the blinking dot.
export default function PriceStatus({ status }) {
  if (!LABEL[status]) return null;
  return (
    <span className={`price-status is-${status.toLowerCase()}`} title={LABEL[status]}>
      {status === 'HIGH' && <i className="price-dot" aria-hidden="true" />}{status}
    </span>
  );
}
