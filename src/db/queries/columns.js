import { getDb } from '../index.js';

/**
 * Column views — the Screaming Frog-style tabs (Titles, Meta Description, H1…):
 * one field per row across the whole crawl, with filters such as missing,
 * duplicate and too long.
 *
 * Every tab, filter and sort is a fixed SQL fragment chosen from this table by
 * key; user input only ever reaches the query as a bound parameter.
 */

const duplicateOf = column => `r.${column} IN (
  SELECT ${column} FROM url_results
  WHERE scan_id = @scanId AND ${column} IS NOT NULL AND ${column} != ''
  GROUP BY ${column} HAVING COUNT(*) > 1)`;

const missing = column => `(r.${column} IS NULL OR r.${column} = '')`;
const directives = "(COALESCE(r.meta_robots, '') || ' ' || COALESCE(r.x_robots_tag, ''))";

export const COLUMN_TABS = {
  'response-codes': {
    label: 'Response codes',
    select: `r.http_status AS status, r.final_url AS finalUrl, r.redirect_hops AS redirectHops,
             r.content_type AS contentType, r.ttfb_ms AS ttfbMs, r.block_reason AS blockReason`,
    search: 'r.final_url',
    filters: {
      all: { label: 'All', where: '1 = 1' },
      success: { label: '2xx success', where: 'r.http_status BETWEEN 200 AND 299' },
      redirect: { label: '3xx redirect', where: 'r.redirect_hops > 0' },
      'redirect-chain': { label: 'Redirect chain (2+ hops)', where: 'r.redirect_hops >= 2' },
      'client-error': { label: '4xx client error', where: 'r.http_status BETWEEN 400 AND 499' },
      'server-error': { label: '5xx server error', where: 'r.http_status >= 500' },
      'no-response': { label: 'No response', where: 'r.http_status IS NULL' },
      'blocked-robots': { label: 'Blocked by robots.txt', where: "r.block_reason = 'ROBOTS_DISALLOW'" },
    },
    sorts: { url: 'u.url', status: 'r.http_status', ttfb: 'r.ttfb_ms', hops: 'r.redirect_hops' },
  },
  titles: {
    label: 'Page titles',
    select: 'r.title AS title, length(r.title) AS titleLength, r.title_rendered AS titleRendered, r.h1 AS h1',
    search: 'r.title',
    filters: {
      all: { label: 'All', where: '1 = 1' },
      missing: { label: 'Missing', where: missing('title') },
      duplicate: { label: 'Duplicate', where: duplicateOf('title') },
      'too-long': { label: 'Over max length', where: 'length(r.title) > @titleMaxChars' },
      'too-short': { label: 'Below min length', where: "r.title != '' AND length(r.title) < @titleMinChars" },
      'same-as-h1': { label: 'Same as H1', where: "r.title != '' AND r.title = r.h1" },
      'changed-by-js': { label: 'Changed by JavaScript', where: "r.title_rendered IS NOT NULL AND r.title_rendered != COALESCE(r.title, '')" },
    },
    sorts: { url: 'u.url', title: 'r.title', length: 'length(r.title)' },
  },
  'meta-description': {
    label: 'Meta description',
    select: 'r.meta_description AS metaDescription, length(r.meta_description) AS metaDescriptionLength',
    search: 'r.meta_description',
    filters: {
      all: { label: 'All', where: '1 = 1' },
      missing: { label: 'Missing', where: missing('meta_description') },
      duplicate: { label: 'Duplicate', where: duplicateOf('meta_description') },
      'too-long': { label: 'Over max length', where: 'length(r.meta_description) > @descMaxChars' },
      'too-short': { label: 'Below min length', where: "r.meta_description != '' AND length(r.meta_description) < @descMinChars" },
    },
    sorts: { url: 'u.url', description: 'r.meta_description', length: 'length(r.meta_description)' },
  },
  h1: {
    label: 'H1',
    select: 'r.h1 AS h1, r.h1_count AS h1Count, length(r.h1) AS h1Length',
    search: 'r.h1',
    filters: {
      all: { label: 'All', where: '1 = 1' },
      missing: { label: 'Missing', where: 'r.h1_count = 0' },
      multiple: { label: 'Multiple', where: 'r.h1_count > 1' },
      duplicate: { label: 'Duplicate', where: duplicateOf('h1') },
    },
    sorts: { url: 'u.url', h1: 'r.h1', count: 'r.h1_count' },
  },
  canonicals: {
    label: 'Canonicals',
    select: 'r.canonical AS canonical, r.canonical_state AS canonicalState',
    search: 'r.canonical',
    filters: {
      all: { label: 'All', where: '1 = 1' },
      self: { label: 'Self-referencing', where: "r.canonical_state = 'self'" },
      canonicalised: { label: 'Canonicalised elsewhere', where: "r.canonical_state IN ('other', 'cross-domain')" },
      'cross-domain': { label: 'Cross-domain', where: "r.canonical_state = 'cross-domain'" },
      missing: { label: 'Missing', where: "r.canonical_state = 'missing'" },
      malformed: { label: 'Malformed', where: "r.canonical_state = 'malformed'" },
    },
    sorts: { url: 'u.url', canonical: 'r.canonical', state: 'r.canonical_state' },
  },
  directives: {
    label: 'Directives',
    select: 'r.meta_robots AS metaRobots, r.x_robots_tag AS xRobotsTag',
    search: directives,
    filters: {
      all: { label: 'All', where: '1 = 1' },
      noindex: { label: 'noindex', where: `${directives} LIKE '%noindex%'` },
      nofollow: { label: 'nofollow', where: `${directives} LIKE '%nofollow%'` },
      nosnippet: { label: 'nosnippet', where: `${directives} LIKE '%nosnippet%'` },
      'x-robots-tag': { label: 'Set by X-Robots-Tag header', where: "r.x_robots_tag IS NOT NULL AND r.x_robots_tag != ''" },
      none: { label: 'No directives', where: `trim(${directives}) = ''` },
    },
    sorts: { url: 'u.url', meta: 'r.meta_robots', header: 'r.x_robots_tag' },
  },
  hreflang: {
    label: 'Hreflang',
    select: 'json_array_length(r.hreflang_json) AS hreflangCount, r.hreflang_json AS hreflangJson',
    search: 'r.hreflang_json',
    filters: {
      all: { label: 'All', where: '1 = 1' },
      present: { label: 'Has hreflang', where: 'json_array_length(r.hreflang_json) > 0' },
      absent: { label: 'No hreflang', where: 'json_array_length(r.hreflang_json) = 0' },
    },
    sorts: { url: 'u.url', count: 'json_array_length(r.hreflang_json)' },
  },
  images: {
    label: 'Images',
    select: 'r.img_total AS images, r.img_no_alt AS imagesMissingAlt',
    search: null,
    filters: {
      all: { label: 'All', where: '1 = 1' },
      'missing-alt': { label: 'Missing alt text', where: 'r.img_no_alt > 0' },
      'no-images': { label: 'No images', where: 'r.img_total = 0' },
    },
    sorts: { url: 'u.url', images: 'r.img_total', missingAlt: 'r.img_no_alt' },
  },
  content: {
    label: 'Content',
    select: `r.raw_word_count AS rawWords, r.rendered_word_count AS renderedWords,
             r.parity_pct AS parityPct, r.parity_verdict AS parityVerdict`,
    search: null,
    filters: {
      all: { label: 'All', where: '1 = 1' },
      thin: { label: 'Thin content', where: 'max(r.raw_word_count, r.rendered_word_count) < @thinContentWords' },
      'js-only': { label: 'Content only after JavaScript', where: "r.parity_verdict = 'csr-only'" },
      partial: { label: 'Partly JavaScript-dependent', where: "r.parity_verdict = 'hybrid'" },
      // Quick scans and failed renders have no rendered count, so "thin" cannot judge them.
      'not-rendered': { label: 'Not rendered', where: 'r.parity_verdict IS NULL' },
    },
    sorts: { url: 'u.url', words: 'max(r.raw_word_count, r.rendered_word_count)', parity: 'r.parity_pct' },
  },
};

