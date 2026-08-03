import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-api');

const { startFixtureServer } = await import('./fixtures/server.js');
const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { createApp } = await import('../src/server/index.js');
const { prepareScan } = await import('../src/engine/scanSetup.js');
const { runScanToCompletion } = await import('../src/engine/runner.js');
const { allUrls } = await import('../src/db/queries/urls.js');

let app;
let fixture;
let scanId;
let urlId;

beforeAll(async () => {
  migrate(getDb());
  app = createApp();
  fixture = await startFixtureServer();

  const { scan } = prepareScan({
    name: 'api fixture scan',
    mode: 'quick',
    ownershipAck: true,
    urls: [`${fixture.url}/ssr`, `${fixture.url}/csr`, `${fixture.url}/noindex`, `${fixture.url}/xss`],
  });
  scanId = scan.id;
  await runScanToCompletion(scanId);
  urlId = allUrls(scanId)[0].id;
}, 120000);

afterAll(async () => {
  await fixture?.close();
  closeDb();
  temp.cleanup();
});

describe('GET /api/health', () => {
  it('reports version, schema and database', async () => {
    const response = await request(app).get('/api/health').expect(200);
    expect(response.body).toMatchObject({ ok: true, schemaVersion: '1' });
    expect(response.body.db.sizeBytes).toBeGreaterThan(0);
    expect(response.body.browser).toHaveProperty('ready');
  });
});

describe('GET /api/bots', () => {
  it('returns all 38 bots', async () => {
    const response = await request(app).get('/api/bots').expect(200);
    expect(response.body.total).toBe(38);
    expect(response.body.items[0]).toMatchObject({ key: expect.any(String), tier: expect.any(String) });
  });

  it('filters by tier', async () => {
    const response = await request(app).get('/api/bots?tier=ai').expect(200);
    expect(response.body.total).toBe(17);
  });

  it('rejects an unknown tier', async () => {
    const response = await request(app).get('/api/bots?tier=nope').expect(400);
    expect(response.body.error.code).toBe('INVALID_TIER');
  });

  it('refuses to change an immutable field', async () => {
    const response = await request(app).patch('/api/bots/gptbot').send({ tier: 'search' }).expect(400);
    expect(response.body.error.code).toBe('IMMUTABLE_FIELD');
  });

  it('refuses to disable the control bot', async () => {
    const response = await request(app).patch('/api/bots/chrome-baseline').send({ enabled: false }).expect(400);
    expect(response.body.error.code).toBe('CONTROL_BOT_LOCKED');
  });

  it('updates an allowed field', async () => {
    const response = await request(app).patch('/api/bots/ccbot').send({ enabled: false }).expect(200);
    expect(response.body.enabled).toBe(false);
    await request(app).patch('/api/bots/ccbot').send({ enabled: true }).expect(200);
  });

  it('rejects a custom bot with no user agent and no robots-only mode', async () => {
    const response = await request(app)
      .post('/api/bots')
      .send({ key: 'x', name: 'X', company: 'X', tier: 'ai', robotsToken: 'X' })
      .expect(400);
    expect(response.body.error.code).toBe('MISSING_FIELD');
  });
});

describe('POST /api/discover/validate-urls', () => {
  it('normalises, dedupes and reports invalid lines', async () => {
    const response = await request(app)
      .post('/api/discover/validate-urls')
      .send({ urls: ['example.com/a?utm_source=x', 'https://example.com/a', 'not a url'] })
      .expect(200);
    expect(response.body.validCount).toBe(1);
    expect(response.body.duplicates).toBe(1);
    expect(response.body.invalidCount).toBe(1);
  });

  it('accepts raw pasted text', async () => {
    const response = await request(app)
      .post('/api/discover/validate-urls')
      .send({ urls: 'https://a.com/1\nhttps://a.com/2' })
      .expect(200);
    expect(response.body.validCount).toBe(2);
  });

  it('returns counts and samples, not every URL', async () => {
    // The screen only ever displays a count. Echoing the whole list back cost a
    // megabyte per keystroke at 10,000 URLs, and the browser discarded all of it.
    const urls = Array.from({ length: 5000 }, (_, i) => `https://sample.test/page-${i}`);
    const response = await request(app).post('/api/discover/validate-urls').send({ urls }).expect(200);

    expect(response.body.validCount).toBe(5000);
    expect(response.body.valid).toHaveLength(20);
    expect(JSON.stringify(response.body).length).toBeLessThan(8000);
  });
});

