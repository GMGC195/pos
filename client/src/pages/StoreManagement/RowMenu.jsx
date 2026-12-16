import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreVertical } from 'lucide-react';

// Three-dot (⋮) menu of a row. items: [{ label, icon, onClick, danger }]. The list is drawn over
// the page, so a scrolling table never cuts it off.
export default function RowMenu({ label, items, disabled }) {
  const [place, setPlace] = useState(null);
  const buttonRef = useRef(null);
  const listRef = useRef(null);

  useEffect(() => {
    if (!place) return undefined;
    const close = (e) => {
      if (listRef.current?.contains(e.target) || buttonRef.current?.contains(e.target)) return;
      setPlace(null);
    };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      setPlace(null);
      buttonRef.current?.focus();
    };
    listRef.current?.querySelector('button')?.focus({ preventScroll: true });
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [place]);

  const toggle = () => {
    if (place) { setPlace(null); return; }
    const r = buttonRef.current.getBoundingClientRect();
    const right = Math.max(8, window.innerWidth - r.right);
    const height = items.length * 42 + 8;
    setPlace(r.bottom + height > window.innerHeight ? { right, bottom: window.innerHeight - r.top + 4 } : { right, top: r.bottom + 4 });
  };

  return (
    <>
      <button ref={buttonRef} type="button" className="row-menu-btn" disabled={disabled} onClick={toggle} aria-haspopup="menu" aria-expanded={!!place} aria-label={label} title="Actions">
        <MoreVertical size={18} />
      </button>
      {place && createPortal(
        <div ref={listRef} className="row-menu" role="menu" style={place}>
          {items.map(it => (
            <button key={it.label} type="button" role="menuitem" className={it.danger ? 'is-danger' : ''} onClick={() => { setPlace(null); it.onClick(); }}>
              {it.icon}{it.label}
            </button>
          ))}
        </div>,
        document.body
      )}
    </>
  );
}
