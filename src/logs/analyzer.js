import { basename } from 'node:path';
import { getDb } from '../db/index.js';
import { listBots } from '../db/queries/bots.js';
import { parseLogFile } from './parser.js';
import { createVerifier, VERDICTS } from './verify.js';
import { getConfig } from '../config.js';
import { logger } from '../util/logger.js';

/**
 * Bots are identified by case-insensitive substring match on their robots token,
 * never exact equality — UA strings carry version numbers that change. The
 * control profile is excluded because its token is `*`, and robots-only
 * profiles never make requests, so they cannot appear in a log.
 */
function matchableBots() {
  return listBots()
    .filter(bot => bot.tier !== 'control' && bot.probeMode !== 'robots-only')
    .map(bot => ({ ...bot, needle: bot.robotsToken.toLowerCase() }))
    // Longest token first so `Googlebot-Image` wins over `Googlebot`.
    .sort((a, b) => b.needle.length - a.needle.length);
}

export function identifyBot(userAgent, bots) {
  const ua = String(userAgent ?? '').toLowerCase();
  if (!ua) return null;
  return bots.find(bot => ua.includes(bot.needle)) ?? null;
}

const HIT_COLUMNS = ['analysis_id', 'ts', 'ip', 'method', 'path', 'status', 'bytes', 'bot_key', 'verified', 'rdns'];

export async function analyzeLogFile(file, { name = null, config = getConfig() } = {}) {
  const db = getDb();
  const bots = matchableBots();
  const verify = createVerifier();

  const analysisId = db
    .prepare('INSERT INTO log_analysis (name, source_file) VALUES (?, ?)')
    .run(name ?? basename(file), file).lastInsertRowid;

  const insertHit = db.prepare(
    `INSERT INTO log_hits (${HIT_COLUMNS.join(', ')}) VALUES (${HIT_COLUMNS.map(c => '@' + c).join(', ')})`,
  );
  const insertMany = db.transaction(rows => {
    for (const row of rows) insertHit.run(row);
  });

  let pending = [];
  let botHits = 0;
  let dateFrom = null;
  let dateTo = null;

  const flush = () => {
    if (!pending.length) return;
    insertMany(pending);
    pending = [];
  };

  const { parsed, skipped } = await parseLogFile(file, {
    maxLines: config.logs.maxLines,
    async onEntry(entry) {
      if (!dateFrom || entry.ts < dateFrom) dateFrom = entry.ts;
      if (!dateTo || entry.ts > dateTo) dateTo = entry.ts;

      const bot = identifyBot(entry.userAgent, bots);
      if (!bot) return;
      botHits++;

      const verification = await verify(entry.ip, bot);
      pending.push({
        analysis_id: analysisId,
        ts: entry.ts,
        ip: entry.ip,
        method: entry.method,
        path: entry.path,
        status: entry.status,
        bytes: entry.bytes,
        bot_key: bot.key,
        verified: verification.verdict,
        rdns: verification.rdns,
      });
      // Batched: row-at-a-time inserts make a large log file unusable.
      if (pending.length >= 500) flush();
    },
  });
  flush();

  const summary = buildLogSummary(analysisId);
  db.prepare('UPDATE log_analysis SET line_count = ?, date_from = ?, date_to = ?, summary_json = ? WHERE id = ?')
    .run(parsed, dateFrom, dateTo, JSON.stringify(summary), analysisId);

  logger.info({ analysisId, parsed, skipped, botHits }, 'log analysis complete');
  return { analysisId, parsed, skipped, botHits, summary };
}

