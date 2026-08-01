import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-engine');

const { startFixtureServer, SSR_WORDS, HYBRID_RAW_WORDS } = await import('./fixtures/server.js');
const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { prepareScan } = await import('../src/engine/scanSetup.js');
const { runScanToCompletion } = await import('../src/engine/runner.js');
const { scanSummary, urlDetail } = await import('../src/report/payloads.js');
const { assertMatrixInvariant } = await import('../src/engine/summary.js');
const { allUrls } = await import('../src/db/queries/urls.js');
const { getScan } = await import('../src/db/queries/scans.js');
const { createRobotsCache } = await import('../src/engine/robots.js');
const { discoverSitemaps } = await import('../src/engine/sitemap.js');

let fixture;
let scanId;
let byPath = new Map();

beforeAll(async () => {
  migrate(getDb());
  fixture = await startFixtureServer();

  const { scan } = prepareScan({
    name: 'engine fixture scan',
    mode: 'quick',
    ownershipAck: true,
    urls: [
      `${fixture.url}/ssr`,
      `${fixture.url}/csr`,
      `${fixture.url}/hybrid`,
      `${fixture.url}/soft-404`,
      `${fixture.url}/noindex`,
      `${fixture.url}/x-robots`,
      `${fixture.url}/redirect-3`,
      `${fixture.url}/ai-blocked/page`,
      `${fixture.url}/waf-ai`,
      `${fixture.url}/challenge`,
      `${fixture.url}/loop-a`,
      `${fixture.url}/server-error`,
      // RFC 2606 reserves .invalid, so this can never resolve.
      'http://rillex-does-not-resolve.invalid/x',
    ],
  });
  scanId = scan.id;
  await runScanToCompletion(scanId);

  for (const row of allUrls(scanId)) {
    byPath.set(new URL(row.normalized_url).pathname, urlDetail(scanId, row.id));
  }
}, 180000);

afterAll(async () => {
  await fixture?.close();
  closeDb();
  temp.cleanup();
});

describe('scan lifecycle', () => {
  it('completes and scores every URL', () => {
    const scan = getScan(scanId);
    expect(scan.status).toBe('completed');
    expect(scan.urlDone).toBe(13);
    expect(scan.urlFailed).toBe(0);
    expect(scan.avgScore).toBeGreaterThan(0);
  });

  it('writes a summary with a real average, never a placeholder', () => {
    const summary = scanSummary(scanId);
    expect(summary.avgScore).not.toBeNull();
    expect(summary.distribution.excellent + summary.distribution.good + summary.distribution.needsWork
      + summary.distribution.poor + summary.distribution.critical).toBe(13);
  });

  it('holds the bot matrix invariant for every bot', () => {
    const { valid, violations } = assertMatrixInvariant(scanSummary(scanId).botMatrix);
    expect(violations).toEqual([]);
    expect(valid).toBe(true);
  });
});

describe('raw HTML extraction', () => {
  it('counts main content and ignores nav and footer', () => {
    const ssr = byPath.get('/ssr');
    // 300 body words + h1 + the three in-content link labels.
    expect(ssr.parity.rawWords).toBeGreaterThanOrEqual(SSR_WORDS);
    expect(ssr.parity.rawWords).toBeLessThan(SSR_WORDS + 20);
  });

  it('reads title, h1, canonical and JSON-LD', () => {
    const ssr = byPath.get('/ssr');
    expect(ssr.meta.title).toBe('Server rendered fixture page for parity testing');
    expect(ssr.meta.h1).toBe('Server rendered');
    expect(ssr.meta.h1Count).toBe(1);
    expect(ssr.meta.jsonld).toHaveLength(1);
    expect(ssr.meta.jsonld[0].valid).toBe(true);
  });

  it('sees an empty shell for the client-rendered page', () => {
    expect(byPath.get('/csr').parity.rawWords).toBeLessThan(20);
  });

  it('sees only the server half of the hybrid page', () => {
    const hybrid = byPath.get('/hybrid');
    expect(hybrid.parity.rawWords).toBeGreaterThanOrEqual(HYBRID_RAW_WORDS);
    expect(hybrid.parity.rawWords).toBeLessThan(HYBRID_RAW_WORDS + 20);
  });
});

describe('indexability', () => {
  it('marks a meta noindex page as blocked and caps its score', () => {
    const page = byPath.get('/noindex');
    expect(page.blocked).toBe(true);
    expect(page.blockReason).toBe('NOINDEX');
    expect(page.score).toBeLessThanOrEqual(20);
    expect(page.rawScore).toBeGreaterThan(page.score);
    expect(page.problems.map(p => p.code)).toContain('NOINDEX');
  });

  it('detects noindex delivered through the X-Robots-Tag header', () => {
    const page = byPath.get('/x-robots');
    expect(page.meta.xRobotsTag).toBe('noindex');
    expect(page.blocked).toBe(true);
  });

  it('detects a soft 404', () => {
    const page = byPath.get('/soft-404');
    expect(page.problems.map(p => p.code)).toContain('SOFT_404');
  });

  it('records sitemap membership', () => {
    expect(byPath.get('/ssr').meta.inSitemap).toBe(true);
    expect(byPath.get('/csr').meta.inSitemap).toBe(false);
    expect(byPath.get('/csr').problems.map(p => p.code)).toContain('NOT_IN_SITEMAP');
  });
});

