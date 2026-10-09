import { rawFetch } from './rawFetch.js';
import { evaluateForBot } from './robots.js';
import { detectChallenge, classifyStatus } from './signatures.js';
import { bodyHash, lengthDeltaPct } from '../util/hash.js';
import { CONTROL_BOT_KEY } from '../bots/registry.js';
import { getConfig } from '../config.js';
import { logger } from '../util/logger.js';

/** Exactly one outcome per row; `error` outranks everything, `ok` is the fallthrough. */
export const OUTCOME_PRECEDENCE = ['error', 'blocked', 'divergent', 'blind', 'ok'];

export const FLAGS = Object.freeze({
  ROBOTS_DISALLOW: 'ROBOTS_DISALLOW',
  ROBOTS_ONLY: 'ROBOTS_ONLY',
  WAF_BLOCK: 'WAF_BLOCK',
  RATE_LIMITED: 'RATE_LIMITED',
  CHALLENGE_PAGE: 'CHALLENGE_PAGE',
  HTTP_ERROR: 'HTTP_ERROR',
  STATUS_DIVERGENCE: 'STATUS_DIVERGENCE',
  CLOAKING_SUSPECT: 'CLOAKING_SUSPECT',
  CONTENT_BLIND: 'CONTENT_BLIND',
  FETCH_ERROR: 'FETCH_ERROR',
});

/**
 * profiles.json spells the field `rendersJS` (BOTS.md §1) while the bots table
 * and the API spell it `rendersJs` (API.md §3). The engine is handed DB rows,
 * but registry profiles reach it in tests and the CLI, so both are accepted —
 * reading only one silently marks every AI bot as sighted.
 */
export function rendersJs(bot) {
  return bot.rendersJs ?? bot.rendersJS ?? null;
}

function pickOutcome(candidates) {
  for (const outcome of OUTCOME_PRECEDENCE) {
    if (candidates.has(outcome)) return outcome;
  }
  return 'ok';
}

async function fetchAsBot(url, bot, { limiter, signal, config }) {
  const startedAt = performance.now();
  const result = await rawFetch(url, {
    userAgent: bot.uaString,
    extraHeaders: bot.extraHeaders ?? {},
    timeoutMs: config.engine.fetchTimeoutMs,
    maxBodyBytes: config.engine.maxBodyBytes,
    limiter,
    signal,
  });
  return { ...result, elapsedMs: Math.round(performance.now() - startedAt) };
}

/**
 * One bot against one URL. `baseline` is the chrome-baseline probe; passing null
 * means this *is* the baseline, so divergence is not evaluated.
 */