describe('POST /api/scans', () => {
  it('creates a scan straight from pasted text', async () => {
    const response = await request(app)
      .post('/api/scans')
      .send({
        urls: 'https://paste.test/a\nhttps://paste.test/b\n# a comment line',
        mode: 'quick',
        ownershipAck: true,
      })
      .expect(201);
    expect(response.body.urlTotal).toBe(2);
  });

  it('refuses without the ownership acknowledgement', async () => {
    const response = await request(app)
      .post('/api/scans')
      .send({ urls: ['https://example.com/'], mode: 'quick' })
      .expect(400);
    expect(response.body.error.code).toBe('OWNERSHIP_ACK_REQUIRED');
  });

  it('refuses an unknown mode', async () => {
    const response = await request(app)
      .post('/api/scans')
      .send({ urls: ['https://example.com/'], mode: 'turbo', ownershipAck: true })
      .expect(400);
    expect(response.body.error.code).toBe('INVALID_MODE');
  });

  it('refuses a list with no valid URL', async () => {
    const response = await request(app)
      .post('/api/scans')
      .send({ urls: ['nope'], mode: 'quick', ownershipAck: true })
      .expect(400);
    expect(response.body.error.code).toBe('NO_VALID_URLS');
  });

  it('creates a scan without starting it and force-adds the control bot', async () => {
    const response = await request(app)
      .post('/api/scans')
      .send({ urls: ['https://example.com/a'], mode: 'deep', botKeys: ['gptbot'], ownershipAck: true })
      .expect(201);
    expect(response.body.status).toBe('created');
    expect(response.body.botKeys).toContain('chrome-baseline');
    expect(response.body.urlTotal).toBe(1);
    expect(response.body.estimatedDurationMs).toBeGreaterThan(0);
  });
});

