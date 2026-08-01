import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-graph');

const { startFixtureServer } = await import('./fixtures/server.js');
const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { prepareScan } = await import('../src/engine/scanSetup.js');
const { runScanToCompletion } = await import('../src/engine/runner.js');
const { computeDepths, computeLinkScore } = await import('../src/engine/siteGraph.js');
const {
  orphanUrls, depthDistribution, topLinkedUrls, inlinksFor, outlinksFor, getGraph, duplicateClusters,
} = await import('../src/db/queries/links.js');
const { allUrls } = await import('../src/db/queries/urls.js');
const { buildActionPlan } = await import('../src/report/actionPlan.js');
const { closePool } = await import('../src/engine/browserPool.js');

let fixture;
let scanId;
let byPath = new Map();

beforeAll(async () => {
  migrate(getDb());
  fixture = await startFixtureServer();
  const { scan } = prepareScan({
    name: 'graph fixture',
    mode: 'quick',
    ownershipAck: true,
    // /ssr, /csr and /hybrid are linked from every page's nav; the rest are not.
    urls: ['/ssr', '/csr', '/hybrid', '/soft-404', '/noindex', '/blocked-css']
      .map(path => `${fixture.url}${path}`),
  });
  scanId = scan.id;
  await runScanToCompletion(scanId);
  for (const row of allUrls(scanId)) byPath.set(new URL(row.normalized_url).pathname, row.id);
}, 180000);

afterAll(async () => {
  await closePool();
  await fixture?.close();
  closeDb();
  temp.cleanup();
});

/** Pure graph maths, independent of any crawl. */
describe('computeDepths', () => {
  const edges = (...pairs) => pairs.map(([from_id, to_id]) => ({ from_id, to_id }));

  it('counts hops from the seed', () => {
    const depth = computeDepths([1], edges([1, 2], [2, 3], [3, 4]), new Set([1, 2, 3, 4]));
    expect([...depth.entries()].sort()).toEqual([[1, 0], [2, 1], [3, 2], [4, 3]]);
  });

  it('takes the shortest path, not the first found', () => {
    const depth = computeDepths([1], edges([1, 2], [2, 3], [1, 3]), new Set([1, 2, 3]));
    expect(depth.get(3)).toBe(1);
  });

  it('leaves unreachable nodes without a depth', () => {
    const depth = computeDepths([1], edges([1, 2], [3, 4]), new Set([1, 2, 3, 4]));
    expect(depth.has(3)).toBe(false);
    expect(depth.has(4)).toBe(false);
  });

  it('handles a cycle without looping forever', () => {
    const depth = computeDepths([1], edges([1, 2], [2, 3], [3, 1]), new Set([1, 2, 3]));
    expect(depth.get(1)).toBe(0);
    expect(depth.get(3)).toBe(2);
  });
});

describe('computeLinkScore', () => {
  it('ranks a page every other page links to highest', () => {
    const scores = computeLinkScore([1, 2, 3, 4], [
      { from_id: 2, to_id: 1 }, { from_id: 3, to_id: 1 }, { from_id: 4, to_id: 1 },
    ]);
    expect(scores.get(1)).toBe(100);
    expect(scores.get(2)).toBeLessThan(scores.get(1));
  });

  it('gives every page the same score when the graph is symmetric', () => {
    const scores = computeLinkScore([1, 2], [{ from_id: 1, to_id: 2 }, { from_id: 2, to_id: 1 }]);
    expect(scores.get(1)).toBe(scores.get(2));
  });

  it('does not leak rank through pages with no outgoing links', () => {
    const scores = computeLinkScore([1, 2, 3], [{ from_id: 1, to_id: 2 }]);
    for (const value of scores.values()) expect(Number.isFinite(value)).toBe(true);
    expect(Math.max(...scores.values())).toBe(100);
  });

  it('returns an empty map for an empty site', () => {
    expect(computeLinkScore([], []).size).toBe(0);
  });
});

describe('the crawled link graph', () => {
  it('stores links and resolves internal targets', () => {
    const db = getDb();
    const total = db.prepare('SELECT COUNT(*) AS n FROM links WHERE scan_id = ?').get(scanId).n;
    const resolved = db.prepare('SELECT COUNT(*) AS n FROM links WHERE scan_id = ? AND to_url_id IS NOT NULL').get(scanId).n;
    expect(total).toBeGreaterThan(0);
    expect(resolved).toBe(total);
  });

  it('counts inbound links per page', () => {
    // Every fixture page carries a nav linking to /ssr, /csr and /hybrid.
    expect(getGraph(byPath.get('/ssr')).inlinks).toBe(6);
    expect(getGraph(byPath.get('/hybrid')).inlinks).toBe(6);
  });

  it('records whether the inbound links exist in raw HTML', () => {
    // The fixture nav is server-rendered, so raw and total agree.
    const graph = getGraph(byPath.get('/ssr'));
    expect(graph.inlinksRaw).toBe(graph.inlinks);
  });

  it('identifies orphan pages', () => {
    const orphans = orphanUrls(scanId).map(row => new URL(row.url).pathname);
    expect(orphans).toContain('/noindex');
    expect(orphans).toContain('/blocked-css');
    expect(orphans).not.toContain('/ssr');
  });

  it('ranks nav-linked pages above orphans', () => {
    const ranked = topLinkedUrls(scanId, { limit: 10 });
    const scoreOf = path => ranked.find(row => new URL(row.url).pathname === path)?.linkScore;
    expect(scoreOf('/ssr')).toBeGreaterThan(scoreOf('/noindex'));
  });

  it('lists which pages link here, and where a page links to', () => {
    const inbound = inlinksFor(byPath.get('/ssr'));
    expect(inbound.length).toBe(6);
    expect(inbound[0].fromUrl).toMatch(/^http/);

    const outbound = outlinksFor(byPath.get('/ssr'));
    expect(outbound.length).toBeGreaterThan(0);
    expect(outbound.every(link => link.toUrl.startsWith('http'))).toBe(true);
  });

  it('reports a depth for every seeded URL', () => {
    const distribution = depthDistribution(scanId);
    expect(distribution.find(row => row.depth === 0).urls).toBe(6);
  });

  it('does not group client-rendered shells as duplicate content', () => {
    // /csr has no readable text, so it is left unhashed rather than being
    // reported as identical to every other empty page.
    expect(getGraph(byPath.get('/csr')).contentHash).toBeNull();
    expect(duplicateClusters(scanId)).toEqual([]);
  });
});

