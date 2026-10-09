import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-issues');

const { startFixtureServer } = await import('./fixtures/server.js');
const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { createApp } = await import('../src/server/index.js');
const { prepareScan } = await import('../src/engine/scanSetup.js');
const { runScanToCompletion } = await import('../src/engine/runner.js');
const { issueCsvRows, csvString, ISSUE_COLUMNS } = await import('../src/report/csv.js');
const { evidenceLine } = await import('../src/report/payloads.js');

/**
 * The finding list, one line per URL × problem.
 *
 * `/problems` groups by code and shows five sample URLs per card, which cannot
 * be handed to a developer as a work list. These tests pin the flat form: the
 * row count matches the `problems` table exactly, the filters narrow it, and the
 * CSV carries the fix text so nobody has to look a code up.
 */
let app;
let fixture;
let scanId;
let problemCount;

beforeAll(async () => {
  migrate(getDb());
  app = createApp();
  fixture = await startFixtureServer();
  const { scan } = prepareScan({
    name: 'issues fixture',
    mode: 'quick',
    ownershipAck: true,
    urls: [`${fixture.url}/csr`, `${fixture.url}/noindex`, `${fixture.url}/soft-404`, `${fixture.url}/ssr`],
  });
  scanId = scan.id;
  await runScanToCompletion(scanId);
  problemCount = getDb().prepare('SELECT COUNT(*) AS n FROM problems WHERE scan_id = ?').get(scanId).n;
}, 180000);

afterAll(async () => {
  await fixture?.close();
  closeDb();
  temp.cleanup();
});

