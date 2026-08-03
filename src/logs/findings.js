import { readFileSync } from 'node:fs';
import { getDb } from '../db/index.js';
import { getConfig, resolvePath } from '../config.js';

/**
 * Turns an access log into findings a person can act on.
 *
 * The raw analysis answers "how many hits did Googlebot make". Nobody outside
 * this field can do anything with that. These checks answer the questions the
 * numbers are standing in for: is anything broken, is anyone pretending to be
 * Google, are AI crawlers getting in, and is the crawl budget being spent on
 * pages that matter.
 *
 * Same shape as the crawl-side problem catalogue — severity, why, cause,
 * numbered fix steps — so the UI renders both the same way and a reader does not
 * have to learn two formats.
 */

const DEFS = Object.freeze(JSON.parse(readFileSync(resolvePath('src/logs/findings.json'), 'utf8')));

const share = (part, whole) => (whole > 0 ? Number(((part / whole) * 100).toFixed(1)) : 0);

/**
 * Everything the checks need, in one pass over the hits table rather than one
 * query per check.
 */
function gather(analysisId) {
  const db = getDb();

  const totals = db
    .prepare(
      `SELECT COUNT(*) AS hits,
              COUNT(DISTINCT ip)   AS ips,
              COUNT(DISTINCT path) AS paths,
              MIN(ts) AS firstSeen,
              MAX(ts) AS lastSeen,
              SUM(CASE WHEN verified = 'spoofed' THEN 1 ELSE 0 END) AS spoofed,
              SUM(CASE WHEN status >= 500 THEN 1 ELSE 0 END) AS serverErrors,
              SUM(CASE WHEN status = 404 THEN 1 ELSE 0 END) AS notFound,
              SUM(CASE WHEN status = 403 THEN 1 ELSE 0 END) AS forbidden,
              SUM(CASE WHEN status = 429 THEN 1 ELSE 0 END) AS rateLimited,
              SUM(CASE WHEN status BETWEEN 300 AND 399 THEN 1 ELSE 0 END) AS redirects
       FROM log_hits WHERE analysis_id = ?`,
    )
    .get(analysisId) ?? {};

  const perBot = db
    .prepare(
      `SELECT h.bot_key AS botKey, b.name, b.tier,
              COUNT(*) AS hits,
              SUM(CASE WHEN h.verified = 'spoofed' THEN 1 ELSE 0 END) AS spoofed,
              SUM(CASE WHEN h.status >= 500 THEN 1 ELSE 0 END) AS serverErrors,
              SUM(CASE WHEN h.status = 404 THEN 1 ELSE 0 END) AS notFound,
              SUM(CASE WHEN h.status = 403 THEN 1 ELSE 0 END) AS forbidden,
              SUM(CASE WHEN h.status = 429 THEN 1 ELSE 0 END) AS rateLimited,
              MAX(h.ts) AS lastSeen
       FROM log_hits h LEFT JOIN bots b ON b.key = h.bot_key
       WHERE h.analysis_id = ? AND h.bot_key IS NOT NULL
       GROUP BY h.bot_key ORDER BY hits DESC`,
    )
    .all(analysisId);

  const errorPaths = db
    .prepare(
      `SELECT path, status, COUNT(*) AS hits, COUNT(DISTINCT bot_key) AS bots
       FROM log_hits
       WHERE analysis_id = ? AND status >= 400
       GROUP BY path, status ORDER BY hits DESC LIMIT 20`,
    )
    .all(analysisId);

  const busiestPaths = db
    .prepare(
      `SELECT path, COUNT(*) AS hits FROM log_hits
       WHERE analysis_id = ? GROUP BY path ORDER BY hits DESC LIMIT 20`,
    )
    .all(analysisId);

  const spoofedIps = db
    .prepare(
      `SELECT ip, bot_key AS botKey, COUNT(*) AS hits FROM log_hits
       WHERE analysis_id = ? AND verified = 'spoofed'
       GROUP BY ip, bot_key ORDER BY hits DESC LIMIT 10`,
    )
    .all(analysisId);

  const assetHits = db
    .prepare(
      `SELECT COUNT(*) AS n FROM log_hits
       WHERE analysis_id = ? AND bot_key IS NOT NULL AND (
         path LIKE '%.css%' OR path LIKE '%.js%' OR path LIKE '%.png%' OR path LIKE '%.jpg%'
         OR path LIKE '%.jpeg%' OR path LIKE '%.gif%' OR path LIKE '%.svg%' OR path LIKE '%.webp%'
         OR path LIKE '%.woff%' OR path LIKE '%.ico%')`,
    )
    .get(analysisId).n;

  const botHits = perBot.reduce((sum, bot) => sum + bot.hits, 0);
  return { totals, perBot, errorPaths, busiestPaths, spoofedIps, assetHits, botHits };
}

/**
 * Each check reads the gathered data and returns evidence, or null.
 *
 * Thresholds live in config, so "what counts as too many errors" is a setting
 * rather than a number buried in a condition.
 */