export class ColumnQueryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ColumnQueryError';
    this.code = code;
  }
}

function resolveTab(tab, filter, sort) {
  const definition = COLUMN_TABS[tab];
  if (!definition) throw new ColumnQueryError('INVALID_TAB', `tab must be one of ${Object.keys(COLUMN_TABS).join(', ')}`);
  if (!definition.filters[filter]) {
    throw new ColumnQueryError('INVALID_FILTER', `filter must be one of ${Object.keys(definition.filters).join(', ')}`);
  }
  if (!definition.sorts[sort]) throw new ColumnQueryError('INVALID_SORT', `sort must be one of ${Object.keys(definition.sorts).join(', ')}`);
  return definition;
}

function bindings(scanId, scoring, search) {
  return {
    scanId,
    search: search ? `%${search}%` : null,
    titleMaxChars: scoring.titleMaxChars,
    titleMinChars: scoring.titleMinChars,
    descMaxChars: scoring.descMaxChars,
    descMinChars: scoring.descMinChars,
    thinContentWords: scoring.thinContentWords,
  };
}

function baseSql(definition, filter) {
  const searchClause = definition.search
    ? `AND (@search IS NULL OR u.url LIKE @search OR ${definition.search} LIKE @search)`
    : 'AND (@search IS NULL OR u.url LIKE @search)';
  return `FROM urls u JOIN url_results r ON r.url_id = u.id
          WHERE u.scan_id = @scanId AND (${definition.filters[filter].where}) ${searchClause}`;
}

