import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { FileText, X } from 'lucide-react';
import axios from '../../api';
import ScanButtons from './ScanButtons';
import { isPdf, prepareFile } from './invoiceImage';

const MAX_MB = 10;

/** Upload files to a saved purchase or draft; returns its attachments. */
export async function uploadInvoiceFiles(purchaseId, files) {
  const form = new FormData();
  files.forEach(f => form.append('files', f, f.name));
  const res = await axios.post(`/api/store/purchases/${purchaseId}/attachments`, form);
  return res.data.attachments;
}

function Tile({ name, url, pdf, missing, onOpen, onRemove }) {
  const picture = pdf ? <FileText size={26} /> : (url && <img src={url} alt={name} />);
  return (
    <div className="inv-file">
      {pdf && url ? (
        <a className="inv-open" href={url} target="_blank" rel="noreferrer" title={`Open ${name}`}>{picture}</a>
      ) : (
        <button type="button" className="inv-open" onClick={onOpen} disabled={!url} title={`Open ${name}`}>{missing ? 'Not found' : (picture || '…')}</button>
      )}
      <span className="inv-name">{name}</span>
      {onRemove && <button type="button" className="inv-remove" onClick={onRemove} aria-label={`Remove ${name}`}><X size={14} /></button>}
    </div>
  );
}

function PendingTile({ file, onOpen, onRemove }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return <Tile name={file.name} url={url} pdf={isPdf(file)} onOpen={() => onOpen({ url, name: file.name })} onRemove={onRemove} />;
}

// A saved file is only sent to signed-in users, so it is fetched with the login and shown from memory.
function SavedTile({ file, onOpen, onRemove }) {
  const [url, setUrl] = useState('');
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let u = '';
    let gone = false;
    axios.get(`/api/store/purchases/attachments/${file.id}`, { responseType: 'blob' })
      .then(r => { if (!gone) { u = URL.createObjectURL(r.data); setUrl(u); } })
      .catch(() => { if (!gone) setMissing(true); });
    return () => { gone = true; if (u) URL.revokeObjectURL(u); };
  }, [file.id]);
  return <Tile name={file.file_name} url={url} missing={missing} pdf={file.mime_type === 'application/pdf'} onOpen={() => onOpen({ url, name: file.file_name })} onRemove={onRemove} />;
}

/**
 * Invoice of a purchase: files already saved, files waiting for the save, and (with onAdd) the
 * Camera / Gallery / PDF buttons.
 */
export default function InvoiceFiles({ saved = [], pending = [], onAdd, onRemovePending, onRemoveSaved, busy = false }) {
  const [open, setOpen] = useState(null);
  const [preparing, setPreparing] = useState(false);

  const choose = async (picked) => {
    setPreparing(true);
    const files = await Promise.all(picked.map(prepareFile));
    setPreparing(false);
    const fine = files.filter(f => f.size <= MAX_MB * 1024 * 1024);
    if (fine.length < files.length) toast.error(`A file can be at most ${MAX_MB} MB`);
    if (fine.length > 0) onAdd(fine);
  };
  const disabled = busy || preparing;

  return (
    <div className="inv">
      {onAdd && <ScanButtons disabled={disabled} onFiles={choose} />}
      {disabled && <div className="pit-sub">{preparing ? 'Preparing…' : 'Uploading…'}</div>}
      {(saved.length > 0 || pending.length > 0) && (
        <div className="inv-files">
          {saved.map(f => <SavedTile key={f.id} file={f} onOpen={setOpen} onRemove={onRemoveSaved && !busy ? () => onRemoveSaved(f) : null} />)}
          {pending.map((f, i) => <PendingTile key={`${f.name}-${f.size}-${f.lastModified}-${i}`} file={f} onOpen={setOpen} onRemove={onRemovePending && !busy ? () => onRemovePending(f) : null} />)}
        </div>
      )}
      {open && (
        <div className="inv-viewer" role="dialog" aria-modal="true" aria-label={open.name} onClick={(e) => { e.stopPropagation(); setOpen(null); }}>
          <img src={open.url} alt={open.name} />
          <button type="button" aria-label="Close"><X size={22} /></button>
        </div>
      )}
    </div>
  );
}
