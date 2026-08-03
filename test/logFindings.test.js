import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-logfindings');

const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { createApp } = await import('../src/server/index.js');
const { logFindings, scoreFor, verdictFor } = await import('../src/logs/findings.js');

let app;
let nextId = 0;

/** Builds an analysis from a compact description of its hits. */
function makeAnalysis(name, hits) {
  const db = getDb();
  const analysisId = db
    .prepare("INSERT INTO log_analysis (name, source_file, line_count) VALUES (?, 'test.log', ?)")
    .run(name, hits.length).lastInsertRowid;

  const insert = db.prepare(
    `INSERT INTO log_hits (analysis_id, ts, ip, method, path, status, bytes, bot_key, verified)
     VALUES (@analysisId, @ts, @ip, 'GET', @path, @status, 1000, @botKey, @verified)`,
  );
  const write = db.transaction(rows => {
    for (const row of rows) {
      nextId++;
      insert.run({
        analysisId,
        ts: `2026-07-${String((nextId % 28) + 1).padStart(2, '0')}T10:00:00.000Z`,
        ip: row.ip ?? '66.249.66.1',
        path: row.path ?? '/',
        status: row.status ?? 200,
        // `??` would turn an explicit null back into the default, so "a hit from
        // no recognised bot" — the case LOG_NO_BOT_TRAFFIC exists for — could
        // not be expressed at all.
        botKey: 'botKey' in row ? row.botKey : 'googlebot-smartphone',
        verified: row.verified ?? 'verified',
      });
    }
  });
  write(hits);
  return analysisId;
}

const repeat = (count, row) => Array.from({ length: count }, () => row);
const codesOf = analysisId => logFindings(analysisId).findings.map(finding => finding.code);

beforeAll(() => {
  migrate(getDb());
  app = createApp();
});

afterAll(() => {
  closeDb();
  temp.cleanup();
});

describe('scoring', () => {
  it('starts at 100 and subtracts for what is wrong', () => {
    expect(scoreFor([])).toBe(100);
    expect(scoreFor([{ severity: 'medium' }])).toBe(92);
    expect(scoreFor([{ severity: 'critical' }])).toBe(70);
  });

  it('never goes below zero however much is wrong', () => {
    expect(scoreFor(Array.from({ length: 20 }, () => ({ severity: 'critical' })))).toBe(0);
  });

  it('turns a score into words a non-technical reader can act on', () => {
    expect(verdictFor(95).grade).toBe('good');
    expect(verdictFor(75).grade).toBe('needs-work');
    expect(verdictFor(50).grade).toBe('poor');
    expect(verdictFor(10).grade).toBe('critical');
    for (const score of [95, 75, 50, 10]) {
      // The headline is the whole point — it has to be a sentence, not a label.
      expect(verdictFor(score).headline).toMatch(/\s/);
    }
  });
});

describe('a healthy log', () => {
  it('reports nothing and scores 100', () => {
    const id = makeAnalysis('healthy', [
      ...repeat(50, { path: '/page' }),
      ...repeat(20, { botKey: 'gptbot', verified: 'verified', ip: '20.15.240.1' }),
      ...repeat(15, { botKey: 'bingbot-desktop', verified: 'verified', ip: '40.77.167.1' }),
    ]);
    const result = logFindings(id);

    expect(result.findings).toEqual([]);
    expect(result.score).toBe(100);
    expect(result.grade).toBe('good');
  });
});