export function assessProbe({ bot, robotsResult, fetchResult, baseline, contentBlind, config }) {
  const flags = [];
  const outcomes = new Set();

  if (robotsResult.verdict === 'disallowed') {
    return {
      botKey: bot.key,
      robotsVerdict: 'disallowed',
      matchedRule: robotsResult.rule ? robotsResult.rule.text : null,
      httpStatus: null,
      contentLength: null,
      bodyHash: null,
      elapsedMs: null,
      outcome: 'blocked',
      contentBlind: false,
      matchesBaseline: true,
      lengthDeltaPct: null,
      flags: [FLAGS.ROBOTS_DISALLOW],
      error: null,
    };
  }

  const base = {
    botKey: bot.key,
    robotsVerdict: robotsResult.verdict,
    matchedRule: robotsResult.rule ? robotsResult.rule.text : null,
  };

  if (bot.probeMode === 'robots-only') {
    return {
      ...base,
      httpStatus: null,
      contentLength: null,
      bodyHash: null,
      elapsedMs: null,
      outcome: 'ok',
      contentBlind: false,
      matchesBaseline: true,
      lengthDeltaPct: null,
      flags: [FLAGS.ROBOTS_ONLY],
      error: null,
    };
  }

  if (fetchResult.error) {
    return {
      ...base,
      httpStatus: null,
      contentLength: null,
      bodyHash: null,
      elapsedMs: fetchResult.elapsedMs ?? null,
      outcome: 'error',
      contentBlind: false,
      matchesBaseline: false,
      lengthDeltaPct: null,
      flags: [FLAGS.FETCH_ERROR],
      error: fetchResult.error.code,
    };
  }

  const status = fetchResult.status;
  const hash = bodyHash(fetchResult.body);
  const length = fetchResult.body.length;
  const challenge = detectChallenge(fetchResult);

  // A 404 or 500 that the real browser gets too is a broken page, not this bot
  // being turned away. Counting it as blocked put 36 bots in the "blocked"
  // column of every dead URL. `baseline === null` means this is the browser.
  const failsForEveryone = !baseline || baseline.httpStatus === status;
  switch (classifyStatus(status)) {
    case 'rate-limited':
      flags.push(FLAGS.RATE_LIMITED);
      outcomes.add(failsForEveryone ? 'error' : 'blocked');
      break;
    case 'waf-block':
      flags.push(FLAGS.WAF_BLOCK);
      outcomes.add('blocked');
      break;
    case 'http-error':
      flags.push(FLAGS.HTTP_ERROR);
      outcomes.add(failsForEveryone ? 'error' : 'blocked');
      break;
    default:
      break;
  }

  if (challenge.isChallenge) {
    flags.push(FLAGS.CHALLENGE_PAGE);
    outcomes.add('blocked');
  }

  let delta = null;
  let matchesBaseline = true;
  if (baseline) {
    delta = lengthDeltaPct(length, baseline.contentLength ?? 0);
    if (baseline.httpStatus !== null && status !== baseline.httpStatus) {
      flags.push(FLAGS.STATUS_DIVERGENCE);
      matchesBaseline = false;
      outcomes.add('divergent');
    }

    /**
     * Cloaking means "served different *content* under the same conditions". It
     * can only be judged when both sides actually returned a page: a bot that
     * got a 403 receives a short error page, which is ~100% shorter than the
     * baseline and would otherwise be reported as a spam-policy violation. That
     * failure is already described precisely by WAF_BLOCK and STATUS_DIVERGENCE
     * — adding a cloaking accusation on top is simply wrong.
     */
    const succeeded = value => value !== null && value >= 200 && value < 300;
    const comparable = succeeded(status) && succeeded(baseline.httpStatus);

    // A differing hash alone is noise — timestamps and CSRF tokens change every
    // request. Divergence only counts when the *volume* of content differs too.
    if (comparable && hash !== baseline.bodyHash && delta > config.scoring.cloakingLengthDeltaPct) {
      flags.push(FLAGS.CLOAKING_SUSPECT);
      matchesBaseline = false;
      outcomes.add('divergent');
    }
  }

  if (contentBlind) {
    flags.push(FLAGS.CONTENT_BLIND);
    outcomes.add('blind');
  }

  return {
    ...base,
    httpStatus: status,
    contentLength: length,
    bodyHash: hash,
    elapsedMs: fetchResult.elapsedMs ?? null,
    outcome: pickOutcome(outcomes),
    contentBlind: !!contentBlind,
    matchesBaseline,
    lengthDeltaPct: delta === null ? null : Number(delta.toFixed(2)),
    flags,
    error: null,
  };
}

/**
 * Sweeps every enabled bot over one URL. chrome-baseline goes first and cannot
 * be skipped — without a real-browser control there is nothing to diff against.
 */
export async function probeBots({
  url,
  bots,
  robots,
  parityVerdict = null,
  limiter = null,
  signal = null,
  config = getConfig(),
}) {
  const csrOnly = parityVerdict === 'csr-only';
  const control = bots.find(b => b.key === CONTROL_BOT_KEY);
  const others = bots.filter(b => b.key !== CONTROL_BOT_KEY);
  const results = [];

  const runOne = async (bot, baseline) => {
    const robotsResult = evaluateForBot(robots, url, bot);
    if (robotsResult.verdict === 'disallowed' || bot.probeMode === 'robots-only') {
      return assessProbe({ bot, robotsResult, fetchResult: null, baseline, contentBlind: false, config });
    }
    const fetchResult = await fetchAsBot(url, bot, { limiter, signal, config });
    // A bot can be allowed and still be blind. Those are different failures with
    // different fixes and must never be collapsed into one status.
    const contentBlind = csrOnly && rendersJs(bot) === false;
    return assessProbe({ bot, robotsResult, fetchResult, baseline, contentBlind, config });
  };

  let baseline = null;
  if (control) {
    baseline = await runOne(control, null);
    results.push(baseline);
  } else {
    logger.warn({ url }, 'chrome-baseline missing from bot set — divergence cannot be evaluated');
  }

  const concurrency = Math.max(1, config.engine.botProbeConcurrency);
  const queue = [...others];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length) {
      const bot = queue.shift();
      try {
        results.push(await runOne(bot, baseline));
      } catch (err) {
        logger.warn({ url, bot: bot.key, err: err.message }, 'bot probe failed');
        results.push({
          botKey: bot.key,
          robotsVerdict: 'no-robots',
          matchedRule: null,
          httpStatus: null,
          contentLength: null,
          bodyHash: null,
          elapsedMs: null,
          outcome: 'error',
          contentBlind: false,
          matchesBaseline: false,
          lengthDeltaPct: null,
          flags: [FLAGS.FETCH_ERROR],
          error: 'PROBE_FAILED',
        });
      }
    }
  });
  await Promise.all(workers);

  const order = new Map(bots.map((bot, index) => [bot.key, index]));
  results.sort((a, b) => (order.get(a.botKey) ?? 0) - (order.get(b.botKey) ?? 0));
  return results;
}