export function buildLogSummary(analysisId) {
  const db = getDb();

  const perBot = db
    .prepare(
      `SELECT h.bot_key AS botKey, b.name, b.tier, COUNT(*) AS hits,
              SUM(CASE WHEN h.verified = 'verified'   THEN 1 ELSE 0 END) AS verified,
              SUM(CASE WHEN h.verified = 'spoofed'    THEN 1 ELSE 0 END) AS spoofed,
              SUM(CASE WHEN h.verified = 'unverified' THEN 1 ELSE 0 END) AS unverified,
              COUNT(DISTINCT h.path) AS distinctPaths,
              SUM(h.bytes) AS bytes
       FROM log_hits h LEFT JOIN bots b ON b.key = h.bot_key
       WHERE h.analysis_id = ? GROUP BY h.bot_key ORDER BY hits DESC`,
    )
    .all(analysisId);

  const statusMix = db
    .prepare(
      `SELECT bot_key AS botKey, status, COUNT(*) AS n FROM log_hits
       WHERE analysis_id = ? GROUP BY bot_key, status ORDER BY bot_key, status`,
    )
    .all(analysisId);

  const timeline = db
    .prepare(
      `SELECT substr(ts, 1, 10) AS day, bot_key AS botKey, COUNT(*) AS hits
       FROM log_hits WHERE analysis_id = ? GROUP BY day, bot_key ORDER BY day`,
    )
    .all(analysisId);

  const topPaths = db
    .prepare(
      `SELECT path, COUNT(*) AS hits, COUNT(DISTINCT bot_key) AS bots
       FROM log_hits WHERE analysis_id = ? GROUP BY path ORDER BY hits DESC LIMIT 50`,
    )
    .all(analysisId);

  const totals = db
    .prepare(
      `SELECT COUNT(*) AS hits,
              SUM(CASE WHEN verified = 'spoofed' THEN 1 ELSE 0 END) AS spoofed,
              COUNT(DISTINCT ip) AS distinctIps
       FROM log_hits WHERE analysis_id = ?`,
    )
    .get(analysisId);

  return { totals, perBot, statusMix, timeline, topPaths };
}

/**
 * The join between what the simulator says a bot *would* get and what bots
 * *actually took*. URLs in a scan that never appear in the log are the single
 * most actionable output in the system.
 */
export function neverCrawled(analysisId, scanId, { limit = 500 } = {}) {
  const db = getDb();
  // A scraper wearing Googlebot's user agent is not Googlebot visiting the page.
  // Counting spoofed hits made pages look crawled that no real bot had touched.
  const hitPaths = new Set(
    db
      .prepare("SELECT DISTINCT path FROM log_hits WHERE analysis_id = ? AND verified != 'spoofed'")
      .all(analysisId)
      .map(row => row.path),
  );

  const rows = db
    .prepare(
      `SELECT u.id AS urlId, u.normalized_url AS url, r.score, r.grade, r.parity_verdict AS parityVerdict
       FROM urls u LEFT JOIN url_results r ON r.url_id = u.id
       WHERE u.scan_id = ? ORDER BY r.score ASC`,
    )
    .all(scanId);

  const missing = [];
  for (const row of rows) {
    let pathname;
    try {
      pathname = new URL(row.url).pathname;
    } catch {
      continue;
    }
    if (hitPaths.has(pathname)) continue;
    missing.push({ ...row, path: pathname });
    if (missing.length >= limit) break;
  }

  return { scanId, analysisId, totalUrls: rows.length, neverCrawled: missing.length, items: missing };
}

export function listAnalyses() {
  return getDb()
    .prepare('SELECT id, name, source_file, line_count, date_from, date_to, created_at FROM log_analysis ORDER BY id DESC')
    .all();
}

export function getAnalysis(id) {
  const row = getDb().prepare('SELECT * FROM log_analysis WHERE id = ?').get(id);
  if (!row) return null;
  return { ...row, summary: row.summary_json ? JSON.parse(row.summary_json) : buildLogSummary(id) };
}

export function listHits(analysisId, { botKey = null, verified = null, status = null, path = null, limit = 100, offset = 0 } = {}) {
  const db = getDb();
  const where = `WHERE analysis_id = @analysisId
    AND (@botKey   IS NULL OR bot_key = @botKey)
    AND (@verified IS NULL OR verified = @verified)
    AND (@status   IS NULL OR status = @status)
    AND (@path     IS NULL OR path LIKE '%' || @path || '%')`;
  const params = { analysisId, botKey, verified, status, path, limit, offset };
  return {
    items: db.prepare(`SELECT * FROM log_hits ${where} ORDER BY id LIMIT @limit OFFSET @offset`).all(params),
    total: db.prepare(`SELECT COUNT(*) AS n FROM log_hits ${where}`).get(params).n,
  };
}

export { VERDICTS };
