import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-telegram');

const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { ROOT } = await import('../src/config.js');
const { createApp } = await import('../src/server/index.js');
const telegram = await import('../src/integrations/telegram.js');
const { buildSummaryMessage, buildReportDocument, buildScanPost } = await import('../src/integrations/telegramReport.js');
const { parseCommand, normaliseUrl, isAllowed } = await import('../src/integrations/telegramBot.js');

/**
 * Nothing here reaches api.telegram.org. `fetch` is stubbed, which is also the
 * only way to assert what the client *would* send — the request body is the
 * contract, and a live call would tell us nothing about it.
 */
let lastRequest = null;
let nextResponse = { ok: true, result: {} };

function stubFetch() {
  vi.stubGlobal('fetch', async (url, options) => {
    lastRequest = { url, options };
    return {
      ok: nextResponse.status === undefined || nextResponse.status < 400,
      status: nextResponse.status ?? 200,
      json: async () => nextResponse.body ?? { ok: true, result: nextResponse.result ?? {} },
    };
  });
}

const TOKEN = '123456789:AAFakeTokenForTestsOnlyNotReal12345';

let app;
let scanId;

beforeAll(() => {
  migrate(getDb());
  app = createApp();

  scanId = getDb().prepare(
    `INSERT INTO scans (name, target_domain, mode, status, url_total, url_done, avg_score, median_score)
     VALUES ('telegram fixture', 'example.test', 'quick', 'completed', 2, 2, 61.5, 60)`,
  ).run().lastInsertRowid;

  const insertUrl = getDb().prepare(
    `INSERT INTO urls (scan_id, url, normalized_url, domain, state) VALUES (?, ?, ?, 'example.test', 'done')`,
  );
  const insertResult = getDb().prepare(
    `INSERT INTO url_results (scan_id, url_id, score, raw_score, grade, blocked, http_status, in_sitemap)
     VALUES (?, ?, ?, ?, 'needs-work', ?, 200, 1)`,
  );
  const insertProblem = getDb().prepare(
    `INSERT INTO problems (scan_id, url_id, code, severity, category, points_lost, evidence_json)
     VALUES (?, ?, ?, ?, 'content', 8, '{}')`,
  );

  for (const [index, path] of ['/a', '/b'].entries()) {
    const url = `https://example.test${path}`;
    const urlId = insertUrl.run(scanId, url, url).lastInsertRowid;
    insertResult.run(scanId, urlId, 60 + index, 60 + index, index === 0 ? 1 : 0);
    insertProblem.run(scanId, urlId, 'JS_ONLY_CONTENT', 'high');
    insertProblem.run(scanId, urlId, 'NO_CSP', 'medium');
  }
});

afterAll(() => {
  vi.unstubAllGlobals();
  closeDb();
  temp.cleanup();
});

describe('token redaction', () => {
  it('strips a bot token out of arbitrary text', () => {
    expect(telegram.redactToken(`failed for bot${TOKEN}/getMe`)).toBe('failed for bot<token>/getMe');
  });

  it('leaves text without a token alone', () => {
    expect(telegram.redactToken('connection refused')).toBe('connection refused');
  });
});

describe('HTML escaping', () => {
  it('escapes the three characters Telegram HTML mode cares about', () => {
    expect(telegram.escapeHtml('<b>a & b</b>')).toBe('&lt;b&gt;a &amp; b&lt;/b&gt;');
  });

  it('escapes a hostile page title rather than letting it become markup', () => {
    // Page titles come from crawled sites and are hostile input everywhere else
    // in this codebase; a Telegram message is no different.
    expect(telegram.escapeHtml('<a href="x">click</a>')).not.toContain('<a');
  });
});

