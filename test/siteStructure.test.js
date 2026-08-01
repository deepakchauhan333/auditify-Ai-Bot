import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-structure');

const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { createApp } = await import('../src/server/index.js');
const { buildStructure, buildStructureReports } = await import('../src/report/siteStructure.js');

/**
 * The tree is seeded directly rather than crawled: this is grouping and
 * aggregation logic, and a fixture crawl would only make the expected numbers
 * harder to state exactly.
 *
 * /                     score 90
 * /about                score 80
 * /blog                 score 70   (a folder index — /blog/* exists)
 * /blog/a               score 60,  orphan, 2 problems (1 blocking)
 * /blog/b               score 50,  duplicate of /blog/a
 * /blog/2024/deep       score 40,  depth 4
 * /docs/api             score 30,  blocked, csr-only, unreachable (no depth)
 */
const PAGES = [
  { path: '/', score: 90, depth: 0, inlinks: 5 },
  { path: '/about', score: 80, depth: 1, inlinks: 3 },
  { path: '/blog', score: 70, depth: 1, inlinks: 4 },
  { path: '/blog/a', score: 60, depth: 2, inlinks: 0, problems: ['critical', 'low'] },
  { path: '/blog/b', score: 50, depth: 2, inlinks: 1, duplicateOf: '/blog/a' },
  { path: '/blog/2024/deep', score: 40, depth: 4, inlinks: 1 },
  { path: '/docs/api', score: 30, depth: null, inlinks: 0, blocked: 1, parity: 'csr-only' },
];

let app;
let scanId;
const idByPath = new Map();

beforeAll(() => {
  const db = getDb();
  migrate(db);
  app = createApp();

  scanId = db.prepare(
    `INSERT INTO scans (name, target_domain, mode, status, url_total, url_done)
     VALUES ('structure fixture', 'example.test', 'quick', 'completed', ?, ?)`,
  ).run(PAGES.length, PAGES.length).lastInsertRowid;

  const insertUrl = db.prepare(
    `INSERT INTO urls (scan_id, url, normalized_url, domain, state) VALUES (?, ?, ?, 'example.test', 'done')`,
  );
  const insertResult = db.prepare(
    `INSERT INTO url_results (scan_id, url_id, score, raw_score, grade, blocked, http_status, parity_verdict, raw_word_count)
     VALUES (@scanId, @urlId, @score, @score, @grade, @blocked, @status, @parity, 300)`,
  );
  const insertGraph = db.prepare(
    `INSERT INTO url_graph (url_id, scan_id, inlinks, outlinks, crawl_depth, link_score, duplicate_of)
     VALUES (@urlId, @scanId, @inlinks, 2, @depth, @linkScore, @duplicateOf)`,
  );
  const insertProblem = db.prepare(
    `INSERT INTO problems (scan_id, url_id, code, severity, category, points_lost)
     VALUES (?, ?, 'TEST_CODE', ?, 'crawl', 1)`,
  );

  const seed = db.transaction(() => {
    for (const page of PAGES) {
      const url = `https://example.test${page.path}`;
      const urlId = insertUrl.run(scanId, url, url).lastInsertRowid;
      idByPath.set(page.path, urlId);
      insertResult.run({
        scanId,
        urlId,
        score: page.score,
        grade: page.score >= 70 ? 'good' : 'needs-work',
        blocked: page.blocked ?? 0,
        status: page.blocked ? 403 : 200,
        parity: page.parity ?? 'ssr',
      });
    }
    for (const page of PAGES) {
      insertGraph.run({
        urlId: idByPath.get(page.path),
        scanId,
        inlinks: page.inlinks,
        depth: page.depth,
        linkScore: page.score / 2,
        duplicateOf: page.duplicateOf ? idByPath.get(page.duplicateOf) : null,
      });
      for (const severity of page.problems ?? []) insertProblem.run(scanId, idByPath.get(page.path), severity);
    }
  });
  seed();
});