function toRow(row) {
  if (row.hreflangJson === undefined) return row;
  const { hreflangJson, ...rest } = row;
  const entries = JSON.parse(hreflangJson ?? '[]');
  return { ...rest, hreflang: entries.map(entry => entry.lang) };
}

/** One page of a tab, plus each filter's count so the UI can label them like "Missing (12)". */
export function columnView({ scanId, tab, filter = 'all', sort = 'url', dir = 'asc', search = null, limit, offset, scoring }) {
  const definition = resolveTab(tab, filter, sort);
  const db = getDb();
  const params = bindings(scanId, scoring, search);
  const direction = dir === 'desc' ? 'DESC' : 'ASC';

  const items = db
    .prepare(`SELECT u.id AS urlId, u.url, ${definition.select} ${baseSql(definition, filter)}
              ORDER BY ${definition.sorts[sort]} ${direction} NULLS LAST, u.id ASC LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit, offset })
    .map(toRow);
  const total = db.prepare(`SELECT COUNT(*) AS n ${baseSql(definition, filter)}`).get(params).n;

  const counts = Object.entries(definition.filters).map(([id, entry]) => ({
    id,
    label: entry.label,
    count: db.prepare(`SELECT COUNT(*) AS n ${baseSql(definition, id)}`).get({ ...params, search: null }).n,
  }));

  return { tab, label: definition.label, filter, sort, dir: direction.toLowerCase(), items, total, filters: counts };
}

/**
 * Every row of a filtered tab, for the CSV export — streamed, never held in
 * memory. The column names come from the statement, so the header always
 * matches the rows.
 */
export function iterateColumnView({ scanId, tab, filter = 'all', search = null, scoring }) {
  const definition = resolveTab(tab, filter, 'url');
  const statement = getDb()
    .prepare(`SELECT u.url, ${definition.select} ${baseSql(definition, filter)} ORDER BY u.url`);
  return {
    columns: statement.columns().map(column => (column.name === 'hreflangJson' ? 'hreflang' : column.name)),
    rows: statement.iterate(bindings(scanId, scoring, search)),
  };
}

export function listColumnTabs() {
  return Object.entries(COLUMN_TABS).map(([id, definition]) => ({
    id,
    label: definition.label,
    filters: Object.entries(definition.filters).map(([filterId, entry]) => ({ id: filterId, label: entry.label })),
    sorts: Object.keys(definition.sorts),
  }));
}

export { toRow as columnRow };
