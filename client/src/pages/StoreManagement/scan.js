// Reads pictures and PDF files with the server's OCR (Google Vision). The server only takes
// pictures, so the pages of a PDF are drawn to pictures here, in the browser.
import axios from '../../api';
import { isPdf, prepareFile } from './invoiceImage';

const PAGE_SIDE = 2000; // pixels of the longer side: small print stays readable

export const errorText = (err, fallback) => err.response?.data?.error || (err.request && !err.response ? 'No connection to the server.' : (err.response ? fallback : err.message || fallback));

let pdfReader = null;
const loadPdfReader = () => {
  pdfReader = pdfReader || Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker')
  ]).then(([pdfjs, worker]) => ({ pdfjs, worker: new pdfjs.PDFWorker({ port: new worker.default() }) }))
    .catch(err => { pdfReader = null; throw err; });
  return pdfReader;
};

async function openPdf(file) {
  const { pdfjs, worker } = await loadPdfReader();
  try {
    return await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), worker, isEvalSupported: false }).promise;
  } catch (err) {
    throw new Error(err.name === 'PasswordException' ? `${file.name} is protected with a password.` : `${file.name} could not be opened as a PDF.`, { cause: err });
  }
}

async function pdfPicture(doc, pageNo) {
  const page = await doc.getPage(pageNo);
  const size = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: PAGE_SIDE / Math.max(size.width, size.height) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#ffffff' }).promise;
  page.cleanup();
  const blob = await new Promise(resolve => { canvas.toBlob(resolve, 'image/jpeg', 0.85); });
  canvas.width = 0; // gives the memory back on phones
  return blob;
}

/**
 * The words of every page of the files: [{ words }]. onProgress({ page, pages }) is called before
 * each page. `cache` (a Map that the caller keeps) holds the pages already read, so that a retry
 * goes on where it stopped. isStopped() true ends the work.
 */
export async function readPages(files, { maxPages, cache, onProgress, isStopped }) {
  const jobs = [];
  for (const file of files) {
    if (isPdf(file)) {
      const doc = await openPdf(file);
      for (let n = 1; n <= doc.numPages; n += 1) jobs.push({ key: `${file.name}|${file.size}|${file.lastModified}|${n}`, picture: () => pdfPicture(doc, n), doc });
    } else {
      jobs.push({ key: `${file.name}|${file.size}|${file.lastModified}`, picture: () => prepareFile(file) });
    }
  }
  try {
    if (jobs.length > maxPages) throw new Error(`These files have ${jobs.length} pages. At most ${maxPages} pages can be read at a time.`);
    const pages = [];
    for (const [i, job] of jobs.entries()) {
      if (isStopped()) return null;
      onProgress({ page: i + 1, pages: jobs.length });
      if (!cache.has(job.key)) {
        const form = new FormData();
        form.append('file', await job.picture(), 'page.jpg');
        try {
          cache.set(job.key, (await axios.post('/api/store/ocr/page', form)).data.words);
        } catch (err) {
          throw new Error(`Page ${i + 1} of ${jobs.length}: ${errorText(err, 'could not be read.')}`, { cause: err });
        }
      }
      pages.push({ words: cache.get(job.key) });
    }
    return isStopped() ? null : pages;
  } finally {
    new Set(jobs.map(j => j.doc).filter(Boolean)).forEach(doc => doc.destroy());
  }
}

/** What the server makes of the pages: rows of items, and for an invoice its supplier and date. */
export const readDocument = async (kind, pages) => (await axios.post('/api/store/ocr/read', { kind, pages })).data;

/** The parts of a row that the recognition was not sure about, in words. */
export const FIELD_NAMES = {
  name: 'name', quantity: 'quantity', unit_price: 'price per unit', total_price: 'total', min: 'minimum stock', max: 'maximum stock', ratio: 'conversion ratio'
};