const CHECKS = [
  {
    code: 'LOG_SPOOFED_BOTS',
    detect: ({ totals, spoofedIps }, config) => {
      if (!totals.spoofed) return null;
      const pct = share(totals.spoofed, totals.hits);
      if (pct < config.logs.spoofedWarnPct) return null;
      return {
        spoofedHits: totals.spoofed,
        sharePct: pct,
        topSources: spoofedIps.slice(0, 5).map(row => ({ ip: row.ip, claimedToBe: row.botKey, hits: row.hits })),
      };
    },
  },
  {
    code: 'LOG_SERVER_ERRORS',
    detect: ({ totals, errorPaths }, config) => {
      if (!totals.serverErrors) return null;
      const pct = share(totals.serverErrors, totals.hits);
      if (pct < config.logs.errorWarnPct) return null;
      return {
        errors: totals.serverErrors,
        sharePct: pct,
        worstPaths: errorPaths.filter(row => row.status >= 500).slice(0, 5),
      };
    },
  },
  {
    code: 'LOG_NOT_FOUND',
    detect: ({ totals, errorPaths }, config) => {
      if (!totals.notFound) return null;
      const pct = share(totals.notFound, totals.hits);
      if (pct < config.logs.errorWarnPct) return null;
      return {
        notFound: totals.notFound,
        sharePct: pct,
        worstPaths: errorPaths.filter(row => row.status === 404).slice(0, 5),
      };
    },
  },
  {
    code: 'LOG_BOTS_FORBIDDEN',
    detect: ({ totals, perBot }) => {
      const blocked = perBot.filter(bot => bot.forbidden > 0);
      if (!blocked.length) return null;
      return {
        forbidden: totals.forbidden,
        bots: blocked.slice(0, 8).map(bot => ({ bot: bot.name ?? bot.botKey, tier: bot.tier, blocked: bot.forbidden, total: bot.hits })),
      };
    },
  },
  {
    code: 'LOG_RATE_LIMITED',
    detect: ({ totals, perBot }) => {
      if (!totals.rateLimited) return null;
      return {
        rateLimited: totals.rateLimited,
        bots: perBot.filter(bot => bot.rateLimited > 0).slice(0, 8)
          .map(bot => ({ bot: bot.name ?? bot.botKey, hits: bot.rateLimited })),
      };
    },
  },
  {
    code: 'LOG_NO_AI_CRAWLERS',
    detect: ({ perBot, botHits }) => {
      if (!botHits) return null;
      const ai = perBot.filter(bot => bot.tier === 'ai');
      return ai.length ? null : { searchBotsSeen: perBot.filter(bot => bot.tier === 'search').length };
    },
  },
  {
    code: 'LOG_CRAWL_BUDGET_ON_ASSETS',
    detect: ({ assetHits, botHits }, config) => {
      if (!botHits) return null;
      const pct = share(assetHits, botHits);
      return pct > config.logs.assetShareWarnPct ? { assetHits, botHits, sharePct: pct } : null;
    },
  },
  {
    code: 'LOG_ONE_BOT_DOMINATES',
    detect: ({ perBot, botHits }, config) => {
      if (perBot.length < 2 || !botHits) return null;
      const top = perBot[0];
      const pct = share(top.hits, botHits);
      return pct > config.logs.dominanceWarnPct
        ? { bot: top.name ?? top.botKey, hits: top.hits, sharePct: pct, otherBots: perBot.length - 1 }
        : null;
    },
  },
  {
    code: 'LOG_HEAVY_REDIRECTS',
    detect: ({ totals }, config) => {
      if (!totals.redirects) return null;
      const pct = share(totals.redirects, totals.hits);
      return pct > config.logs.redirectWarnPct ? { redirects: totals.redirects, sharePct: pct } : null;
    },
  },
  {
    code: 'LOG_NO_BOT_TRAFFIC',
    detect: ({ botHits, totals }) => (botHits === 0 && totals.hits > 0 ? { hits: totals.hits } : null),
  },
];

/**
 * A 0–100 score, deliberately built the same way as the crawl score: start at
 * 100 and subtract for what is wrong, so the number means "how healthy is this"
 * rather than being an average of unrelated things.
 */
function scoreFor(findings) {
  const WEIGHT = { critical: 30, high: 18, medium: 8, low: 3 };
  const lost = findings.reduce((sum, finding) => sum + (WEIGHT[finding.severity] ?? 0), 0);
  return Math.max(0, 100 - lost);
}

function verdictFor(score) {
  if (score >= 90) return { grade: 'good', headline: 'Bots are getting through cleanly.' };
  if (score >= 70) return { grade: 'needs-work', headline: 'Mostly fine, with some waste worth fixing.' };
  if (score >= 40) return { grade: 'poor', headline: 'Bots are hitting real problems on this site.' };
  return { grade: 'critical', headline: 'Something is badly wrong with how bots are being served.' };
}

/**
 * The plain-language layer over one analysis: a score, a one-line verdict, and
 * every finding with what it means and what to do.
 */
export function logFindings(analysisId, { config = getConfig() } = {}) {
  const data = gather(analysisId);
  if (!data.totals.hits) return null;

  const findings = [];
  for (const check of CHECKS) {
    const evidence = check.detect(data, config);
    if (!evidence) continue;
    const definition = DEFS[check.code];
    if (!definition) continue;
    findings.push({ code: check.code, ...definition, evidence });
  }

  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);

  const score = scoreFor(findings);
  return {
    analysisId,
    score,
    ...verdictFor(score),
    findings,
    counts: {
      critical: findings.filter(f => f.severity === 'critical').length,
      high: findings.filter(f => f.severity === 'high').length,
      medium: findings.filter(f => f.severity === 'medium').length,
      low: findings.filter(f => f.severity === 'low').length,
    },
    stats: {
      hits: data.totals.hits,
      botHits: data.botHits,
      bots: data.perBot.length,
      spoofed: data.totals.spoofed,
      errors: data.totals.serverErrors + data.totals.notFound,
      firstSeen: data.totals.firstSeen,
      lastSeen: data.totals.lastSeen,
      busiestPaths: data.busiestPaths.slice(0, 10),
    },
  };
}

export { CHECKS, scoreFor, verdictFor };
