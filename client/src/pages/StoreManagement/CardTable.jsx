import React, { useLayoutEffect, useRef } from 'react';

/**
 * A table that becomes one card per row on phones (see .card-table in storeManagement.css).
 * Every cell gets its column heading as data-label, which the card shows beside the value.
 */
export default function CardTable({ className = '', children, ...rest }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const heads = Array.from(ref.current.querySelectorAll('thead th')).map(th => th.textContent.trim());
    ref.current.querySelectorAll('tbody > tr').forEach(tr => {
      Array.from(tr.children).forEach((td, i) => {
        if (td.colSpan > 1) td.removeAttribute('data-label');
        else td.setAttribute('data-label', heads[i] || '');
      });
    });
  });
  return <table ref={ref} className={`${className} card-table`.trim()} {...rest}>{children}</table>;
}
