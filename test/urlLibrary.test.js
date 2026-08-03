import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-library');

const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { createApp } = await import('../src/server/index.js');
const { librarySites, libraryUrls, libraryPlainText, folderOf } = await import('../src/report/urlLibrary.js');

/**
 * Two scans of the same site plus a second site, so the interesting cases are
 * covered: deduplication across scans, folder grouping, and root-level URLs.
 */
const SCANS = [
  {
    name: 'first crawl', domain: 'alpha.test', urls: [
      'https://alpha.test/',
      'https://alpha.test/about',
      'https://alpha.test/blog/one',
      'https://alpha.test/blog/two',
      'https://alpha.test/shop/a',
    ],
  },
  {
    // Overlaps the first scan entirely, plus one new URL.
    name: 'second crawl', domain: 'alpha.test', urls: [
      'https://alpha.test/',
      'https://alpha.test/blog/one',
      'https://alpha.test/blog/three',
    ],
  },
  { name: 'other site', domain: 'beta.test', urls: ['https://beta.test/', 'https://beta.test/x'] },
];

let app;

beforeAll(() => {
  const db = getDb();
  migrate(db);
  app = createApp();

  const insertScan = db.prepare(
    `INSERT INTO scans (name, target_domain, mode, status, url_total, url_done)
     VALUES (?, ?, 'quick', 'completed', ?, ?)`,
  );
  const insertUrl = db.prepare(
    `INSERT INTO urls (scan_id, url, normalized_url, domain, state) VALUES (?, ?, ?, ?, 'done')`,
  );
  const insertResult = db.prepare(
    `INSERT INTO url_results (scan_id, url_id, score, raw_score, grade, http_status)
     VALUES (?, ?, ?, ?, 'good', 200)`,
  );

  const seed = db.transaction(() => {
    for (const scan of SCANS) {
      const scanId = insertScan.run(scan.name, scan.domain, scan.urls.length, scan.urls.length).lastInsertRowid;
      for (const url of scan.urls) {
        const urlId = insertUrl.run(scanId, url, url, scan.domain).lastInsertRowid;
        insertResult.run(scanId, urlId, 80, 80);
      }
    }
  });
  seed();
});

afterAll(() => {
  closeDb();
  temp.cleanup();
});

describe('folderOf', () => {
  it('uses the first path segment', () => {
    expect(folderOf('https://a.test/blog/one')).toBe('/blog');
    expect(folderOf('https://a.test/blog')).toBe('/blog');
  });

  it('calls a root URL the root folder', () => {
    expect(folderOf('https://a.test/')).toBe('/');
    expect(folderOf('https://a.test')).toBe('/');
  });

  it('does not throw on something that is not a URL', () => {
    expect(folderOf('not a url')).toBe('/');
    expect(folderOf(null)).toBe('/');
  });
});

describe('the site index', () => {
  it('lists every site with a distinct URL count', () => {
    const { sites } = librarySites();
    const alpha = sites.find(site => site.domain === 'alpha.test');

    // Six distinct URLs across two scans that share three of them — not eight.
    expect(alpha.urls).toBe(6);
    expect(alpha.scans).toBe(2);
  });

  it('orders sites by how many URLs are held', () => {
    const counts = librarySites().sites.map(site => site.urls);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
  });

  it('totals distinct URLs, not rows', () => {
    expect(librarySites().totals).toMatchObject({ urls: 8, sites: 2, scans: 3 });
  });
});

describe('one site\'s URLs', () => {
  it('deduplicates across scans', () => {
    const library = libraryUrls('alpha.test');
    expect(library.urlCount).toBe(6);
    expect(new Set(library.plain.split('\n')).size).toBe(6);
  });

  it('groups into folders, biggest first', () => {
    const library = libraryUrls('alpha.test');
    // Count descending, then name ascending, so the folder worth copying is first.
    expect(library.folders.map(folder => [folder.name, folder.count])).toEqual([
      ['/blog', 3],
      ['/', 1],
      ['/about', 1],
      ['/shop', 1],
    ]);
  });

  it('gives every folder its own copyable block', () => {
    const blog = libraryUrls('alpha.test').folders.find(folder => folder.name === '/blog');
    expect(blog.plain.split('\n')).toEqual([
      'https://alpha.test/blog/one',
      'https://alpha.test/blog/three',
      'https://alpha.test/blog/two',
    ]);
  });

  it('emits plain text with nothing to strip out', () => {
    const text = libraryPlainText('alpha.test');
    // The whole point of this screen is pasting the result somewhere else.
    for (const line of text.split('\n')) {
      expect(line).toMatch(/^https?:\/\//);
    }
  });

  it('reports truncation rather than hiding it', () => {
    const library = libraryUrls('alpha.test', { limit: 2 });
    expect(library.urlCount).toBe(2);
    expect(library.truncated).toBe(true);
    expect(libraryUrls('alpha.test').truncated).toBe(false);
  });

  it('returns null for a site that was never crawled', () => {
    expect(libraryUrls('never-seen.test')).toBeNull();
  });
});

describe('the library API', () => {
  it('serves the site index', async () => {
    const response = await request(app).get('/api/library').expect(200);
    expect(response.body.sites).toHaveLength(2);
    expect(response.body.totals.urls).toBe(8);
  });

  it('serves one site grouped into folders', async () => {
    const response = await request(app).get('/api/library/alpha.test').expect(200);
    expect(response.body.urlCount).toBe(6);
    expect(response.body.folders.find(folder => folder.name === '/blog').count).toBe(3);
  });

  it('serves plain text, one URL per line', async () => {
    const response = await request(app).get('/api/library/alpha.test/urls.txt').expect(200);
    expect(response.headers['content-type']).toContain('text/plain');
    expect(response.text.split('\n')).toHaveLength(6);
    expect(response.text).not.toContain('{');
  });

  it('offers the same text as a download', async () => {
    const response = await request(app).get('/api/library/alpha.test/urls.txt?download=1').expect(200);
    expect(response.headers['content-disposition']).toContain('alpha.test-urls.txt');
  });

  it('404s a site with nothing crawled', async () => {
    await request(app).get('/api/library/never-seen.test').expect(404);
    await request(app).get('/api/library/never-seen.test/urls.txt').expect(404);
  });

  it('caps the limit rather than trusting the query string', async () => {
    const response = await request(app).get('/api/library/alpha.test?limit=999999').expect(200);
    expect(response.body.urlCount).toBeLessThanOrEqual(50000);
  });
});
