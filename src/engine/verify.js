import { getDb } from '../db/index.js';
import { rawFetch } from './rawFetch.js';
import { extractFacts, hasNoindex } from './extract.js';
import { evaluateForBot } from './robots.js';
import { detectChallenge, classifyStatus } from './signatures.js';
import { botsByKeys } from '../db/queries/bots.js';
import { getConfig } from '../config.js';
import { logger } from '../util/logger.js';

/**
 * Independent re-verification of the findings that matter most.
 *
 * A single observation can be wrong: a WAF that rate-limits intermittently, a
 * deploy mid-scan, a transient 5xx. Reporting "your page is blocked" from one
 * unlucky request is the failure mode this project cares about most, so the
 * critical and high findings are re-checked with fresh requests and only
 * reported as confirmed when the observations agree.
 *
 * Each pass is a genuinely new request — no caching, no reuse of the crawl's
 * result — otherwise it would only be re-reading the same answer.
 */
export const VERDICT = Object.freeze({
  CONFIRMED: 'confirmed',
  FLAKY: 'flaky',
  NOT_REPRODUCED: 'not-reproduced',
  UNCHECKED: 'unchecked',
});

/** Codes this can independently re-test with a plain HTTP request. */
const REVERIFIABLE = new Set([
  'ROBOTS_DISALLOW',
  'NOINDEX',
  'HTTP_ERROR',
  'FETCH_FAILED',
  'DNS_FAIL',
  'WAF_BLOCK_AI',
  'WAF_BLOCK_SEARCH',
  'CHALLENGE_PAGE',
  'RATE_LIMITED',
  'REDIRECT_LOOP',
]);

/** One observation: does this finding still hold right now? */
async function observe(code, { url, robots, bots, config, signal }) {
  switch (code) {
    case 'ROBOTS_DISALLOW': {
      const blocked = bots.filter(bot => evaluateForBot(robots, url, bot).verdict === 'disallowed');
      return { holds: blocked.length > 0, detail: { blockedBots: blocked.map(b => b.key) } };
    }

    case 'NOINDEX': {
      const result = await rawFetch(url, { userAgent: uaOf(bots), signal, timeoutMs: config.engine.fetchTimeoutMs });
      if (result.error) return { holds: null, detail: { error: result.error.code } };
      const facts = extractFacts(result.body, { baseUrl: result.finalUrl ?? url });
      const noindex = hasNoindex(facts.metaRobots, result.headers['x-robots-tag']);
      return { holds: noindex, detail: { metaRobots: facts.metaRobots, xRobotsTag: result.headers['x-robots-tag'] ?? null } };
    }

    case 'HTTP_ERROR': {
      const result = await rawFetch(url, { userAgent: uaOf(bots), signal, timeoutMs: config.engine.fetchTimeoutMs });
      return { holds: result.status !== null && result.status >= 400, detail: { status: result.status } };
    }

    case 'DNS_FAIL':
    case 'FETCH_FAILED':
    case 'REDIRECT_LOOP': {
      const result = await rawFetch(url, { userAgent: uaOf(bots), signal, timeoutMs: config.engine.fetchTimeoutMs });
      const expected = { DNS_FAIL: 'DNS_FAIL', REDIRECT_LOOP: 'REDIRECT_LOOP' }[code];
      const holds = expected ? result.error?.code === expected : (result.error !== null && result.status === null);
      return { holds, detail: { status: result.status, error: result.error?.code ?? null } };
    }

    case 'WAF_BLOCK_AI':
    case 'WAF_BLOCK_SEARCH': {
      const tier = code === 'WAF_BLOCK_AI' ? 'ai' : 'search';
      const candidates = bots.filter(bot => bot.tier === tier && bot.probeMode === 'http').slice(0, 3);
      const statuses = [];
      for (const bot of candidates) {
        const result = await rawFetch(url, {
          userAgent: bot.uaString, extraHeaders: bot.extraHeaders ?? {},
          signal, timeoutMs: config.engine.fetchTimeoutMs,
        });
        statuses.push({ bot: bot.key, status: result.status });
      }
      const blocked = statuses.filter(entry => classifyStatus(entry.status) === 'waf-block');
      return { holds: blocked.length > 0, detail: { statuses } };
    }

    case 'RATE_LIMITED': {
      const result = await rawFetch(url, { userAgent: uaOf(bots), signal, timeoutMs: config.engine.fetchTimeoutMs });
      return { holds: result.status === 429, detail: { status: result.status } };
    }

    case 'CHALLENGE_PAGE': {
      const result = await rawFetch(url, { userAgent: uaOf(bots), signal, timeoutMs: config.engine.fetchTimeoutMs });
      if (result.error) return { holds: null, detail: { error: result.error.code } };
      const challenge = detectChallenge(result);
      return { holds: challenge.isChallenge, detail: { vendor: challenge.vendor } };
    }

    default:
      return { holds: null, detail: {} };
  }
}

