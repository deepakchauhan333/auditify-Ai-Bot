import { getDb } from '../index.js';

const SORT_COLUMNS = {
  score: 'r.score',
  url: 'u.url',
  parity: 'r.parity_pct',
  ttfb: 'r.ttfb_ms',
  words: 'r.raw_word_count',
  inlinks: 'g.inlinks',
  depth: 'g.crawl_depth',
  linkscore: 'g.link_score',
};

/** The URL-explorer hot query. Every filter is optional and every branch is indexed. */
export function listUrlResults({
  scanId, limit = 50, offset = 0, sort = 'score', dir = 'asc',
  grade = null, code = null, botKey = null, outcome = null, search = null,
} = {}) {
  const column = SORT_COLUMNS[sort] ?? SORT_COLUMNS.score;
  const direction = String(dir).toLowerCase() === 'desc' ? 'DESC' : 'ASC';
  const params = { scanId, grade, code, botKey, outcome, search, limit, offset };

  const where = `
    WHERE u.scan_id = @scanId
      AND (@grade   IS NULL OR r.grade = @grade)
      AND (@search  IS NULL OR u.url LIKE '%' || @search || '%')
      AND (@code    IS NULL OR EXISTS (SELECT 1 FROM problems p WHERE p.url_id = u.id AND p.code = @code))
      AND (@botKey  IS NULL OR EXISTS (SELECT 1 FROM bot_results br WHERE br.url_id = u.id
                                        AND br.bot_key = @botKey
                                        AND (@outcome IS NULL OR br.outcome = @outcome)))
      AND (@botKey IS NOT NULL OR @outcome IS NULL OR EXISTS (
            SELECT 1 FROM bot_results br2 WHERE br2.url_id = u.id AND br2.outcome = @outcome))`;

  const items = getDb()
    .prepare(
      `SELECT u.id AS url_id, u.url, r.score, r.grade, r.blocked, r.http_status, r.ttfb_ms,
              r.parity_pct, r.parity_verdict, r.raw_word_count, r.rendered_word_count,
              r.css_blocked, r.js_blocked, r.error,
              g.inlinks, g.inlinks_raw, g.outlinks, g.crawl_depth, g.link_score, g.duplicate_of,
              (SELECT COUNT(*) FROM bot_results b WHERE b.url_id = u.id AND b.outcome = 'ok') AS bots_ok,
              (SELECT group_concat(p.code || ':' || p.severity)
                 FROM problems p WHERE p.url_id = u.id) AS problem_codes
       FROM urls u JOIN url_results r ON r.url_id = u.id
       LEFT JOIN url_graph g ON g.url_id = u.id
       ${where}
       ORDER BY ${column} ${direction}, u.id ASC
       LIMIT @limit OFFSET @offset`,
    )
    .all(params);

  const total = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM urls u JOIN url_results r ON r.url_id = u.id
       LEFT JOIN url_graph g ON g.url_id = u.id ${where}`,
    )
    .get(params).n;

  return { items: items.map(toExplorerRow), total };
}

function toExplorerRow(row) {
  const problems = (row.problem_codes ?? '')
    .split(',')
    .filter(Boolean)
    .map(entry => {
      const [code, severity] = entry.split(':');
      return { code, severity };
    });
  return {
    urlId: row.url_id,
    url: row.url,
    score: row.score,
    grade: row.grade,
    blocked: !!row.blocked,
    httpStatus: row.http_status,
    ttfbMs: row.ttfb_ms,
    parityPct: row.parity_pct,
    parityVerdict: row.parity_verdict,
    rawWords: row.raw_word_count,
    renderedWords: row.rendered_word_count,
    cssBlocked: row.css_blocked,
    jsBlocked: row.js_blocked,
    botsOk: row.bots_ok,
    error: row.error,
    inlinks: row.inlinks,
    inlinksRaw: row.inlinks_raw,
    outlinks: row.outlinks,
    crawlDepth: row.crawl_depth,
    linkScore: row.link_score,
    isDuplicate: row.duplicate_of !== null && row.duplicate_of !== undefined,
    problems,
  };
}

const EMPTY_BUCKETS = { ok: 0, blocked: 0, blind: 0, divergent: 0, error: 0, skipped: 0 };

/**
 * Bot × outcome grid. `probedCount` excludes `skipped` rows — those were never
 * probed, so counting them would overstate coverage and break the stacked bars.
 */
export function botMatrix(scanId) {
  const rows = getDb()
    .prepare('SELECT bot_key, outcome, COUNT(*) AS n FROM bot_results WHERE scan_id = ? GROUP BY bot_key, outcome')
    .all(scanId);

  const bots = getDb()
    .prepare('SELECT key, name, tier, render_engine, probe_mode, sort_order FROM bots ORDER BY sort_order')
    .all();

  const byKey = new Map();
  for (const row of rows) {
    if (!byKey.has(row.bot_key)) byKey.set(row.bot_key, { ...EMPTY_BUCKETS });
    byKey.get(row.bot_key)[row.outcome] = row.n;
  }

  return bots
    .filter(bot => byKey.has(bot.key))
    .map(bot => {
      const buckets = byKey.get(bot.key);
      const probedCount = buckets.ok + buckets.blocked + buckets.blind + buckets.divergent + buckets.error;
      return {
        botKey: bot.key,
        name: bot.name,
        tier: bot.tier,
        renderEngine: bot.render_engine,
        probeMode: bot.probe_mode,
        probedCount,
        skipped: buckets.skipped,
        ok: buckets.ok,
        blocked: buckets.blocked,
        blind: buckets.blind,
        divergent: buckets.divergent,
        error: buckets.error,
      };
    });
}

const SEVERITY_RANK = `CASE p.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`;

const ISSUE_SORT = {
  severity: SEVERITY_RANK,
  url: 'u.url',
  code: 'p.code',
  score: 'r.score',
};

const ISSUE_WHERE = `
  WHERE p.scan_id = @scanId
    AND (@severity IS NULL OR p.severity = @severity)
    AND (@code     IS NULL OR p.code = @code)
    AND (@category IS NULL OR p.category = @category)
    AND (@search   IS NULL OR u.url LIKE '%' || @search || '%')`;

/**
 * One row per finding rather than one row per problem code.
 *
 * The Problems screen aggregates — 40 cards with five sample URLs each — which
 * answers "what is wrong with this site" but not "give me the list to hand to a
 * developer". A 900-URL scan has thousands of findings and every one of them
 * needs its own line to be filtered, exported and ticked off.
 */
export function listIssues({
  scanId, limit = 500, offset = 0, sort = 'severity', dir = 'asc',
  severity = null, code = null, category = null, search = null,
} = {}) {
  const column = ISSUE_SORT[sort] ?? ISSUE_SORT.severity;
  const direction = String(dir).toLowerCase() === 'desc' ? 'DESC' : 'ASC';
  const params = { scanId, severity, code, category, search, limit, offset };

  const items = getDb()
    .prepare(
      `SELECT p.id, p.code, p.severity, p.category, p.points_lost, p.evidence_json,
              p.affected_bots_json, p.verify_verdict,
              u.id AS url_id, u.url, r.score, r.grade, r.blocked, r.http_status
       FROM problems p
       JOIN urls u ON u.id = p.url_id
       LEFT JOIN url_results r ON r.url_id = u.id
       ${ISSUE_WHERE}
       ORDER BY ${column} ${direction}, ${SEVERITY_RANK} ASC, u.url ASC, p.code ASC
       LIMIT @limit OFFSET @offset`,
    )
    .all(params);

  const total = getDb()
    .prepare(`SELECT COUNT(*) AS n FROM problems p JOIN urls u ON u.id = p.url_id ${ISSUE_WHERE}`)
    .get({ ...params, limit: 0, offset: 0 }).n;

  return { items, total };
}

/**
 * Streaming twin of `listIssues`, for exports that must not build the list in
 * memory. It takes the same filters: a download that ignores the filters on
 * screen hands over a different list from the one that was reviewed.
 */
export function iterateIssues(scanId, { severity = null, code = null, category = null, search = null } = {}) {
  return getDb()
    .prepare(
      `SELECT p.code, p.severity, p.category, p.points_lost, p.evidence_json, p.verify_verdict,
              u.url, r.score, r.grade, r.blocked, r.http_status
       FROM problems p
       JOIN urls u ON u.id = p.url_id
       LEFT JOIN url_results r ON r.url_id = u.id
       ${ISSUE_WHERE}
       ORDER BY ${SEVERITY_RANK} ASC, u.url ASC, p.code ASC`,
    )
    .iterate({ scanId, severity, code, category, search });
}

/** Counts per severity for the whole scan, so the header is not a page count. */
export function issueTotals(scanId) {
  const rows = getDb()
    .prepare('SELECT severity, COUNT(*) AS n FROM problems WHERE scan_id = ? GROUP BY severity')
    .all(scanId);
  const totals = { critical: 0, high: 0, medium: 0, low: 0, all: 0 };
  for (const row of rows) {
    totals[row.severity] = row.n;
    totals.all += row.n;
  }
  return totals;
}

export function topProblems(scanId) {
  return getDb()
    .prepare(
      `SELECT code, severity, COUNT(*) AS count, COUNT(DISTINCT url_id) AS urlCount
       FROM problems WHERE scan_id = ?
       GROUP BY code, severity
       ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
                count DESC, code ASC`,
    )
    .all(scanId);
}

/**
 * One row per problem code with everything the action plan needs: how many URLs
 * it hits, how many points it is costing across the scan, and one representative
 * evidence blob so the task can show what was actually observed.
 */
export function problemAggregate(scanId) {
  return getDb()
    .prepare(
      `SELECT p.code,
              p.severity,
              p.category,
              COUNT(*)                          AS occurrences,
              COUNT(DISTINCT p.url_id)          AS urlCount,
              ROUND(SUM(p.points_lost), 2)      AS pointsRecoverable,
              MAX(p.points_lost)                AS worstPointsLost,
              SUM(CASE WHEN p.verify_verdict = 'confirmed'      THEN 1 ELSE 0 END) AS confirmed,
              SUM(CASE WHEN p.verify_verdict = 'flaky'          THEN 1 ELSE 0 END) AS flaky,
              SUM(CASE WHEN p.verify_verdict = 'not-reproduced' THEN 1 ELSE 0 END) AS notReproduced,
              (SELECT p2.evidence_json FROM problems p2
                WHERE p2.scan_id = p.scan_id AND p2.code = p.code
                ORDER BY p2.points_lost DESC, p2.id LIMIT 1) AS evidenceJson
       FROM problems p
       WHERE p.scan_id = ?
       GROUP BY p.code, p.severity, p.category
       ORDER BY COUNT(DISTINCT p.url_id) DESC`,
    )
    .all(scanId);
}

export function problemSampleUrls(scanId, code, limit = 5) {
  return getDb()
    .prepare(
      `SELECT u.id AS urlId, u.url FROM problems p JOIN urls u ON u.id = p.url_id
       WHERE p.scan_id = ? AND p.code = ? ORDER BY u.id LIMIT ?`,
    )
    .all(scanId, code, limit);
}

export function scoreDistribution(scanId) {
  const rows = getDb()
    .prepare('SELECT grade, COUNT(*) AS n FROM url_results WHERE scan_id = ? GROUP BY grade')
    .all(scanId);
  const distribution = { excellent: 0, good: 0, needsWork: 0, poor: 0, critical: 0 };
  const keyOf = { excellent: 'excellent', good: 'good', 'needs-work': 'needsWork', poor: 'poor', critical: 'critical' };
  for (const row of rows) distribution[keyOf[row.grade]] = row.n;
  return distribution;
}

export function scanStats(scanId, config) {
  const db = getDb();
  const scores = db
    .prepare('SELECT score FROM url_results WHERE scan_id = ? ORDER BY score')
    .all(scanId)
    .map(r => r.score);

  const avgScore = scores.length ? Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2)) : null;
  const medianScore = scores.length
    ? scores.length % 2
      ? scores[(scores.length - 1) / 2]
      : Number(((scores[scores.length / 2 - 1] + scores[scores.length / 2]) / 2).toFixed(1))
    : null;

  const blockedCount = db.prepare('SELECT COUNT(*) AS n FROM url_results WHERE scan_id = ? AND blocked = 1').get(scanId).n;
  const aiBlindCount = db
    .prepare('SELECT COUNT(*) AS n FROM url_results WHERE scan_id = ? AND parity_verdict = ?')
    .get(scanId, 'csr-only').n;
  const cloakingCount = db
    .prepare("SELECT COUNT(DISTINCT url_id) AS n FROM problems WHERE scan_id = ? AND code = 'CLOAKING_SUSPECT'")
    .get(scanId).n;

  return { avgScore, medianScore, blockedCount, aiBlindCount, cloakingCount, scored: scores.length };
}

export function worstUrls(scanId, limit = 20) {
  return getDb()
    .prepare(
      `SELECT u.id AS urlId, u.url, r.score, r.blocked,
              (SELECT p.code FROM problems p WHERE p.url_id = u.id
                ORDER BY CASE p.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
                         p.points_lost DESC LIMIT 1) AS topProblem
       FROM urls u JOIN url_results r ON r.url_id = u.id
       WHERE u.scan_id = ?
       ORDER BY r.score ASC, u.id ASC LIMIT ?`,
    )
    .all(scanId, limit);
}

/** Cross-URL second pass, run after every URL finishes. */
export function duplicateTitles(scanId) {
  return getDb()
    .prepare(
      `SELECT title, COUNT(*) AS n, group_concat(url_id) AS ids
       FROM url_results WHERE scan_id = ? AND title IS NOT NULL AND title != ''
       GROUP BY title HAVING n > 1`,
    )
    .all(scanId);
}

export function duplicateMetaDescriptions(scanId) {
  return getDb()
    .prepare(
      `SELECT meta_description, COUNT(*) AS n, group_concat(url_id) AS ids
       FROM url_results WHERE scan_id = ? AND meta_description IS NOT NULL AND meta_description != ''
       GROUP BY meta_description HAVING n > 1`,
    )
    .all(scanId);
}

export function duplicateH1s(scanId) {
  return getDb()
    .prepare(
      `SELECT h1, COUNT(*) AS n, group_concat(url_id) AS ids
       FROM url_results WHERE scan_id = ? AND h1 IS NOT NULL AND h1 != ''
       GROUP BY h1 HAVING n > 1`,
    )
    .all(scanId);
}

export function blockedResources(scanId, limit = 200) {
  return getDb()
    .prepare('SELECT * FROM resources WHERE scan_id = ? AND blocked = 1 ORDER BY is_third_party, resource_type LIMIT ?')
    .all(scanId, limit);
}

export function matrixUrlsForBot(scanId, botKey, { outcome = null, limit = 500 } = {}) {
  return getDb()
    .prepare(
      `SELECT u.id AS urlId, u.url, br.outcome, br.http_status, br.robots_verdict, br.content_blind, br.flags_json
       FROM bot_results br JOIN urls u ON u.id = br.url_id
       WHERE br.scan_id = @scanId AND br.bot_key = @botKey
         AND (@outcome IS NULL OR br.outcome = @outcome)
       ORDER BY u.id LIMIT @limit`,
    )
    .all({ scanId, botKey, outcome, limit });
}
