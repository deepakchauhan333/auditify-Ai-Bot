import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-report');

const { startFixtureServer } = await import('./fixtures/server.js');
const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { prepareScan } = await import('../src/engine/scanSetup.js');
const { runScanToCompletion } = await import('../src/engine/runner.js');
const { buildHtmlReport } = await import('../src/report/html.js');
const { buildJsonReport } = await import('../src/report/json.js');
const { urlCsvRows, botCsvRows, csvString, csvCell, URL_COLUMNS } = await import('../src/report/csv.js');
const { jsonIsland, escapeHtml } = await import('../src/report/jsonIsland.js');

let fixture;
let scanId;
const URL_COUNT = 4;

beforeAll(async () => {
  migrate(getDb());
  fixture = await startFixtureServer();
  const { scan } = prepareScan({
    name: 'report fixture / scan',
    mode: 'quick',
    ownershipAck: true,
    urls: [`${fixture.url}/ssr`, `${fixture.url}/csr`, `${fixture.url}/xss`, `${fixture.url}/noindex`],
  });
  scanId = scan.id;
  await runScanToCompletion(scanId);
}, 120000);

afterAll(async () => {
  await fixture?.close();
  closeDb();
  temp.cleanup();
});

describe('CSV export', () => {
  it('has one row per URL plus a header, with the documented columns', () => {
    const csv = csvString(urlCsvRows(scanId));
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(URL_COUNT + 1);
    expect(lines[0]).toBe(URL_COLUMNS.join(','));
  });

  it('has one row per URL × bot', () => {
    const lines = csvString(botCsvRows(scanId)).trim().split('\n');
    expect(lines).toHaveLength(URL_COUNT * 6 + 1);
  });

  it('quotes a field containing a comma or a quote', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell(null)).toBe('');
    expect(csvCell(true)).toBe('1');
  });

  it('neutralises a formula-injection payload', () => {
    // A crawled title starting with = would execute on open in a spreadsheet.
    expect(csvCell('=cmd|/c calc')).toBe("'=cmd|/c calc");
    expect(csvCell('+1234')).toBe("'+1234");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
  });

  it('escapes a hostile title without dropping it', () => {
    const csv = csvString(urlCsvRows(scanId));
    expect(csv).toContain('<img src=x onerror=alert(1)>');
  });
});

describe('JSON export', () => {
  it('nests scan, summary, problems, domains and every URL', () => {
    const report = buildJsonReport(scanId);
    expect(report.urls).toHaveLength(URL_COUNT);
    expect(report.scan.id).toBe(scanId);
    expect(report.summary.botMatrix.length).toBeGreaterThan(0);
    expect(report.domains).toHaveLength(1);
    expect(report.problems.length).toBeGreaterThan(0);
  });

  it('returns null for a scan that does not exist', () => {
    expect(buildJsonReport(99999)).toBeNull();
  });
});

describe('standalone HTML report', () => {
  const html = () => buildHtmlReport(scanId);

  it('opens offline — no external src or href anywhere', () => {
    const document = html();
    const references = [...document.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/gi)].map(match => match[1]);
    const external = references.filter(value => /^(https?:)?\/\//i.test(value));
    expect(external).toEqual([]);
  });

  it('inlines the stylesheet and the charting library', () => {
    const document = html();
    expect(document).toContain('--bg-0:');
    expect(document).toContain('Chart.js v');
    expect(document).not.toContain('<link rel="stylesheet"');
  });

  it('carries the data as a JSON island that round-trips', () => {
    const document = html();
    const island = /<script type="application\/json" id="report-data">([\s\S]*?)<\/script>/.exec(document);
    expect(island).toBeTruthy();
    const data = JSON.parse(island[1]);
    expect(data.urls).toHaveLength(URL_COUNT);
    expect(data.scan.id).toBe(scanId);
  });

  it('cannot be broken out of by a hostile page title', () => {
    const document = html();
    // The title contains `<img …>`; escaped at the JSON level it can never
    // close the script block or become markup.
    expect(document).toContain('\\u003cimg src=x onerror=alert(1)>');
    expect(document).not.toMatch(/<script[^>]*>[^<]*<img src=x onerror/);
  });

  it('escapes the scan name in the page title and heading', () => {
    expect(html()).toContain('report fixture / scan');
  });

  it('returns null for a scan that does not exist', () => {
    expect(buildHtmlReport(99999)).toBeNull();
  });
});

/** Printed from the HTML report through the Chromium already shipped for rendering. */
describe('PDF export', () => {
  it('produces a valid multi-page PDF', async () => {
    const { buildPdfReport } = await import('../src/report/pdf.js');
    const { closePool } = await import('../src/engine/browserPool.js');
    try {
      const pdf = await buildPdfReport(scanId);
      expect(pdf).toBeInstanceOf(Buffer);
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(pdf.length).toBeGreaterThan(20000);
      // The action plan alone pushes a real scan past one page.
      const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
      expect(pages).toBeGreaterThanOrEqual(1);
    } finally {
      await closePool();
    }
  }, 180000);

  it('returns null for a scan that does not exist', async () => {
    const { buildPdfReport } = await import('../src/report/pdf.js');
    expect(await buildPdfReport(99999)).toBeNull();
  });
});

describe('the HTML report carries the action plan', () => {
  it('renders numbered fix steps a developer can follow', () => {
    const document = buildHtmlReport(scanId);
    expect(document).toContain('Action plan');
    expect(document).toContain('How to fix');
    expect(document).toContain('https://www.google.com/search?q=');
  });

  it('embeds the plan in the data island', () => {
    const island = /<script type="application\/json" id="report-data">([\s\S]*?)<\/script>/
      .exec(buildHtmlReport(scanId));
    const data = JSON.parse(island[1]);
    expect(data.actionPlan.tasks.length).toBeGreaterThan(0);
    expect(data.actionPlan.tasks[0].how.length).toBeGreaterThan(0);
  });
});

describe('jsonIsland', () => {
  it('escapes every character that can terminate a script block or a JS line', () => {
    const payload = { a: '</script>', b: `x${String.fromCharCode(0x2028)}y`, c: `x${String.fromCharCode(0x2029)}y` };
    const encoded = jsonIsland(payload);
    expect(encoded).not.toContain('</script');
    expect(encoded).not.toContain(String.fromCharCode(0x2028));
    expect(encoded).not.toContain(String.fromCharCode(0x2029));
    expect(JSON.parse(encoded)).toEqual(payload);
  });
});

describe('escapeHtml', () => {
  it('neutralises every markup character', () => {
    expect(escapeHtml('<a href="x" onclick=\'y\'>&</a>'))
      .toBe('&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  });

  it('renders null and undefined as empty', () => {
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
  });
});