function uaOf(bots) {
  return bots.find(bot => bot.key === 'googlebot-smartphone')?.uaString ?? bots[0]?.uaString;
}

/**
 * Runs `passes` independent observations of one finding and decides a verdict.
 * `holds: null` means the observation was inconclusive and does not count as
 * either agreement or disagreement — an unreachable server proves nothing.
 */
export async function verifyFinding(code, context, { passes, threshold }) {
  const observations = [];
  for (let pass = 0; pass < passes; pass++) {
    try {
      observations.push(await observe(code, context));
    } catch (err) {
      observations.push({ holds: null, detail: { error: err.message } });
    }
  }

  const conclusive = observations.filter(entry => entry.holds !== null);
  const agreeing = conclusive.filter(entry => entry.holds === true).length;

  let verdict;
  if (!conclusive.length) verdict = VERDICT.UNCHECKED;
  else if (agreeing >= threshold) verdict = VERDICT.CONFIRMED;
  else if (agreeing === 0) verdict = VERDICT.NOT_REPRODUCED;
  else verdict = VERDICT.FLAKY;

  return {
    verdict,
    passes: observations.length,
    conclusive: conclusive.length,
    agreeing,
    observations: observations.map(entry => entry.detail),
  };
}

/**
 * Re-verifies the highest-severity findings of a completed scan and records the
 * verdict on each problem row. Findings that do not reproduce are kept and
 * labelled rather than deleted — "we saw this once and cannot reproduce it" is
 * useful information, and silently dropping it would hide a real intermittent
 * fault.
 */
export async function verifyScan(scanId, { config = getConfig(), robotsCache, signal = null, onProgress } = {}) {
  const settings = config.verify;
  if (!settings?.enabled) return { checked: 0, skipped: 'disabled' };

  const db = getDb();
  const scanBots = JSON.parse(db.prepare('SELECT bot_keys FROM scans WHERE id = ?').get(scanId)?.bot_keys ?? '[]');
  const bots = botsByKeys(scanBots);

  const candidates = db
    .prepare(
      `SELECT p.id, p.code, p.url_id, u.normalized_url AS url
       FROM problems p JOIN urls u ON u.id = p.url_id
       WHERE p.scan_id = ?
         AND p.severity IN (${settings.severities.map(() => '?').join(',')})
       ORDER BY CASE p.severity WHEN 'critical' THEN 0 ELSE 1 END, p.id
       LIMIT ?`,
    )
    .all(scanId, ...settings.severities, settings.maxUrls)
    .filter(row => REVERIFIABLE.has(row.code));

  if (!candidates.length) return { checked: 0, confirmed: 0, flaky: 0, notReproduced: 0, unchecked: 0 };

  const update = db.prepare('UPDATE problems SET verify_verdict = @verdict, verify_json = @detail WHERE id = @id');
  const totals = { checked: 0, confirmed: 0, flaky: 0, notReproduced: 0, unchecked: 0 };

  for (const [index, row] of candidates.entries()) {
    const robots = robotsCache ? await robotsCache.get(row.url) : null;
    const result = await verifyFinding(row.code, { url: row.url, robots, bots, config, signal }, {
      passes: settings.passes,
      threshold: settings.agreementThreshold,
    });

    update.run({ id: row.id, verdict: result.verdict, detail: JSON.stringify(result) });
    totals.checked++;
    if (result.verdict === VERDICT.CONFIRMED) totals.confirmed++;
    else if (result.verdict === VERDICT.FLAKY) totals.flaky++;
    else if (result.verdict === VERDICT.NOT_REPRODUCED) totals.notReproduced++;
    else totals.unchecked++;

    onProgress?.({ done: index + 1, total: candidates.length, code: row.code, verdict: result.verdict });
  }

  logger.info({ scanId, ...totals, passes: settings.passes }, 'finding verification complete');
  return totals;
}

export { REVERIFIABLE };
