import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

// Previous / Next under a list that the server sends in pages (usePagedList).
export default function Pager({ list, loading, noun, onPage }) {
  if (!list || list.total === 0) return null;
  const { page, pages, total, limit } = list;
  return (
    <nav className="store-pager" aria-label={`Pages of ${noun}`}>
      <span className="store-pager-info">{(page - 1) * limit + 1}–{Math.min(page * limit, total)} of {total} {noun}</span>
      <button type="button" disabled={loading || page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft size={16} /> Previous</button>
      <span className="store-pager-page" aria-live="polite">Page {page} of {pages}</span>
      <button type="button" disabled={loading || page >= pages} onClick={() => onPage(page + 1)}>Next <ChevronRight size={16} /></button>
    </nav>
  );
}
