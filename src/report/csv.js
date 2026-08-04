import { getDb } from '../db/index.js';
import { iterateIssues } from '../db/queries/analytics.js';
import { problemCopy, evidenceLine } from './payloads.js';

/** Exact column list from API.md §8. */
export const URL_COLUMNS = [
  'url', 'final_url', 'score', 'raw_score', 'grade', 'blocked', 'http_status', 'redirect_hops',
  'ttfb_ms', 'total_ms', 'raw_words', 'rendered_words', 'parity_pct', 'parity_verdict',
  'title', 'h1', 'meta_robots', 'x_robots_tag', 'canonical', 'canonical_state', 'in_sitemap',
  'css_total', 'css_blocked', 'js_total', 'js_blocked', 'console_errors', 'page_errors',
  'bots_ok', 'bots_blocked', 'bots_blind', 'bots_divergent',
  'problems_critical', 'problems_high', 'problems_medium', 'problems_low', 'problem_codes',
];

export const BOT_COLUMNS = [
  'url', 'bot_key', 'bot_name', 'tier', 'render_engine', 'probe_mode', 'robots_verdict', 'matched_rule',
  'http_status', 'outcome', 'content_blind', 'matches_baseline', 'length_delta_pct', 'elapsed_ms', 'flags',
];

/** CSV injection guard: a leading =, +, - or @ makes spreadsheets execute the cell. */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'boolean' ? (value ? '1' : '0') : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function csvRow(values) {
  return values.map(csvCell).join(',') + '\n';
}

const URL_SQL = `
  SELECT u.url, r.final_url, r.score, r.raw_score, r.grade, r.blocked, r.http_status, r.redirect_hops,
         r.ttfb_ms, r.total_ms, r.raw_word_count, r.rendered_word_count, r.parity_pct, r.parity_verdict,
         r.title, r.h1, r.meta_robots, r.x_robots_tag, r.canonical, r.canonical_state, r.in_sitemap,
         r.css_total, r.css_blocked, r.js_total, r.js_blocked, r.console_errors, r.page_errors,
         (SELECT COUNT(*) FROM bot_results b WHERE b.url_id = u.id AND b.outcome = 'ok')        AS bots_ok,
         (SELECT COUNT(*) FROM bot_results b WHERE b.url_id = u.id AND b.outcome = 'blocked')   AS bots_blocked,
         (SELECT COUNT(*) FROM bot_results b WHERE b.url_id = u.id AND b.outcome = 'blind')     AS bots_blind,
         (SELECT COUNT(*) FROM bot_results b WHERE b.url_id = u.id AND b.outcome = 'divergent') AS bots_divergent,
         (SELECT COUNT(*) FROM problems p WHERE p.url_id = u.id AND p.severity = 'critical')    AS problems_critical,
         (SELECT COUNT(*) FROM problems p WHERE p.url_id = u.id AND p.severity = 'high')        AS problems_high,
         (SELECT COUNT(*) FROM problems p WHERE p.url_id = u.id AND p.severity = 'medium')      AS problems_medium,
         (SELECT COUNT(*) FROM problems p WHERE p.url_id = u.id AND p.severity = 'low')         AS problems_low,
         (SELECT group_concat(p.code, ' ') FROM problems p WHERE p.url_id = u.id)               AS problem_codes
  FROM urls u JOIN url_results r ON r.url_id = u.id
  WHERE u.scan_id = ? ORDER BY u.id`;

/** Streamed with `iterate()` — building a 10,000-row string in memory is how exports OOM. */
export function* urlCsvRows(scanId) {
  yield csvRow(URL_COLUMNS);
  for (const row of getDb().prepare(URL_SQL).iterate(scanId)) {
    yield csvRow([
      row.url, row.final_url, row.score, row.raw_score, row.grade, row.blocked, row.http_status, row.redirect_hops,
      row.ttfb_ms, row.total_ms, row.raw_word_count, row.rendered_word_count, row.parity_pct, row.parity_verdict,
      row.title, row.h1, row.meta_robots, row.x_robots_tag, row.canonical, row.canonical_state, row.in_sitemap,
      row.css_total, row.css_blocked, row.js_total, row.js_blocked, row.console_errors, row.page_errors,
      row.bots_ok, row.bots_blocked, row.bots_blind, row.bots_divergent,
      row.problems_critical, row.problems_high, row.problems_medium, row.problems_low, row.problem_codes,
    ]);
  }
}

const BOT_SQL = `
  SELECT u.url, br.bot_key, b.name AS bot_name, b.tier, b.render_engine, b.probe_mode,
         br.robots_verdict, br.matched_rule, br.http_status, br.outcome, br.content_blind,
         br.matches_baseline, br.length_delta_pct, br.elapsed_ms, br.flags_json
  FROM bot_results br
  JOIN urls u ON u.id = br.url_id
  JOIN bots b ON b.key = br.bot_key
  WHERE br.scan_id = ? ORDER BY u.id, b.sort_order`;

export function* botCsvRows(scanId) {
  yield csvRow(BOT_COLUMNS);
  for (const row of getDb().prepare(BOT_SQL).iterate(scanId)) {
    yield csvRow([
      row.url, row.bot_key, row.bot_name, row.tier, row.render_engine, row.probe_mode,
      row.robots_verdict, row.matched_rule, row.http_status, row.outcome, row.content_blind,
      row.matches_baseline, row.length_delta_pct, row.elapsed_ms,
      (JSON.parse(row.flags_json ?? '[]') ?? []).join(' '),
    ]);
  }
}

/**
 * One row per finding — the sheet handed to a developer or a client.
 *
 * `export.csv` is one row per URL with the codes crammed into one cell, which
 * cannot be sorted by severity or filtered down to a single issue. This is the
 * same data one line at a time, with the fix text already in the row so nobody
 * has to look a code up.
 */
export const ISSUE_COLUMNS = [
  'severity', 'code', 'problem', 'url', 'what_we_found', 'why_it_matters', 'how_to_fix',
  'category', 'points_lost', 'url_score', 'http_status', 'verified', 'guidance_url',
];

export function* issueCsvRows(scanId, filters = {}) {
  yield csvRow(ISSUE_COLUMNS);
  for (const row of iterateIssues(scanId, filters)) {
    const copy = problemCopy(row.code);
    yield csvRow([
      row.severity,
      row.code,
      copy.title,
      row.url,
      evidenceLine(safeJson(row.evidence_json), { max: 400 }),
      copy.why,
      copy.how?.length ? copy.how.map((step, index) => `${index + 1}. ${step}`).join('\n') : copy.fix,
      row.category,
      row.points_lost,
      row.blocked ? 'BLOCKED' : row.score,
      row.http_status,
      row.verify_verdict ?? '',
      copy.searchUrl ?? '',
    ]);
  }
}

function safeJson(text) {
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

export function csvString(generator) {
  let out = '';
  for (const chunk of generator) out += chunk;
  return out;
}