describe('the API client', () => {
  beforeAll(stubFetch);

  it('refuses to call without a token instead of building a bad URL', async () => {
    const result = await telegram.getMe(null);
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe('NO_TOKEN');
  });

  it('posts JSON to the right method', async () => {
    nextResponse = { result: { username: 'rillex_bot' } };
    const result = await telegram.getMe(TOKEN);

    expect(result.ok).toBe(true);
    expect(result.result.username).toBe('rillex_bot');
    expect(lastRequest.url).toBe(`https://api.telegram.org/bot${TOKEN}/getMe`);
  });

  it('truncates a message rather than letting Telegram reject it', async () => {
    nextResponse = { result: {} };
    await telegram.sendMessage(TOKEN, 1, 'x'.repeat(9000));
    expect(JSON.parse(lastRequest.options.body).text).toHaveLength(telegram.MAX_MESSAGE_CHARS);
  });

  it('maps Telegram status codes to stable codes', async () => {
    nextResponse = { status: 401, body: { ok: false, description: 'Unauthorized' } };
    expect((await telegram.getMe(TOKEN)).error.code).toBe('BAD_TOKEN');

    nextResponse = { status: 400, body: { ok: false, description: 'Bad Request: chat not found' } };
    expect((await telegram.sendMessage(TOKEN, 1, 'x')).error.code).toBe('CHAT_NOT_FOUND');

    nextResponse = { status: 429, body: { ok: false, description: 'Too Many Requests', parameters: { retry_after: 12 } } };
    const limited = await telegram.sendMessage(TOKEN, 1, 'x');
    expect(limited.error.code).toBe('RATE_LIMITED');
    expect(limited.error.details.retryAfter).toBe(12);
  });

  it('returns a shaped error instead of throwing when the network fails', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new Error(`connect ECONNREFUSED for bot${TOKEN}`);
    });
    const result = await telegram.sendMessage(TOKEN, 1, 'x');

    expect(result.ok).toBe(false);
    expect(result.error.code).toBe('NETWORK');
    // The token must not survive into an error message that gets logged.
    expect(result.error.message).not.toContain(TOKEN);
    stubFetch();
  });

  it('sends a document as multipart with the file attached', async () => {
    nextResponse = { result: {} };
    await telegram.sendDocument(TOKEN, 7, { filename: 'fixes.md', content: '# hello', caption: 'Report' });

    expect(lastRequest.url).toContain('/sendDocument');
    expect(lastRequest.options.body).toBeInstanceOf(FormData);
    expect(lastRequest.options.body.get('chat_id')).toBe('7');
    expect(lastRequest.options.body.get('document')).toBeInstanceOf(Blob);
  });

  it('does not attempt the document when the summary failed', async () => {
    nextResponse = { status: 403, body: { ok: false, description: 'Forbidden: bot was blocked' } };
    const result = await telegram.sendReport(TOKEN, 7, { summary: 'x', filename: 'a.md', document: '# a' });

    expect(result.ok).toBe(false);
    expect(lastRequest.url).toContain('/sendMessage');
  });
});

describe('report formatting', () => {
  it('builds a summary that fits inside one message', () => {
    const post = buildScanPost(scanId);
    expect(post.summary.length).toBeLessThanOrEqual(telegram.MAX_MESSAGE_CHARS);
    expect(post.summary).toContain('telegram fixture');
  });

  it('names the blocking problem rather than only the score', () => {
    const post = buildScanPost(scanId);
    expect(post.summary).toContain('cannot be indexed');
  });

  it('attaches the full plan as a document with a dated filename', () => {
    const post = buildScanPost(scanId);
    expect(post.filename).toMatch(/^telegram-fixture.*\.md$/);
    expect(post.document).toContain('# telegram fixture');
    // The document carries the numbered fix steps; the summary message never can.
    expect(post.document).toContain('**How to fix**');
    expect(post.document).toContain('Content only exists after JavaScript runs');
  });

  it('states what the tool is not, so a developer reading the file alone is not misled', () => {
    expect(buildScanPost(scanId).document).toContain('Search Console');
  });

  it('escapes a hostile scan name in the summary', () => {
    const summary = buildSummaryMessage(
      { name: '<script>alert(1)</script>', urlDone: 1, urlTotal: 1, mode: 'quick', avgScore: 50, blockedCount: 0, aiBlindCount: 0, scanId: 1 },
      null,
    );
    expect(summary).not.toContain('<script>');
    expect(summary).toContain('&lt;script&gt;');
  });

  it('says so plainly when there is nothing to fix', () => {
    const summary = buildSummaryMessage(
      { name: 'clean', urlDone: 5, urlTotal: 5, mode: 'quick', avgScore: 96, blockedCount: 0, aiBlindCount: 0, scanId: 1 },
      { tasks: [], totals: {} },
    );
    expect(summary).toContain('Nothing to fix');
  });

  it('returns null for a scan that does not exist', () => {
    expect(buildScanPost(999999)).toBeNull();
  });

  it('reports the failure counts a reader needs in the document header', () => {
    const document = buildReportDocument(
      { name: 'x', urlDone: 10, urlTotal: 10, mode: 'quick', avgScore: 50, medianScore: 50, blockedCount: 3, aiBlindCount: 2, cloakingCount: 1, urlFailed: 4 },
      { tasks: [], totals: {}, scanName: 'x', urlTotal: 10 },
    );
    expect(document).toContain('**3** pages cannot be indexed');
    expect(document).toContain('**4** URLs failed to fetch');
  });
});

