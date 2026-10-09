import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { useTempDatabase } from './helpers/db.js';
import { words } from './fixtures/server.js';

const temp = useTempDatabase('rillex-spider');

const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { prepareScan } = await import('../src/engine/scanSetup.js');
const { runScanToCompletion } = await import('../src/engine/runner.js');
const { getScan } = await import('../src/db/queries/scans.js');

const page = (title, links) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>
  <body><main><h1>${title}</h1><p>${words(200)}</p>${links.map(href => `<a href="${href}">${href}</a>`).join(' ')}</main></body></html>`;

const SITE = {
  '/': ['/a', '/private/secret', '/deep1', '/photo.jpg', '/tag/news', 'https://other-site.test/', '/a'],
  '/a': ['/a/b', '/'],
  '/a/b': ['/'],
  '/deep1': ['/deep2'],
  '/deep2': ['/deep3'],
  '/deep3': ['/deep4'],
  '/private/secret': ['/'],
  '/tag/news': ['/'],
};

let server;
let origin;
let scanId;
const requested = new Set();

const crawledPaths = () => new Map(getDb()
  .prepare('SELECT normalized_url, discovery_depth, state FROM urls WHERE scan_id = ?')
  .all(scanId)
  .map(row => [new URL(row.normalized_url).pathname, row]));

beforeAll(async () => {
  migrate(getDb());
  server = http.createServer((req, res) => {
    requested.add(req.url);
    if (req.url === '/robots.txt') return res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *\nDisallow: /private/\n');
    const links = SITE[req.url];
    if (!links) return res.writeHead(404).end('not found');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page(req.url, links));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;

  ({ scan: { id: scanId } } = prepareScan({
    mode: 'quick',
    ownershipAck: true,
    urls: [`${origin}/`],
    config: {
      crawl: { followLinks: true, maxDepth: 2, exclude: ['/tag/'] },
      engine: { perDomainRps: 50 },
      externalLinks: { enabled: false },
    },
  }));
  await runScanToCompletion(scanId);
}, 120000);

afterAll(async () => {
  await new Promise(resolve => server.close(resolve));
  closeDb();
  temp.cleanup();
});

describe('link-following crawl', () => {
  it('finds and crawls pages it was never given, up to the depth limit', () => {
    const paths = crawledPaths();
    for (const path of ['/', '/a', '/a/b', '/deep1', '/deep2']) expect(paths.get(path)?.state, path).toBe('done');
    expect(paths.get('/a/b').discovery_depth).toBe(2);
    expect(paths.has('/deep3')).toBe(false);
  });

  it('never fetches a page robots.txt disallows', () => {
    expect(crawledPaths().has('/private/secret')).toBe(false);
    expect(requested.has('/private/secret')).toBe(false);
  });

  it('skips excluded paths, binary files and other sites', () => {
    const paths = crawledPaths();
    expect(paths.has('/tag/news')).toBe(false);
    expect(paths.has('/photo.jpg')).toBe(false);
    expect([...paths.keys()].some(path => path.includes('other-site'))).toBe(false);
  });

  it('reports what it left out and why', () => {
    const { crawl } = getScan(scanId).summaryJson;
    expect(crawl.discovered).toBe(4);
    expect(crawl.skipped.robots).toBe(1);
    expect(crawl.skipped['depth-limit']).toBe(1);
    expect(crawl.skipped.excluded).toBe(1);
    expect(crawl.skipped['file-type']).toBe(1);
    expect(crawl.samples.robots[0]).toBe(`${origin}/private/secret`);
  });

  it('keeps each URL\'s depth across a resume instead of restarting at zero', async () => {
    // Requeue the depth-2 page as if the process had died before it ran. A
    // resume that forgot depths would treat it as a seed and queue /deep3.
    getDb().prepare("UPDATE urls SET state = 'queued' WHERE scan_id = ? AND normalized_url = ?").run(scanId, `${origin}/deep2`);
    await runScanToCompletion(scanId);
    expect(crawledPaths().has('/deep3')).toBe(false);
  });
});