describe('GET /api/scans/:id/issues', () => {
  it('returns one entry per finding, not one per problem code', async () => {
    const [issues, problems] = await Promise.all([
      request(app).get(`/api/scans/${scanId}/issues?limit=2000`).expect(200),
      request(app).get(`/api/scans/${scanId}/problems`).expect(200),
    ]);

    expect(problemCount).toBeGreaterThan(0);
    expect(issues.body.total).toBe(problemCount);
    expect(issues.body.items).toHaveLength(problemCount);
    // The grouped view is strictly smaller — that is the whole reason this exists.
    expect(problems.body.items.length).toBeLessThan(problemCount);
  });

  it('carries the URL, the severity and the written fix on every row', async () => {
    const { body } = await request(app).get(`/api/scans/${scanId}/issues?limit=2000`).expect(200);
    for (const issue of body.items) {
      expect(issue.url, issue.code).toMatch(/^https?:\/\//);
      expect(['critical', 'high', 'medium', 'low']).toContain(issue.severity);
      expect(issue.title, issue.code).toBeTruthy();
      expect(issue.how.length > 0 || issue.fix.length > 0, `${issue.code} has no fix text`).toBe(true);
      expect(typeof issue.evidence).toBe('string');
    }
  });

  it('sorts critical first by default', async () => {
    const { body } = await request(app).get(`/api/scans/${scanId}/issues?limit=2000`).expect(200);
    const rank = { critical: 0, high: 1, medium: 2, low: 3 };
    const ranks = body.items.map(issue => rank[issue.severity]);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  it('reports severity totals for the whole scan, not the current page', async () => {
    const { body } = await request(app).get(`/api/scans/${scanId}/issues?limit=1`).expect(200);
    expect(body.items).toHaveLength(1);
    expect(body.totals.all).toBe(problemCount);
    const summed = body.totals.critical + body.totals.high + body.totals.medium + body.totals.low;
    expect(summed).toBe(problemCount);
  });

  it('filters by severity, by code and by URL', async () => {
    const all = (await request(app).get(`/api/scans/${scanId}/issues?limit=2000`).expect(200)).body.items;
    const sample = all[0];

    const bySeverity = await request(app).get(`/api/scans/${scanId}/issues?severity=${sample.severity}&limit=2000`).expect(200);
    expect(bySeverity.body.items.every(issue => issue.severity === sample.severity)).toBe(true);
    expect(bySeverity.body.total).toBe(all.filter(issue => issue.severity === sample.severity).length);

    const byCode = await request(app).get(`/api/scans/${scanId}/issues?code=${sample.code}&limit=2000`).expect(200);
    expect(byCode.body.items.every(issue => issue.code === sample.code)).toBe(true);

    const bySearch = await request(app).get(`/api/scans/${scanId}/issues?search=/csr&limit=2000`).expect(200);
    expect(bySearch.body.items.length).toBeGreaterThan(0);
    expect(bySearch.body.items.every(issue => issue.url.includes('/csr'))).toBe(true);
  });

  it('rejects an unknown sort or severity rather than silently ignoring it', async () => {
    await request(app).get(`/api/scans/${scanId}/issues?sort=nope`).expect(400);
    await request(app).get(`/api/scans/${scanId}/issues?severity=urgent`).expect(400);
  });

  it('404s for a scan that does not exist', async () => {
    await request(app).get('/api/scans/999999/issues').expect(404);
  });
});

describe('the issues CSV', () => {
  it('has one row per finding plus a header', () => {
    const lines = csvString(issueCsvRows(scanId)).trim().split('\n');
    expect(lines[0]).toBe(ISSUE_COLUMNS.join(','));
    // Fix steps contain newlines, so rows are counted from the parsed CSV, not
    // by splitting on \n — a quoted multi-line cell is one row.
    expect(countCsvRows(csvString(issueCsvRows(scanId)))).toBe(problemCount + 1);
  });

  it('puts the numbered fix in the row so no one has to look a code up', () => {
    const csv = csvString(issueCsvRows(scanId));
    expect(csv).toContain('1. ');
    expect(csv).toContain('how_to_fix');
  });

  it('neutralises a formula-injection payload reaching a cell from a crawled page', () => {
    const csv = csvString(issueCsvRows(scanId));
    for (const line of csv.split('\n')) {
      expect(line.startsWith('=') || line.startsWith('+') || line.startsWith('@')).toBe(false);
    }
  });

  it('serves as a download over HTTP', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/export.issues.csv`).expect(200);
    expect(response.headers['content-type']).toContain('text/csv');
    expect(response.headers['content-disposition']).toContain('issues.csv');
    expect(response.text.split('\n')[0]).toBe(ISSUE_COLUMNS.join(','));
  });

  it('honours the same filters as the screen, so the download is the list that was reviewed', async () => {
    const { body } = await request(app).get(`/api/scans/${scanId}/issues?severity=critical&limit=2000`).expect(200);
    const response = await request(app).get(`/api/scans/${scanId}/export.issues.csv?severity=critical`).expect(200);

    expect(countCsvRows(response.text)).toBe(body.total + 1);
    expect(countCsvRows(response.text)).toBeLessThan(problemCount + 1);
    expect(response.headers['content-disposition']).toContain('critical.issues.csv');
    for (const line of response.text.trim().split('\n').slice(1)) {
      if (line.startsWith('http') || line.startsWith('"')) continue; // wrapped fix-step line
      if (/^[a-z]+,[A-Z_]+,/.test(line)) expect(line.startsWith('critical,')).toBe(true);
    }
  });

  it('filters the download by code and by URL too', async () => {
    const all = (await request(app).get(`/api/scans/${scanId}/issues?limit=2000`).expect(200)).body.items;
    const code = all[0].code;
    const expected = all.filter(issue => issue.code === code).length;

    const byCode = await request(app).get(`/api/scans/${scanId}/export.issues.csv?code=${code}`).expect(200);
    expect(countCsvRows(byCode.text)).toBe(expected + 1);

    const bySearch = await request(app).get(`/api/scans/${scanId}/export.issues.csv?search=/csr`).expect(200);
    expect(countCsvRows(bySearch.text)).toBe(all.filter(issue => issue.url.includes('/csr')).length + 1);
  });
});

describe('evidenceLine', () => {
  it('renders the measurement, because a finding without one is an assertion', () => {
    expect(evidenceLine({ words: 84, threshold: 250 })).toBe('words: 84 · threshold: 250');
  });

  it('drops empty values and collapses nested ones', () => {
    expect(evidenceLine({ a: null, b: '', c: 0, d: { x: 1 } })).toBe('c: 0 · d: x 1');
    expect(evidenceLine({})).toBe('');
    expect(evidenceLine(null)).toBe('');
  });

  it('writes nested evidence as words, never as JSON', () => {
    const line = evidenceLine({ blockedFor: ['GPTBot', 'CCBot'], bots: [{ botKey: 'gptbot', httpStatus: 403 }], googlebotBlocked: false });
    expect(line).toBe('blocked for: GPTBot, CCBot · bots: bot key gptbot, http status 403 · googlebot blocked: no');
    expect(line).not.toMatch(/[{}"[]]/);
  });

  it('truncates rather than dumping a whole page into a table cell', () => {
    const line = evidenceLine({ text: 'x'.repeat(500) }, { max: 80 });
    expect(line.length).toBeLessThanOrEqual(80);
    expect(line.endsWith('…')).toBe(true);
  });
});

/** Minimal RFC-4180 row counter — quoted cells may contain commas and newlines. */
function countCsvRows(csv) {
  let rows = 0;
  let inQuotes = false;
  let sawContent = false;
  for (let index = 0; index < csv.length; index++) {
    const char = csv[index];
    if (char === '"') {
      if (inQuotes && csv[index + 1] === '"') index++;
      else inQuotes = !inQuotes;
      sawContent = true;
    } else if (char === '\n' && !inQuotes) {
      if (sawContent) rows++;
      sawContent = false;
    } else if (char !== '\r') {
      sawContent = true;
    }
  }
  return sawContent ? rows + 1 : rows;
}