describe('command parsing', () => {
  it('strips the @botname suffix groups add', () => {
    expect(parseCommand('/scan@rillex_bot example.com')).toEqual({ command: '/scan', args: ['example.com'] });
  });

  it('ignores ordinary chat', () => {
    expect(parseCommand('hello everyone')).toBeNull();
    expect(parseCommand('')).toBeNull();
    expect(parseCommand(undefined)).toBeNull();
  });

  it('adds a scheme to a bare hostname', () => {
    expect(normaliseUrl('example.com')).toBe('https://example.com/');
    expect(normaliseUrl('http://example.com/x')).toBe('http://example.com/x');
  });

  it('rejects anything that is not http or https', () => {
    expect(normaliseUrl('javascript:alert(1)')).toBeNull();
    expect(normaliseUrl('file:///etc/passwd')).toBeNull();
    expect(normaliseUrl('')).toBeNull();
  });
});

describe('chat allowlist', () => {
  const config = { telegram: { allowedChatIds: ['-1001234567890', 55] } };

  it('allows a configured chat, comparing as strings', () => {
    // Telegram group ids exceed 2^31 and arrive as numbers; a strict === against
    // a configured string would silently lock the owner out of their own group.
    expect(isAllowed(-1001234567890, config)).toBe(true);
    expect(isAllowed('55', config)).toBe(true);
  });

  it('refuses every chat that is not listed', () => {
    expect(isAllowed(999, config)).toBe(false);
    expect(isAllowed(-1009999999999, config)).toBe(false);
  });

  it('refuses everything when no allowlist is configured', () => {
    expect(isAllowed(1, { telegram: {} })).toBe(false);
    expect(isAllowed(1, {})).toBe(false);
  });
});

describe('the integrations API', () => {
  it('never returns the bot token', async () => {
    await request(app).put('/api/integrations/telegram').send({ botToken: TOKEN, chatId: '-100123' }).expect(200);

    const response = await request(app).get('/api/integrations/telegram').expect(200);
    expect(response.body).toMatchObject({ hasToken: true, chatId: '-100123' });
    expect(JSON.stringify(response.body)).not.toContain(TOKEN);
  });

  it('redacts the token from the general settings endpoint too', async () => {
    const response = await request(app).get('/api/settings').expect(200);
    expect(response.body.config.telegram.botToken).toBe('<set>');
    expect(JSON.stringify(response.body)).not.toContain(TOKEN);
  });

  it('refuses a telegram patch sent to the settings endpoint', async () => {
    // A client that read '<set>' back must not be able to write it in as the
    // real token. Refused outright rather than silently dropped, so the client
    // is not told its change was saved.
    const refused = await request(app).put('/api/settings').send({ telegram: { botToken: '<set>' } }).expect(400);
    expect(refused.body.error.code).toBe('SETTING_LOCKED');
    const response = await request(app).get('/api/integrations/telegram').expect(200);
    expect(response.body.hasToken).toBe(true);
  });

  it('rejects an allowlist that is not an array', async () => {
    const response = await request(app).put('/api/integrations/telegram').send({ allowedChatIds: 'everyone' }).expect(400);
    expect(response.body.error.code).toBe('INVALID_VALUE');
  });

  it('previews a post without sending anything', async () => {
    lastRequest = null;
    const response = await request(app).get(`/api/integrations/telegram/preview/${scanId}`).expect(200);

    expect(response.body.taskCount).toBeGreaterThan(0);
    expect(response.body.documentBytes).toBeGreaterThan(0);
    expect(lastRequest).toBeNull();
  });

  it('404s a preview for a scan that does not exist', async () => {
    await request(app).get('/api/integrations/telegram/preview/999999').expect(404);
  });

  it('surfaces a Telegram failure as a readable error', async () => {
    stubFetch();
    nextResponse = { status: 400, body: { ok: false, description: 'Bad Request: chat not found' } };
    const response = await request(app).post('/api/integrations/telegram/test').send({ chatId: '-100999' }).expect(400);
    expect(response.body.error.code).toBe('CHAT_NOT_FOUND');
  });
});

describe('config isolation', () => {
  it('writes settings to the test config file, never to the repository one', () => {
    // This test exists because it once did the opposite: saving telegram
    // settings through the API wrote the temp database path and a fake token
    // into the developer's real config.json, and the app then pointed at a
    // database that had already been deleted.
    //
    // It checks the *contents* rather than the file's absence — a developer who
    // has configured a real bot legitimately has a config.json, and asserting it
    // does not exist failed the moment anyone actually used the feature.
    expect(temp.configFile).toContain('rillex-telegram');
    expect(JSON.parse(readFileSync(temp.configFile, 'utf8')).telegram.botToken).toBe(TOKEN);

    const repoConfig = path.join(ROOT, 'config.json');
    if (!existsSync(repoConfig)) return;
    const real = readFileSync(repoConfig, 'utf8');
    expect(real).not.toContain(TOKEN);
    expect(real).not.toContain(temp.dir);
  });
});
