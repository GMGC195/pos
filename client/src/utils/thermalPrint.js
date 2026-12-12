/**
 * Shared 80 mm thermal print rendering, taken from the Payroll employee salary slip
 * (the reference for sharp output). Every thermal print should use these so text
 * prints solid black at the printer's native width instead of being shrunk to fit
 * or dithered from grey/colour into faint dots.
 */

// Base styles of the Payroll salary slip: pure black text, no tinted fills,
// readable sizes, crisp font rendering.
export const THERMAL_SLIP_BASE_CSS = `
  * {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
    color: #000000 !important;
  }
  body {
    width: 100%;
    max-width: 68mm;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    font-size: 11px;
    font-weight: 500;
    line-height: 1.35;
    padding: 0 1mm;
    margin: 0 !important;
    background: #fff;
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
    text-rendering: optimizeLegibility;
  }
  .center { text-align: center; }
  .bold { font-weight: 700; }
  .divider-solid {
    border-top: 1.5px solid #000;
    margin: 4px 0;
  }
  .divider-double {
    border-top: 2px solid #000;
    margin: 5px 0;
  }
  .divider-dashed {
    border-top: 1px dashed #000;
    margin: 4px 0;
  }
  .row {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    padding: 1.5px 0;
    font-size: 11px;
    font-weight: 500;
    width: 100%;
    box-sizing: border-box;
  }
  .row-title {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    margin-top: 3px;
  }
  .right {
    text-align: right;
    white-space: nowrap;
    margin-left: auto;
    padding-left: 4px;
    padding-right: 1mm;
    box-sizing: border-box;
  }
`;

export const escapeSlipHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[ch]));

/**
 * Print an HTML document the same way the Payroll salary slip does: in an off-screen
 * iframe that is laid out at the real 80 mm paper width (a 0x0 frame or a desktop-sized
 * popup makes the browser rescale the page, which blurs thermal output).
 */
export function printThermalHtml(html, { delay = 400 } = {}) {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.left = '-10000px';
  iframe.style.top = '0';
  iframe.style.width = '80mm';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  iframe.contentDocument.open();
  iframe.contentDocument.write(html);
  iframe.contentDocument.close();

  setTimeout(() => {
    iframe.contentWindow.focus();
    iframe.contentWindow.print();
    setTimeout(() => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    }, 1000);
  }, delay);
}