describe('scan results', () => {
  it('GET /api/scans/:id returns the full object', async () => {
    const response = await request(app).get(`/api/scans/${scanId}`).expect(200);
    expect(response.body).toMatchObject({ id: scanId, status: 'completed', mode: 'quick' });
    expect(response.body.configJson.engine).toBeTruthy();
  });

  it('404s an unknown scan', async () => {
    const response = await request(app).get('/api/scans/99999').expect(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });

  it('400s a non-numeric id', async () => {
    await request(app).get('/api/scans/abc').expect(400);
  });

  it('GET /summary holds the matrix invariant for every bot', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/summary`).expect(200);
    expect(response.body.avgScore).not.toBeNull();
    for (const row of response.body.botMatrix) {
      expect(`${row.botKey}:${row.ok + row.blocked + row.blind + row.divergent + row.error}`)
        .toBe(`${row.botKey}:${row.probedCount}`);
    }
  });

  it('GET /urls paginates and filters', async () => {
    const all = await request(app).get(`/api/scans/${scanId}/urls`).expect(200);
    expect(all.body.total).toBe(4);
    expect(all.body.items[0]).toHaveProperty('parityPct');

    const filtered = await request(app).get(`/api/scans/${scanId}/urls?code=NOINDEX`).expect(200);
    expect(filtered.body.total).toBe(1);

    const paged = await request(app).get(`/api/scans/${scanId}/urls?limit=2&page=2`).expect(200);
    expect(paged.body.items).toHaveLength(2);
    expect(paged.body.totalPages).toBe(2);
  });

  it('GET /urls rejects an unknown sort or outcome', async () => {
    expect((await request(app).get(`/api/scans/${scanId}/urls?sort=colour`).expect(400)).body.error.code).toBe('INVALID_SORT');
    expect((await request(app).get(`/api/scans/${scanId}/urls?outcome=maybe`).expect(400)).body.error.code).toBe('INVALID_OUTCOME');
  });

  it('GET /urls/:urlId returns the detail payload', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/urls/${urlId}`).expect(200);
    expect(response.body).toHaveProperty('categories');
    expect(response.body).toHaveProperty('bots');
    expect(response.body).toHaveProperty('problems');
    expect(response.body.categories.reduce((sum, c) => sum + c.max, 0)).toBeGreaterThan(0);
  });

  it('stores a hostile page title verbatim rather than sanitising it', async () => {
    const list = await request(app).get(`/api/scans/${scanId}/urls?search=xss`).expect(200);
    const detail = await request(app).get(`/api/scans/${scanId}/urls/${list.body.items[0].urlId}`).expect(200);
    expect(detail.body.meta.title).toBe('<img src=x onerror=alert(1)>');
  });

  it('GET /diff explains that capture is off rather than 500ing', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/urls/${urlId}/diff`).expect(400);
    expect(response.body.error.code).toBe('CAPTURE_DISABLED');
  });

  it('GET /matrix returns rows, and per-bot URLs when asked', async () => {
    const grid = await request(app).get(`/api/scans/${scanId}/matrix`).expect(200);
    expect(grid.body.items.length).toBeGreaterThan(0);

    const perBot = await request(app).get(`/api/scans/${scanId}/matrix?botKey=gptbot`).expect(200);
    expect(perBot.body.botKey).toBe('gptbot');
    expect(perBot.body.items).toHaveLength(4);
  });

  it('GET /problems carries the fix copy', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/problems`).expect(200);
    const noindex = response.body.items.find(problem => problem.code === 'NOINDEX');
    expect(noindex.fix).toMatch(/remove/i);
    expect(noindex.sampleUrls.length).toBeGreaterThan(0);
  });

  it('GET /action-plan returns ranked tasks with fix steps', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/action-plan`).expect(200);
    expect(response.body.tasks.length).toBeGreaterThan(0);
    expect(response.body.totals.tasks).toBe(response.body.tasks.length);

    const task = response.body.tasks[0];
    expect(task.rank).toBe(1);
    expect(task.how.length).toBeGreaterThan(0);
    expect(task.searchUrl).toMatch(/^https:\/\/www\.google\.com\/search\?q=/);
    expect(task.sampleUrls.length).toBeGreaterThan(0);
  });

  it('GET /action-plan?format=markdown returns pasteable Markdown', async () => {
    const response = await request(app)
      .get(`/api/scans/${scanId}/action-plan?format=markdown`)
      .expect(200);
    expect(response.headers['content-type']).toMatch(/text\/markdown/);
    expect(response.text).toContain('# Crawlability fixes');
    expect(response.text).toContain('**How to fix**');
  });

  it('GET /domains reports stage-0 facts', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/domains`).expect(200);
    expect(response.body.items[0].robotsExists).toBe(true);
    expect(response.body.items[0].sitemapUrlCount).toBe(3);
  });

  it('GET /events returns the persisted log', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/events`).expect(200);
    expect(response.body.items.length).toBeGreaterThan(0);
  });
});

describe('exports', () => {
  it('CSV has one row per URL plus a header', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/export.csv`).expect(200);
    expect(response.headers['content-type']).toMatch(/text\/csv/);
    const lines = response.text.trim().split('\n');
    expect(lines).toHaveLength(5);
    expect(lines[0].split(',')).toHaveLength(36);
  });

  it('bots CSV has one row per URL × bot', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/export.bots.csv`).expect(200);
    const lines = response.text.trim().split('\n');
    expect(lines.length).toBe(4 * 6 + 1);
  });

  it('JSON export nests summary and URLs', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/export.json`).expect(200);
    expect(response.body.urls).toHaveLength(4);
    expect(response.body.summary.botMatrix.length).toBeGreaterThan(0);
  });

  it('task CSV has one row per task plus a header', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/export.tasks.csv`).expect(200);
    expect(response.headers['content-type']).toMatch(/text\/csv/);
    const lines = response.text.trim().split('\n');
    expect(lines[0]).toContain('rank,code,title,severity');
    expect(lines.length).toBeGreaterThan(1);
  });

  it('Markdown export is a pasteable plan', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/export.md`).expect(200);
    expect(response.headers['content-disposition']).toMatch(/\.md"$/);
    expect(response.text).toContain('# Crawlability fixes');
  });

  it('NDJSON export is one object per line', async () => {
    const response = await request(app).get(`/api/scans/${scanId}/export.json?ndjson=1`).expect(200);
    const lines = response.text.trim().split('\n');
    expect(lines).toHaveLength(6);
    expect(JSON.parse(lines[0]).type).toBe('scan');
  });
});