describe('access', () => {
  it('follows a three-hop redirect and reports the chain', () => {
    const page = byPath.get('/redirect-3');
    expect(page.http.hops).toBe(3);
    expect(page.http.status).toBe(200);
    expect(page.problems.map(p => p.code)).toContain('REDIRECT_CHAIN');
  });

  it('blocks GPTBot on a robots-disallowed path but not the other bots', () => {
    const page = byPath.get('/ai-blocked/page');
    const gptbot = page.bots.find(b => b.botKey === 'gptbot');
    const googlebot = page.bots.find(b => b.botKey === 'googlebot-smartphone');
    expect(gptbot.robotsVerdict).toBe('disallowed');
    expect(gptbot.outcome).toBe('blocked');
    expect(gptbot.httpStatus).toBeNull();
    expect(googlebot.robotsVerdict).toBe('allowed');
    expect(googlebot.outcome).toBe('ok');
  });

  it('flags a WAF that 403s AI crawlers only', () => {
    const page = byPath.get('/waf-ai');
    const gptbot = page.bots.find(b => b.botKey === 'gptbot');
    expect(gptbot.httpStatus).toBe(403);
    expect(gptbot.outcome).toBe('blocked');
    expect(gptbot.flags).toContain('WAF_BLOCK');
    expect(page.problems.map(p => p.code)).toContain('WAF_BLOCK_AI');
  });

  it('detects a bot-challenge interstitial served with a 200', () => {
    const page = byPath.get('/challenge');
    expect(page.http.status).toBe(200);
    expect(page.problems.map(p => p.code)).toContain('CHALLENGE_PAGE');
  });
});

/**
 * A URL with no status fails only the checks that need a response. Without the
 * hard-fail branch for a null status these scored in the fifties and were
 * graded "needs-work" — a confident, wrong answer about an unreachable page.
 */
describe('unreachable URLs', () => {
  it('caps a hostname that does not resolve and names DNS_FAIL', () => {
    const page = byPath.get('/x');
    expect(page.http.status).toBeNull();
    expect(page.http.error).toBe('DNS_FAIL');
    expect(page.blocked).toBe(true);
    expect(page.blockReason).toBe('DNS_FAIL');
    expect(page.score).toBeLessThanOrEqual(20);
    expect(page.grade).toBe('critical');
    expect(page.problems.map(p => p.code)).toContain('DNS_FAIL');
  });

  it('caps a redirect loop and names it', () => {
    const page = byPath.get('/loop-a');
    expect(page.http.error).toBe('REDIRECT_LOOP');
    expect(page.blocked).toBe(true);
    expect(page.blockReason).toBe('REDIRECT_LOOP');
    expect(page.score).toBeLessThanOrEqual(20);
    expect(page.problems.map(p => p.code)).toContain('REDIRECT_LOOP');
  });

  it('caps a 5xx through the status branch', () => {
    const page = byPath.get('/server-error');
    expect(page.http.status).toBe(500);
    expect(page.blocked).toBe(true);
    expect(page.blockReason).toBe('HTTP_ERROR');
    expect(page.score).toBeLessThanOrEqual(20);
  });

  it('still records these URLs as done, not failed', () => {
    // Nothing aborts a whole scan: an unreachable URL is scored, not dropped.
    expect(getScan(scanId).urlFailed).toBe(0);
    for (const path of ['/x', '/loop-a', '/server-error']) {
      expect(byPath.get(path).state).toBe('done');
    }
  });
});

describe('stage 0 domain prep', () => {
  it('parses the fixture robots.txt and applies per-token rules', async () => {
    const cache = createRobotsCache();
    const robots = await cache.get(`${fixture.url}/`);
    expect(robots.exists).toBe(true);
    expect(robots.isAllowed(`${fixture.url}/assets/app.css`, 'Googlebot')).toBe(false);
    expect(robots.isAllowed(`${fixture.url}/assets/allowed/ok.css`, 'Googlebot')).toBe(true);
    expect(robots.isAllowed(`${fixture.url}/assets/app.css`, 'GPTBot')).toBe(true);
    expect(robots.isAllowed(`${fixture.url}/ai-blocked/x`, 'GPTBot')).toBe(false);
  });

  it('discovers the sitemap declared in robots.txt', async () => {
    const cache = createRobotsCache();
    const robots = await cache.get(`${fixture.url}/`);
    const result = await discoverSitemaps({ origin: fixture.url, robots });
    expect(result.count).toBe(3);
    expect(result.urls).toContain(`${fixture.url}/ssr`);
  });
});

describe('quick mode', () => {
  it('does not render, and excludes render checks from the denominator', () => {
    const ssr = byPath.get('/ssr');
    const render = ssr.categories.find(c => c.id === 'render');
    expect(render.max).toBe(0);
    expect(ssr.parity.renderedWords).toBe(0);
  });

  it('probes only the core bots', () => {
    const keys = byPath.get('/ssr').bots.map(b => b.botKey);
    expect(keys).toContain('chrome-baseline');
    expect(keys).toContain('gptbot');
    expect(keys.length).toBeLessThan(38);
  });
});
