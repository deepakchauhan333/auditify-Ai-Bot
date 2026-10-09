import { describe, it, expect } from 'vitest';
import { assessProbe, FLAGS, OUTCOME_PRECEDENCE, rendersJs } from '../src/engine/botProbe.js';
import { getConfig } from '../src/config.js';

const config = getConfig();

const bot = (overrides = {}) => ({
  key: 'gptbot', tier: 'ai', probeMode: 'http', renderEngine: 'none',
  uaString: 'GPTBot/1.1', extraHeaders: {}, rendersJs: false, ...overrides,
});

const allowed = { verdict: 'allowed', rule: null };
const fetched = (overrides = {}) => ({
  status: 200, body: 'x'.repeat(120000), headers: {}, elapsedMs: 100, error: null, ...overrides,
});

const baselineFor = (overrides = {}) => ({
  httpStatus: 200, contentLength: 120000, bodyHash: 'a'.repeat(64), ...overrides,
});

describe('outcome precedence', () => {
  it('is error > blocked > divergent > blind > ok', () => {
    expect(OUTCOME_PRECEDENCE).toEqual(['error', 'blocked', 'divergent', 'blind', 'ok']);
  });
});

describe('rendersJs', () => {
  it('accepts either spelling, because the DB and the registry disagree', () => {
    expect(rendersJs({ rendersJs: false })).toBe(false);
    expect(rendersJs({ rendersJS: false })).toBe(false);
    expect(rendersJs({ rendersJs: true })).toBe(true);
    expect(rendersJs({})).toBeNull();
  });
});

describe('robots verdict', () => {
  it('blocks without making a request', () => {
    const result = assessProbe({
      bot: bot(), robotsResult: { verdict: 'disallowed', rule: { text: 'Disallow: /' } },
      fetchResult: null, baseline: baselineFor(), contentBlind: false, config,
    });
    expect(result.outcome).toBe('blocked');
    expect(result.httpStatus).toBeNull();
    expect(result.matchedRule).toBe('Disallow: /');
    expect(result.flags).toEqual([FLAGS.ROBOTS_DISALLOW]);
  });

  it('gives a robots-only profile ok without a request', () => {
    const result = assessProbe({
      bot: bot({ key: 'google-extended', probeMode: 'robots-only' }),
      robotsResult: allowed, fetchResult: null, baseline: baselineFor(), contentBlind: false, config,
    });
    expect(result.outcome).toBe('ok');
    expect(result.httpStatus).toBeNull();
    expect(result.flags).toEqual([FLAGS.ROBOTS_ONLY]);
  });
});

/**
 * Cloaking is a spam-policy accusation. It must only fire when both sides
 * actually returned a page — otherwise every WAF block reads as deliberate
 * deception, which is exactly the confident-and-wrong output this tool exists
 * to avoid.
 */
describe('cloaking detection', () => {
  it('fires when a bot gets a 200 with substantially different content', () => {
    const result = assessProbe({
      bot: bot(), robotsResult: allowed,
      fetchResult: fetched({ body: 'y'.repeat(200) }),
      baseline: baselineFor(), contentBlind: false, config,
    });
    expect(result.flags).toContain(FLAGS.CLOAKING_SUSPECT);
    expect(result.outcome).toBe('divergent');
    expect(result.matchesBaseline).toBe(false);
  });

  it('does not fire when the bot was refused with a 403', () => {
    const result = assessProbe({
      bot: bot(), robotsResult: allowed,
      fetchResult: fetched({ status: 403, body: 'Forbidden' }),
      baseline: baselineFor(), contentBlind: false, config,
    });
    expect(result.flags).toContain(FLAGS.WAF_BLOCK);
    expect(result.flags).toContain(FLAGS.STATUS_DIVERGENCE);
    expect(result.flags).not.toContain(FLAGS.CLOAKING_SUSPECT);
    expect(result.outcome).toBe('blocked');
  });

  for (const status of [401, 429, 404, 500, 503]) {
    it(`does not fire on a ${status}`, () => {
      const result = assessProbe({
        bot: bot(), robotsResult: allowed,
        fetchResult: fetched({ status, body: 'error' }),
        baseline: baselineFor(), contentBlind: false, config,
      });
      expect(result.flags).not.toContain(FLAGS.CLOAKING_SUSPECT);
    });
  }

  it('does not fire when the baseline itself failed', () => {
    const result = assessProbe({
      bot: bot(), robotsResult: allowed, fetchResult: fetched(),
      baseline: baselineFor({ httpStatus: 403, contentLength: 20 }),
      contentBlind: false, config,
    });
    expect(result.flags).not.toContain(FLAGS.CLOAKING_SUSPECT);
  });

  it('ignores a differing hash when the length matches — timestamps and tokens change every request', () => {
    const result = assessProbe({
      bot: bot(), robotsResult: allowed, fetchResult: fetched(),
      baseline: baselineFor({ bodyHash: 'different'.padEnd(64, '0') }),
      contentBlind: false, config,
    });
    expect(result.flags).not.toContain(FLAGS.CLOAKING_SUSPECT);
    expect(result.outcome).toBe('ok');
  });
});

describe('blindness is separate from blocking', () => {
  it('marks an allowed, 200, non-rendering bot blind on a csr-only page', () => {
    const result = assessProbe({
      bot: bot(), robotsResult: allowed, fetchResult: fetched(),
      baseline: baselineFor(), contentBlind: true, config,
    });
    expect(result.outcome).toBe('blind');
    expect(result.contentBlind).toBe(true);
    expect(result.robotsVerdict).toBe('allowed');
    expect(result.httpStatus).toBe(200);
  });

  it('reports blocked rather than blind when both apply', () => {
    const result = assessProbe({
      bot: bot(), robotsResult: allowed,
      fetchResult: fetched({ status: 403, body: 'no' }),
      baseline: baselineFor(), contentBlind: true, config,
    });
    expect(result.outcome).toBe('blocked');
    expect(result.contentBlind).toBe(true);
  });
});

describe('errors', () => {
  it('records a fetch failure as error, not blocked', () => {
    const result = assessProbe({
      bot: bot(), robotsResult: allowed,
      fetchResult: { error: { code: 'TIMEOUT' }, elapsedMs: 15000 },
      baseline: baselineFor(), contentBlind: false, config,
    });
    expect(result.outcome).toBe('error');
    expect(result.error).toBe('TIMEOUT');
    expect(result.flags).toEqual([FLAGS.FETCH_ERROR]);
  });

  it('records a 404 the real browser also got as error, not blocked', () => {
    const result = assessProbe({
      bot: bot(), robotsResult: allowed,
      fetchResult: fetched({ status: 404, body: 'Not found' }),
      baseline: { ...baselineFor(), httpStatus: 404 }, contentBlind: false, config,
    });
    expect(result.flags).toContain(FLAGS.HTTP_ERROR);
    expect(result.outcome).toBe('error');
  });

  it('still calls it blocked when only the bot gets the error', () => {
    const result = assessProbe({
      bot: bot(), robotsResult: allowed,
      fetchResult: fetched({ status: 404, body: 'Not found' }),
      baseline: baselineFor(), contentBlind: false, config,
    });
    expect(result.outcome).toBe('blocked');
  });

  it('flags a challenge page served with a 200', () => {
    const result = assessProbe({
      bot: bot(), robotsResult: allowed,
      fetchResult: fetched({ body: '<html><head><title>Just a moment...</title></head></html>' }),
      baseline: baselineFor(), contentBlind: false, config,
    });
    expect(result.flags).toContain(FLAGS.CHALLENGE_PAGE);
    expect(result.outcome).toBe('blocked');
  });
});