describe('site-wide findings', () => {
  it('raises ORPHAN_PAGE with fix steps, at zero points', () => {
    const plan = buildActionPlan(scanId);
    const task = plan.tasks.find(t => t.code === 'ORPHAN_PAGE');
    expect(task.severity).toBe('high');
    expect(task.siteFinding).toBe(true);
    expect(task.scoreImpact).toBe(false);
    expect(task.pointsRecoverable).toBe(0);
    expect(task.how.length).toBeGreaterThan(0);
    expect(task.urlCount).toBeGreaterThan(0);
  });

  it('never lowers a score', () => {
    const db = getDb();
    const points = db
      .prepare("SELECT SUM(points_lost) AS total FROM problems WHERE scan_id = ? AND code = 'ORPHAN_PAGE'")
      .get(scanId).total;
    expect(points).toBe(0);
  });

  it('is rebuilt rather than duplicated when the pass runs twice', async () => {
    const { applySiteFindings } = await import('../src/engine/siteFindings.js');
    const db = getDb();
    const before = db.prepare("SELECT COUNT(*) AS n FROM problems WHERE scan_id = ? AND code = 'ORPHAN_PAGE'").get(scanId).n;
    applySiteFindings(scanId);
    applySiteFindings(scanId);
    const after = db.prepare("SELECT COUNT(*) AS n FROM problems WHERE scan_id = ? AND code = 'ORPHAN_PAGE'").get(scanId).n;
    expect(after).toBe(before);
  });
});

/**
 * Link-following crawl. Seeded with one URL, it has to find the rest itself —
 * the only way to reach pages that are in no sitemap.
 */
describe('spider mode', () => {
  let spiderScanId;

  beforeAll(async () => {
    const { scan } = prepareScan({
      name: 'spider fixture',
      mode: 'quick',
      ownershipAck: true,
      urls: [`${fixture.url}/ssr`],
      config: { crawl: { followLinks: true, maxDepth: 3, maxDiscovered: 50 }, engine: { perDomainRps: 40 } },
    });
    spiderScanId = scan.id;
    await runScanToCompletion(spiderScanId);
  }, 180000);

  it('discovers URLs that were never supplied', () => {
    const rows = getDb()
      .prepare("SELECT source, COUNT(*) AS n FROM urls WHERE scan_id = ? GROUP BY source")
      .all(spiderScanId);
    const bySource = Object.fromEntries(rows.map(row => [row.source, row.n]));
    expect(bySource.manual).toBe(1);
    expect(bySource.discovered).toBeGreaterThan(0);
  });

  it('crawls everything it discovered', () => {
    const urls = getDb().prepare('SELECT COUNT(*) AS n FROM urls WHERE scan_id = ?').get(spiderScanId).n;
    const done = getDb().prepare("SELECT COUNT(*) AS n FROM urls WHERE scan_id = ? AND state = 'done'").get(spiderScanId).n;
    expect(done).toBe(urls);
  });

  it('records the seed at depth 0 and discovered pages deeper', () => {
    const depths = getDb()
      .prepare('SELECT crawl_depth AS depth, COUNT(*) AS n FROM url_graph WHERE scan_id = ? GROUP BY depth ORDER BY depth')
      .all(spiderScanId);
    expect(depths[0]).toEqual({ depth: 0, n: 1 });
    expect(depths.length).toBeGreaterThan(1);
  });

  it('queues each discovered URL once, however many pages link to it', () => {
    const duplicates = getDb()
      .prepare('SELECT normalized_url, COUNT(*) AS n FROM urls WHERE scan_id = ? GROUP BY normalized_url HAVING n > 1')
      .all(spiderScanId);
    expect(duplicates).toEqual([]);
  });

  it('keeps the scan total in step with what it found', () => {
    const scan = getDb().prepare('SELECT url_total, url_done FROM scans WHERE id = ?').get(spiderScanId);
    const actual = getDb().prepare('SELECT COUNT(*) AS n FROM urls WHERE scan_id = ?').get(spiderScanId).n;
    expect(scan.url_total).toBe(actual);
    expect(scan.url_done).toBe(actual);
  });
});
