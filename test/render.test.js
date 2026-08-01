import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-render');

const { startFixtureServer, CSR_WORDS } = await import('./fixtures/server.js');
const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { prepareScan } = await import('../src/engine/scanSetup.js');
const { runScanToCompletion } = await import('../src/engine/runner.js');
const { urlDetail, scanSummary } = await import('../src/report/payloads.js');
const { allUrls } = await import('../src/db/queries/urls.js');
const { closePool, browserStatus } = await import('../src/engine/browserPool.js');
const { assertMatrixInvariant } = await import('../src/engine/summary.js');

let fixture;
let byPath = new Map();
let scanId;

beforeAll(async () => {
  migrate(getDb());
  fixture = await startFixtureServer();

  const { scan } = prepareScan({
    name: 'render fixture scan',
    mode: 'deep',
    ownershipAck: true,
    urls: [
      `${fixture.url}/ssr`,
      `${fixture.url}/csr`,
      `${fixture.url}/hybrid`,
      `${fixture.url}/blocked-css`,
      `${fixture.url}/js-error`,
      `${fixture.url}/cloak`,
    ],
    config: { engine: { renderConcurrency: 2, settleMs: 300, renderTimeoutMs: 20000 } },
  });
  scanId = scan.id;
  await runScanToCompletion(scanId);

  for (const row of allUrls(scanId)) {
    byPath.set(new URL(row.normalized_url).pathname, urlDetail(scanId, row.id));
  }
}, 300000);

afterAll(async () => {
  await closePool();
  await fixture?.close();
  closeDb();
  temp.cleanup();
});

describe('parity — the number the product rests on', () => {
  it('reports near-total parity for a server-rendered page', () => {
    const ssr = byPath.get('/ssr');
    expect(ssr.parity.verdict).toBe('ssr');
    expect(ssr.parity.parityPct).toBeGreaterThan(90);
    expect(ssr.problems.map(p => p.code)).not.toContain('JS_ONLY_CONTENT');
  });

  it('reports csr-only for a client-rendered page and names every blind bot', () => {
    const csr = byPath.get('/csr');
    expect(csr.parity.verdict).toBe('csr-only');
    expect(csr.parity.parityPct).toBeLessThan(10);
    expect(csr.parity.renderedWords).toBeGreaterThanOrEqual(CSR_WORDS);

    const problem = csr.problems.find(p => p.code === 'JS_ONLY_CONTENT');
    expect(problem).toBeDefined();
    expect(problem.severity).toBe('high');
    expect(problem.affectedBots).toContain('gptbot');
    expect(problem.affectedBots).toContain('claudebot');
    expect(problem.affectedBots).toContain('perplexitybot');
  });

  it('marks non-rendering bots blind and rendering bots ok on the same page', () => {
    const csr = byPath.get('/csr');
    const gptbot = csr.bots.find(b => b.botKey === 'gptbot');
    const googlebot = csr.bots.find(b => b.botKey === 'googlebot-smartphone');

    expect(gptbot.contentBlind).toBe(true);
    expect(gptbot.outcome).toBe('blind');
    // A bot can be allowed and still be blind — those must not be collapsed.
    expect(gptbot.robotsVerdict).toBe('allowed');
    expect(gptbot.httpStatus).toBe(200);

    expect(googlebot.contentBlind).toBe(false);
    expect(googlebot.outcome).toBe('ok');
  });

  it('reports hybrid for a half-server-rendered page', () => {
    const hybrid = byPath.get('/hybrid');
    expect(hybrid.parity.verdict).toBe('hybrid');
    expect(hybrid.parity.parityPct).toBeGreaterThanOrEqual(30);
    expect(hybrid.parity.parityPct).toBeLessThan(70);
    expect(hybrid.problems.map(p => p.code)).toContain('PARTIAL_PARITY');
  });

  it('never leaves robots-only profiles blind or divergent', () => {
    const csr = byPath.get('/csr');
    for (const key of ['google-extended', 'applebot-extended']) {
      const bot = csr.bots.find(b => b.botKey === key);
      expect(bot.probeMode).toBe('robots-only');
      expect(bot.httpStatus).toBeNull();
      expect(['ok', 'blocked']).toContain(bot.outcome);
    }
  });
});

describe('resource accessibility', () => {
  it('detects a stylesheet disallowed for Googlebot and reports the rule', () => {
    const page = byPath.get('/blocked-css');
    expect(page.resources.cssTotal).toBeGreaterThanOrEqual(2);
    expect(page.resources.cssBlocked).toBe(1);

    const blocked = page.resources.blockedList.find(r => r.url.endsWith('/assets/app.css'));
    expect(blocked.reason).toBe('robots-disallow');
    expect(blocked.matchedRule).toBe('Disallow: /assets/');
    expect(blocked.isThirdParty).toBe(false);

    const problem = page.problems.find(p => p.code === 'CSS_BLOCKED');
    expect(problem.severity).toBe('critical');
    expect(problem.evidence.rule).toBe('Disallow: /assets/');
  });

  it('does not flag a stylesheet an Allow rule re-permits', () => {
    const page = byPath.get('/blocked-css');
    expect(page.resources.blockedList.some(r => r.url.includes('/assets/allowed/'))).toBe(false);
  });
});

describe('render diagnostics', () => {
  it('captures an uncaught JavaScript exception', () => {
    const page = byPath.get('/js-error');
    expect(page.render.pageErrors).toBeGreaterThanOrEqual(1);
    expect(page.problems.map(p => p.code)).toContain('JS_FATAL_ERROR');
    expect(page.render.errorSamples.join(' ')).toContain('fixture uncaught error');
  });

  it('completes without falling back on a fast page', () => {
    expect(byPath.get('/ssr').render.fallbackUsed).toBe(false);
  });
});

describe('cloaking detection', () => {
  it('flags a page that serves bots different content from the Chrome baseline', () => {
    const page = byPath.get('/cloak');
    const problem = page.problems.find(p => p.code === 'CLOAKING_SUSPECT');
    expect(problem).toBeDefined();
    expect(problem.severity).toBe('critical');

    const suspect = page.bots.find(b => b.flags.includes('CLOAKING_SUSPECT'));
    expect(suspect).toBeDefined();
    expect(suspect.outcome).toBe('divergent');
    expect(suspect.lengthDeltaPct).toBeGreaterThan(15);
  });

  it('never marks the baseline itself as divergent', () => {
    const baseline = byPath.get('/cloak').bots.find(b => b.botKey === 'chrome-baseline');
    expect(baseline.matchesBaseline).toBe(true);
    expect(baseline.outcome).not.toBe('divergent');
  });
});

describe('deep mode and the browser pool', () => {
  it('probes all 38 bots on every URL', () => {
    expect(byPath.get('/ssr').bots).toHaveLength(38);
  });

  it('holds the matrix invariant across a rendered scan', () => {
    expect(assertMatrixInvariant(scanSummary(scanId).botMatrix).violations).toEqual([]);
  });

  it('keeps the browser pool bounded by renderConcurrency', () => {
    expect(browserStatus().contexts).toBeLessThanOrEqual(2);
  });
});
