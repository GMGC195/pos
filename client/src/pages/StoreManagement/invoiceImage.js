// Pictures of invoices and item lists, made ready for an upload.
const MAX_SIDE = 2000; // pixels: an invoice stays readable and uploads quickly on mobile data

export const isPdf = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');

// Phone pictures are 4–12 MB: they are made smaller before the upload. When the browser cannot
// read the picture it is sent as it is, and the server decides.
export async function prepareFile(file) {
  if (isPdf(file)) return file;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 500 * 1024 && /jpeg|png/.test(file.type)) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => { canvas.toBlob(resolve, 'image/jpeg', 0.82); });
    return new File([blob], `${(file.name || 'invoice').replace(/\.\w+$/, '')}.jpg`, { type: 'image/jpeg' });
  } catch {
    return file;
  }
}
