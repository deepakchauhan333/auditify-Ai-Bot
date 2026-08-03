import { getDb } from '../index.js';

/**
 * Every URL this tool has ever crawled, across every scan, grouped by site.
 *
 * Distinct from the site-structure explorer, which answers "how is *this* scan's
 * site organised". This answers "what URLs do I have on hand", which is the
 * question you ask when you want to paste a list somewhere else.
 *
 * Deduplicated on the normalised URL: crawling one site four times leaves one
 * copy of each URL, not four.
 */

/** One row per site, for the sidebar. */
export function sites() {
  return getDb()
    .prepare(
      `SELECT u.domain,
              COUNT(DISTINCT u.normalized_url) AS urls,
              COUNT(DISTINCT u.scan_id)        AS scans,
              MAX(s.created_at)                AS lastCrawledAt,
              ROUND(AVG(r.score), 1)           AS avgScore
       FROM urls u
       JOIN scans s ON s.id = u.scan_id
       LEFT JOIN url_results r ON r.url_id = u.id
       GROUP BY u.domain
       ORDER BY urls DESC, u.domain`,
    )
    .all();
}

/**
 * Every distinct URL for one site.
 *
 * `MAX(r.score)` rather than the newest scan's score: picking "newest" needs a
 * correlated subquery per row, and for a list whose purpose is copying URLs the
 * distinction is not worth the query plan.
 */
export function siteUrls(domain, { limit = 20000 } = {}) {
  return getDb()
    .prepare(
      `SELECT u.normalized_url   AS url,
              MAX(r.score)       AS score,
              MAX(r.http_status) AS status
       FROM urls u
       LEFT JOIN url_results r ON r.url_id = u.id
       WHERE u.domain = ?
       GROUP BY u.normalized_url
       ORDER BY u.normalized_url
       LIMIT ?`,
    )
    .all(domain, limit);
}

/** Totals for the header. */
export function totals() {
  return getDb()
    .prepare(
      `SELECT COUNT(DISTINCT normalized_url) AS urls,
              COUNT(DISTINCT domain)         AS sites,
              (SELECT COUNT(*) FROM scans)   AS scans
       FROM urls`,
    )
    .get() ?? { urls: 0, sites: 0, scans: 0 };
}