describe('what the checks catch', () => {
  it('catches traffic faking a bot identity', () => {
    const id = makeAnalysis('spoofed', [
      ...repeat(80, {}),
      ...repeat(20, { verified: 'spoofed', ip: '198.51.100.20' }),
      ...repeat(10, { botKey: 'gptbot', verified: 'verified' }),
    ]);
    const finding = logFindings(id).findings.find(f => f.code === 'LOG_SPOOFED_BOTS');

    expect(finding.severity).toBe('critical');
    expect(finding.evidence.spoofedHits).toBe(20);
    expect(finding.evidence.topSources[0].ip).toBe('198.51.100.20');
  });

  it('never names a specific company in the spoofing copy', () => {
    const id = makeAnalysis('spoofed-gpt', [
      ...repeat(80, { botKey: 'gptbot' }),
      ...repeat(20, { botKey: 'gptbot', verified: 'spoofed', ip: '198.51.100.21' }),
    ]);
    const finding = logFindings(id).findings.find(f => f.code === 'LOG_SPOOFED_BOTS');

    // The evidence names the impersonated bot. The copy must not, or a log full
    // of fake GPTBot traffic gets a headline about Google.
    const copy = `${finding.title} ${finding.plain} ${finding.why}`;
    expect(copy).not.toMatch(/Googlebot|Google\b/);
    expect(finding.evidence.topSources[0].claimedToBe).toBe('gptbot');
  });

  it('separates a broken server from a missing page', () => {
    const errors = makeAnalysis('5xx', [...repeat(80, {}), ...repeat(20, { status: 503, path: '/checkout' })]);
    const missing = makeAnalysis('404', [...repeat(80, {}), ...repeat(20, { status: 404, path: '/old-page' })]);

    expect(codesOf(errors)).toContain('LOG_SERVER_ERRORS');
    expect(codesOf(errors)).not.toContain('LOG_NOT_FOUND');
    expect(codesOf(missing)).toContain('LOG_NOT_FOUND');
    expect(codesOf(missing)).not.toContain('LOG_SERVER_ERRORS');
  });

  it('names which bots were refused, and how often', () => {
    const id = makeAnalysis('forbidden', [
      ...repeat(50, {}),
      ...repeat(30, { botKey: 'gptbot', status: 403, verified: 'verified' }),
    ]);
    const finding = logFindings(id).findings.find(f => f.code === 'LOG_BOTS_FORBIDDEN');

    expect(finding.evidence.bots.find(bot => bot.tier === 'ai').blocked).toBe(30);
  });

  it('notices when no AI crawler appears at all', () => {
    const withAi = makeAnalysis('has-ai', [...repeat(50, {}), ...repeat(10, { botKey: 'claudebot' })]);
    const withoutAi = makeAnalysis('no-ai', repeat(50, {}));

    expect(codesOf(withAi)).not.toContain('LOG_NO_AI_CRAWLERS');
    expect(codesOf(withoutAi)).toContain('LOG_NO_AI_CRAWLERS');
  });

  it('flags a log with visits but no recognised bot', () => {
    const id = makeAnalysis('no-bots', repeat(30, { botKey: null, verified: 'n/a' }));
    const result = logFindings(id);

    // Far more often a wrong file than a dead site, and the copy says so.
    expect(result.findings.map(f => f.code)).toContain('LOG_NO_BOT_TRAFFIC');
    expect(result.findings.find(f => f.code === 'LOG_NO_BOT_TRAFFIC').cause).toMatch(/log|CDN/i);
  });

  it('returns null for an analysis with no hits at all', () => {
    const id = makeAnalysis('empty', []);
    expect(logFindings(id)).toBeNull();
  });

  it('orders findings worst first', () => {
    const id = makeAnalysis('mixed', [
      ...repeat(50, {}),
      ...repeat(20, { verified: 'spoofed', ip: '198.51.100.30' }),
      ...repeat(20, { status: 404, path: '/gone' }),
      ...repeat(10, { status: 429 }),
    ]);
    const order = { critical: 0, high: 1, medium: 2, low: 3 };
    const severities = logFindings(id).findings.map(f => order[f.severity]);

    expect(severities).toEqual([...severities].sort((a, b) => a - b));
  });
});

describe('the copy itself', () => {
  it('gives every finding plain words, a cause, steps and a line for the client', () => {
    const id = makeAnalysis('everything', [
      ...repeat(40, {}),
      ...repeat(20, { verified: 'spoofed', ip: '198.51.100.40' }),
      ...repeat(20, { status: 500, path: '/broken' }),
      ...repeat(20, { status: 404, path: '/gone' }),
      ...repeat(10, { status: 403, botKey: 'gptbot' }),
      ...repeat(10, { status: 429 }),
    ]);

    for (const finding of logFindings(id).findings) {
      expect(finding.title, finding.code).toBeTruthy();
      expect(finding.plain, finding.code).toBeTruthy();
      expect(finding.why, finding.code).toBeTruthy();
      expect(finding.cause, finding.code).toBeTruthy();
      expect(finding.how.length, finding.code).toBeGreaterThan(1);
      expect(finding.verify, finding.code).toBeTruthy();
      // The one line the user forwards to a client who has never seen a log.
      expect(finding.clientNote, finding.code).toBeTruthy();
    }
  });

  it('keeps the plain-language line free of jargon', () => {
    const id = makeAnalysis('jargon', [
      ...repeat(40, {}),
      ...repeat(20, { status: 404, path: '/gone' }),
      ...repeat(20, { verified: 'spoofed', ip: '198.51.100.50' }),
    ]);

    // "plain" is the sentence a non-technical reader sees first. Status codes
    // and header names belong further down, not there.
    for (const finding of logFindings(id).findings) {
      expect(finding.plain, finding.code).not.toMatch(/\b(4\d{2}|5\d{2}|user.agent|reverse.dns|rel=|http header)\b/i);
    }
  });
});

describe('the findings endpoint', () => {
  it('serves a score, a verdict and the findings', async () => {
    const id = makeAnalysis('api', [...repeat(50, {}), ...repeat(20, { status: 404, path: '/gone' })]);
    const response = await request(app).get(`/api/logs/${id}/findings`).expect(200);

    expect(response.body.score).toBeLessThan(100);
    expect(response.body.headline).toBeTruthy();
    expect(response.body.findings.length).toBeGreaterThan(0);
  });

  it('answers a log with nothing readable rather than failing', async () => {
    const id = makeAnalysis('nothing', []);
    const response = await request(app).get(`/api/logs/${id}/findings`).expect(200);

    expect(response.body.score).toBeNull();
    expect(response.body.grade).toBe('unknown');
    expect(response.body.headline).toBeTruthy();
  });

  it('404s an analysis that does not exist', async () => {
    await request(app).get('/api/logs/999999/findings').expect(404);
  });
});
