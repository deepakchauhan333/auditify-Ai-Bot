import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { useTempDatabase } from './helpers/db.js';
import { words } from './fixtures/server.js';

const temp = useTempDatabase('rillex-cross-url');

const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { prepareScan } = await import('../src/engine/scanSetup.js');
const { runScanToCompletion } = await import('../src/engine/runner.js');

const SHARED_DESCRIPTION = 'One description pasted onto every product page by the template, word for word.';

function page({ title, description, links }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
    <meta name="description" content="${description}"></head>
    <body><main><h1>${title}</h1><p>${words(300)}</p>${links}</main></body></html>`;
}

const PAGES = {
  '/': () => page({ title: 'Home page of the test shop', description: 'The home page has its own description that nothing else uses.', links: '<a href="/a">a</a> <a href="/b">b</a> <a href="/c">c</a>' }),
  '/a': () => page({ title: 'Blue widget, the first product', description: SHARED_DESCRIPTION, links: '<a href="/">home</a>' }),
  '/b': () => page({ title: 'Red widget, the second product', description: SHARED_DESCRIPTION, links: '<a href="/">home</a>' }),
  '/c': () => page({ title: 'Green widget with its own text', description: 'A description written for this page alone, unlike the others.', links: '<a href="/">home</a>' }),
};

let server;
let origin;
let problemsByPath;

beforeAll(async () => {
  migrate(getDb());
  server = http.createServer((req, res) => {
    if (req.url === '/robots.txt') return res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *\nAllow: /\n');
    const render = PAGES[req.url];
    if (!render) return res.writeHead(404).end('not found');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(render());
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;

  const { scan } = prepareScan({
    mode: 'quick',
    ownershipAck: true,
    urls: Object.keys(PAGES).map(path => origin + path),
    config: { externalLinks: { enabled: false } },
  });
  await runScanToCompletion(scan.id);

  const rows = getDb()
    .prepare('SELECT u.url, p.code FROM problems p JOIN urls u ON u.id = p.url_id WHERE p.scan_id = ?')
    .all(scan.id);
  problemsByPath = new Map(Object.keys(PAGES).map(path => [path, []]));
  for (const row of rows) problemsByPath.get(new URL(row.url).pathname)?.push(row.code);
}, 120000);

afterAll(async () => {
  await new Promise(resolve => server.close(resolve));
  closeDb();
  temp.cleanup();
});

describe('cross-URL duplicate pass', () => {
  it('flags every page that shares a meta description', () => {
    expect(problemsByPath.get('/a')).toContain('DUPLICATE_META_DESC');
    expect(problemsByPath.get('/b')).toContain('DUPLICATE_META_DESC');
  });

  it('leaves pages with their own description alone', () => {
    expect(problemsByPath.get('/')).not.toContain('DUPLICATE_META_DESC');
    expect(problemsByPath.get('/c')).not.toContain('DUPLICATE_META_DESC');
  });

  it('does not report a page as both an orphan and a sitemap orphan', () => {
    for (const codes of problemsByPath.values()) {
      expect(codes.includes('ORPHAN_PAGE') && codes.includes('SITEMAP_ORPHAN')).toBe(false);
    }
  });
});