afterAll(() => {
  closeDb();
  temp.cleanup();
});

describe('buildStructure', () => {
  it('returns null for a scan that does not exist', () => {
    expect(buildStructure(999999)).toBeNull();
  });

  it('splits the root into folders and pages', () => {
    const root = buildStructure(scanId);

    expect(root.path).toBe('/');
    expect(root.folders.map(folder => folder.name).sort()).toEqual(['blog', 'docs']);
    // `/` and `/about` have nothing beneath them, so they are pages, not folders,
    // and pages come back worst-first.
    expect(root.pages.map(page => page.url)).toEqual(['https://example.test/about', 'https://example.test/']);
  });

  it('counts a folder index page inside its own folder', () => {
    const blog = buildStructure(scanId).folders.find(folder => folder.name === 'blog');
    // /blog, /blog/a, /blog/b and /blog/2024/deep.
    expect(blog.urls).toBe(4);
    expect(blog.avgScore).toBe(55);
    expect(blog.worstScore).toBe(40);
  });

  it('aggregates issues, orphans and depth per folder', () => {
    const blog = buildStructure(scanId).folders.find(folder => folder.name === 'blog');
    expect(blog.issues).toBe(2);
    expect(blog.blockingIssues).toBe(1);
    expect(blog.issuesPerUrl).toBe(0.5);
    expect(blog.orphans).toBe(1);
    expect(blog.duplicates).toBe(1);
    expect(blog.avgDepth).toBe(2.3);

    const docs = buildStructure(scanId).folders.find(folder => folder.name === 'docs');
    expect(docs).toMatchObject({ urls: 1, blocked: 1, csrOnly: 1, avgDepth: null });
  });

  it('puts the worst folder first', () => {
    const root = buildStructure(scanId);
    // blog has the only blocking issue; docs scores worse but blocks nothing.
    expect(root.folders[0].name).toBe('blog');
  });

  it('totals cover the whole subtree, not just this level', () => {
    const root = buildStructure(scanId);
    expect(root.totals.urls).toBe(PAGES.length);
    expect(root.totals.worstScore).toBe(30);

    const blog = buildStructure(scanId, { path: '/blog' });
    // Drilling in reports the same count the folder row promised.
    expect(blog.totals.urls).toBe(4);
  });

  it('drills into a sub-folder and keeps the breadcrumb trail', () => {
    const blog = buildStructure(scanId, { path: '/blog' });

    expect(blog.path).toBe('/blog');
    expect(blog.breadcrumbs).toEqual([{ name: '/', path: '/' }, { name: 'blog', path: '/blog' }]);
    expect(blog.folders.map(folder => folder.path)).toEqual(['/blog/2024']);
    expect(blog.pages.map(page => page.url)).toEqual([
      'https://example.test/blog/b',
      'https://example.test/blog/a',
      'https://example.test/blog',
    ]);
  });

  it('sorts pages worst-first so the truncation keeps what matters', () => {
    const pages = buildStructure(scanId).pages.map(page => page.score);
    expect(pages).toEqual([...pages].sort((a, b) => a - b));
  });

  it('honours pageLimit but still reports the true count', () => {
    const blog = buildStructure(scanId, { path: '/blog', pageLimit: 1 });
    expect(blog.pages).toHaveLength(1);
    expect(blog.pageCount).toBe(3);
  });

  it('returns an empty level for a path nothing matches', () => {
    const missing = buildStructure(scanId, { path: '/nope' });
    expect(missing.folders).toEqual([]);
    expect(missing.pages).toEqual([]);
    expect(missing.totals).toMatchObject({ urls: 0, avgScore: null, issuesPerUrl: 0 });
  });
});

