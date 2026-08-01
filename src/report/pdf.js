import { withTempContext } from '../engine/browserPool.js';
import { buildHtmlReport } from './html.js';
import { getScan } from '../db/queries/scans.js';
import { logger } from '../util/logger.js';

/**
 * Prints the standalone HTML report to PDF using the Chromium already shipped
 * for rendering — no PDF library, and the output is guaranteed to match what the
 * HTML report shows because it *is* the HTML report.
 *
 * The report's print stylesheet switches to a light theme; a dark A4 page is
 * unreadable on paper and wastes a cartridge.
 */
export async function buildPdfReport(scanId, { landscape = false } = {}) {
  const scan = getScan(scanId);
  if (!scan) return null;

  const html = buildHtmlReport(scanId);
  if (!html) return null;

  return withTempContext({ viewport: { width: 1280, height: 1024 } }, async context => {
    const page = await context.newPage();
    try {
      // The document has no external references, so nothing is fetched here.
      await page.setContent(html, { waitUntil: 'load', timeout: 60000 });
      await page.emulateMedia({ media: 'print' });
      // Charts draw on a canvas via requestAnimationFrame; give them a frame.
      await page.waitForTimeout(400);

      const generated = new Date().toISOString().slice(0, 10);
      return await page.pdf({
        format: 'A4',
        landscape,
        printBackground: true,
        margin: { top: '14mm', bottom: '16mm', left: '12mm', right: '12mm' },
        displayHeaderFooter: true,
        headerTemplate: '<div></div>',
        footerTemplate: `
          <div style="width:100%;font:9px -apple-system,Segoe UI,sans-serif;color:#666;
                      padding:0 12mm;display:flex;justify-content:space-between">
            <span>Rillex Bot Vision · ${escapeForTemplate(scan.name)} · ${generated}</span>
            <span><span class="pageNumber"></span> / <span class="totalPages"></span></span>
          </div>`,
      });
    } finally {
      await page.close().catch(() => {});
    }
  });
}

/** The footer template is raw HTML injected by Chromium — the scan name is user input. */
function escapeForTemplate(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export async function pdfOrNull(scanId, options) {
  try {
    return await buildPdfReport(scanId, options);
  } catch (err) {
    logger.error({ scanId, err: err.message }, 'PDF generation failed');
    return null;
  }
}
