import { getDb } from '../db/index.js';
import { iterateColumnView, columnRow } from '../db/queries/columns.js';
import { csvRow } from './csv.js';

/**
 * Screaming Frog-style bulk exports. Each is a generator over `iterate()`, so a
 * 50,000-page crawl with 8 million links streams to the client instead of being
 * built in memory.
 */

/** The current column tab, with the filter and search the user had on screen. */
export function* columnCsvRows(options) {
  const { columns, rows } = iterateColumnView(options);
  yield csvRow(columns);
  for (const row of rows) {
    const shaped = columnRow(row);
    yield csvRow(columns.map(column => (Array.isArray(shaped[column]) ? shaped[column].join(' ') : shaped[column])));
  }
}

const INTERNAL_LINKS_SQL = `
  SELECT fu.url AS from_url, l.to_url, l.anchor, l.nofollow, l.in_raw, tr.http_status AS to_status
  FROM links l
  JOIN urls fu ON fu.id = l.from_url_id
  LEFT JOIN url_results tr ON tr.url_id = l.to_url_id
  WHERE l.scan_id = ?
  ORDER BY l.from_url_id, l.id`;

/**
 * All inlinks/outlinks in one file. `in_raw` = 0 marks a link that exists only
 * after JavaScript runs — invisible to every crawler that does not render.
 */
export function* internalLinkCsvRows(scanId) {
  yield csvRow(['from_url', 'to_url', 'anchor', 'nofollow', 'in_raw_html', 'to_status']);
  for (const row of getDb().prepare(INTERNAL_LINKS_SQL).iterate(scanId)) {
    yield csvRow([row.from_url, row.to_url, row.anchor, row.nofollow, row.in_raw, row.to_status]);
  }
}

const EXTERNAL_LINKS_SQL = `
  SELECT fu.url AS from_url, e.to_url, e.anchor, e.nofollow, x.status, x.error, x.final_url
  FROM external_links e
  JOIN urls fu ON fu.id = e.from_url_id
  LEFT JOIN external_link_results x ON x.scan_id = e.scan_id AND x.url = e.to_url
  WHERE e.scan_id = ?
  ORDER BY e.from_url_id, e.id`;

export function* externalLinkCsvRows(scanId) {
  yield csvRow(['from_url', 'to_url', 'anchor', 'nofollow', 'status', 'error', 'final_url']);
  for (const row of getDb().prepare(EXTERNAL_LINKS_SQL).iterate(scanId)) {
    yield csvRow([row.from_url, row.to_url, row.anchor, row.nofollow, row.status, row.error, row.final_url]);
  }
}

const REDIRECTS_SQL = `
  SELECT u.url, r.redirect_hops, r.redirect_chain_json, r.final_url, r.http_status
  FROM urls u JOIN url_results r ON r.url_id = u.id
  WHERE u.scan_id = ? AND r.redirect_hops > 0
  ORDER BY r.redirect_hops DESC, u.url`;

/** One row per redirecting URL, with the whole chain spelled out hop by hop. */
export function* redirectCsvRows(scanId) {
  yield csvRow(['url', 'hops', 'final_url', 'final_status', 'chain']);
  for (const row of getDb().prepare(REDIRECTS_SQL).iterate(scanId)) {
    const chain = JSON.parse(row.redirect_chain_json ?? '[]')
      .map(hop => `${hop.status} ${hop.from} -> ${hop.to}`)
      .join(' | ');
    yield csvRow([row.url, row.redirect_hops, row.final_url, row.http_status, chain]);
  }
}
