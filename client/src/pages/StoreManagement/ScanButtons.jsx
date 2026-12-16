import React, { useRef } from 'react';
import { Camera, FileText, Image as ImageIcon } from 'lucide-react';

/** Camera / Gallery / PDF. onFiles receives the chosen files. */
export default function ScanButtons({ disabled, onFiles, testId = 'inv' }) {
  const camera = useRef(null);
  const gallery = useRef(null);
  const pdf = useRef(null);
  const choose = (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length > 0) onFiles(files);
  };
  return (
    <div className="inv-buttons">
      <button type="button" disabled={disabled} onClick={() => camera.current.click()}><Camera size={18} /> Camera</button>
      <button type="button" disabled={disabled} onClick={() => gallery.current.click()}><ImageIcon size={18} /> Gallery</button>
      <button type="button" disabled={disabled} onClick={() => pdf.current.click()}><FileText size={18} /> PDF</button>
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={choose} data-testid={`${testId}-camera`} />
      <input ref={gallery} type="file" accept="image/*" multiple hidden onChange={choose} data-testid={`${testId}-gallery`} />
      <input ref={pdf} type="file" accept="application/pdf,.pdf" multiple hidden onChange={choose} data-testid={`${testId}-pdf`} />
    </div>
  );
}