describe('buildStructureReports', () => {
  it('returns null when the scan has no rows', () => {
    expect(buildStructureReports(999999)).toBeNull();
  });

  it('lists orphans and unreachable pages separately', () => {
    const reports = buildStructureReports(scanId);

    expect(reports.orphans.map(row => row.url)).toEqual([
      'https://example.test/blog/a',
      'https://example.test/docs/api',
    ]);
    // /docs/api has no depth at all — nothing links to it from an entry point.
    expect(reports.unreachable.map(row => row.url)).toEqual(['https://example.test/docs/api']);
    expect(reports.totals).toMatchObject({ urls: 7, graphed: 7, orphans: 2, unreachable: 1, duplicateUrls: 1, maxDepth: 4 });
  });

  it('orders the deepest pages first and buckets the depth histogram', () => {
    const reports = buildStructureReports(scanId);

    expect(reports.deepest[0]).toMatchObject({ url: 'https://example.test/blog/2024/deep', crawlDepth: 4 });
    expect(reports.depthDistribution).toEqual([
      { depth: 0, urls: 1 },
      { depth: 1, urls: 2 },
      { depth: 2, urls: 2 },
      { depth: 4, urls: 1 },
    ]);
  });

  it('groups duplicates under the URL they duplicate', () => {
    const [group] = buildStructureReports(scanId).duplicates;
    expect(group.canonical).toBe('https://example.test/blog/a');
    expect(group.count).toBe(2);
    expect(group.urls.map(row => row.url)).toEqual(['https://example.test/blog/b']);
  });

  it('ranks pages by internal link score', () => {
    const reports = buildStructureReports(scanId);
    const scores = reports.mostLinked.map(row => row.linkScore);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(reports.mostLinked[0].url).toBe('https://example.test/');
  });
});

describe('a scan with no link graph', () => {
  it('reports zero graphed URLs so the UI does not claim there are no orphans', () => {
    const db = getDb();
    const bare = db.prepare(
      `INSERT INTO scans (name, mode, status, url_total, url_done) VALUES ('no graph', 'quick', 'completed', 1, 1)`,
    ).run().lastInsertRowid;
    const urlId = db.prepare(
      `INSERT INTO urls (scan_id, url, normalized_url, domain, state)
       VALUES (?, 'https://bare.test/', 'https://bare.test/', 'bare.test', 'done')`,
    ).run(bare).lastInsertRowid;
    db.prepare(
      `INSERT INTO url_results (scan_id, url_id, score, raw_score, grade, http_status)
       VALUES (?, ?, 50, 50, 'needs-work', 200)`,
    ).run(bare, urlId);

    const reports = buildStructureReports(bare);
    expect(reports.totals).toMatchObject({ urls: 1, graphed: 0, orphans: 0 });
    // The folder tree still works — it needs no graph at all.
    expect(buildStructure(bare).totals.urls).toBe(1);
  });
});

describe('GET /api/scans/:id/structure', () => {
  it('serves the root level', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/structure`).expect(200);
    expect(response.body.path).toBe('/');
    expect(response.body.folders).toHaveLength(2);
  });

  it('serves a nested path', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/structure?path=/blog/2024`).expect(200);
    expect(response.body.breadcrumbs.map(crumb => crumb.name)).toEqual(['/', 'blog', '2024']);
    expect(response.body.pages).toHaveLength(1);
  });

  it('caps pageLimit rather than trusting the query string', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/structure?pageLimit=999999`).expect(200);
    expect(response.body.pages.length).toBeLessThanOrEqual(2000);
  });

  it('404s for an unknown scan', async () => {
    const response = await request(app).get('/api/scans/999999/structure').expect(404);
    expect(response.body.error.code).toBeDefined();
  });
});

describe('GET /api/scans/:id/structure-reports', () => {
  it('returns every report in one payload', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/structure-reports`).expect(200);
    expect(Object.keys(response.body).sort()).toEqual([
      'deepest', 'depthDistribution', 'duplicates', 'mostLinked', 'orphans', 'totals', 'unreachable',
    ]);
  });
});

describe('GET /api/scans/:id/broken-links', () => {
  it('returns an empty list when no links were recorded', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/broken-links`).expect(200);
    expect(response.body.items).toEqual([]);
  });
});