describe('settings', () => {
  it('returns the merged config and the shipped defaults', async () => {
    const response = await request(app).get('/api/settings').expect(200);
    expect(response.body.config.engine.perDomainRps).toBeGreaterThan(0);
    expect(response.body.defaults.engine.perDomainRps).toBe(10);
  });

  it('refuses an unsafe crawl rate', async () => {
    const response = await request(app).put('/api/settings').send({ engine: { perDomainRps: 500 } }).expect(400);
    expect(response.body.error.code).toBe('UNSAFE_RATE');
  });

  it('refuses a malformed Chrome version', async () => {
    const response = await request(app).put('/api/settings').send({ bots: { chromeVersion: '140' } }).expect(400);
    expect(response.body.error.code).toBe('INVALID_VALUE');
  });

  it('returns weights that sum to 100', async () => {
    const response = await request(app).get('/api/settings/weights').expect(200);
    expect(response.body.categories.reduce((sum, c) => sum + c.weight, 0)).toBe(100);
  });

  it('refuses weights that do not sum to 100', async () => {
    const weights = (await request(app).get('/api/settings/weights')).body;
    weights.categories[0].weight = 30;
    const response = await request(app).put('/api/settings/weights').send(weights).expect(400);
    expect(response.body.error.code).toBe('WEIGHTS_SUM');
  });
});

describe('rescore', () => {
  it('recomputes every URL without crawling', async () => {
    const response = await request(app).post(`/api/scans/${scanId}/rescore`).expect(200);
    expect(response.body.updated).toBe(4);
    expect(response.body.failed).toBe(0);
    expect(response.body.avgScoreAfter).toBe(response.body.avgScoreBefore);
  });
});

describe('compare', () => {
  it('rejects two scans of different sites', async () => {
    const other = await request(app)
      .post('/api/scans')
      .send({ urls: ['https://elsewhere.example/a'], mode: 'quick', ownershipAck: true })
      .expect(201);
    const response = await request(app).post('/api/compare').send({ scanA: scanId, scanB: other.body.id }).expect(400);
    expect(response.body.error.code).toBe('SCAN_MISMATCH');
  });

  it('reports no change when comparing a scan with itself', async () => {
    const response = await request(app).post('/api/compare').send({ scanA: scanId, scanB: scanId }).expect(200);
    expect(response.body.urls).toMatchObject({ improved: 0, regressed: 0, unchanged: 4, added: 0, removed: 0 });
    expect(response.body.avgScoreDelta).toBe(0);
  });
});

describe('errors and routing', () => {
  it('uses the documented error envelope', async () => {
    const response = await request(app).get('/api/nope').expect(404);
    expect(response.body.error).toMatchObject({ code: 'NOT_FOUND', message: expect.any(String), details: {} });
  });

  it('serves the shell for an unknown non-API path', async () => {
    const response = await request(app).get('/anything').expect(200);
    expect(response.text).toContain('Rillex Bot Vision');
  });
});

describe('bug fixes reported from real use', () => {
  it('honours an explicit bot selection in every mode', async () => {
    const search = ['googlebot-smartphone', 'bingbot-desktop', 'duckduckbot'];
    for (const mode of ['quick', 'standard', 'deep']) {
      const response = await request(app)
        .post('/api/scans')
        .send({ urls: ['https://botsel.test/'], mode, botKeys: search, ownershipAck: true })
        .expect(201);
      // Deep used to overrule the picker and probe all 38, so a report came back
      // full of AI-crawler findings for someone who had deselected them.
      expect(response.body.botKeys, mode).not.toContain('gptbot');
      expect(response.body.botKeys.length, mode).toBeLessThan(10);
    }
  });

  it('finds the URL column in a spreadsheet export', async () => {
    // Taking column one blindly turned a 4,000-row sheet into 20 URLs.
    const sheet = 'category,url\n' + Array.from({ length: 50 }, (_, i) => `cat-${i % 5},https://sheet.test/p${i}`).join('\n');
    const response = await request(app).post('/api/discover/validate-urls').send({ urls: sheet }).expect(200);
    expect(response.body.validCount).toBe(50);
  });

  it('reads a semicolon-separated export, which is what Excel makes in most locales', async () => {
    const sheet = 'url;title\n' + Array.from({ length: 30 }, (_, i) => `https://semi.test/p${i};Page ${i}`).join('\n');
    const response = await request(app).post('/api/discover/validate-urls').send({ urls: sheet }).expect(200);
    expect(response.body.validCount).toBe(30);
  });

  it('refuses to treat an id column as a list of websites', async () => {
    // `new URL('https://0')` yields hostname 0.0.0.0, so a sheet of ids became
    // thousands of crawl targets pointing at nothing.
    const response = await request(app).post('/api/discover/validate-urls').send({ urls: ['0', '1', '12345'] }).expect(200);
    expect(response.body.validCount).toBe(0);
  });
});
