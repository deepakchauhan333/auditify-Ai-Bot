import { readFileSync } from 'node:fs';
import { getDb } from '../db/index.js';
import { getConfig, resolvePath } from '../config.js';
import { logger } from '../util/logger.js';

export const SITE_FINDING_DEFS = Object.freeze(
  JSON.parse(readFileSync(resolvePath('src/scoring/siteFindings.json'), 'utf8')),
);

/**
 * Findings that only exist once the whole site has been crawled. A per-URL check
 * cannot know that a page has no inbound links, or that it sits nine clicks from
 * an entry point, or that forty other pages carry the same body text.
 *
 * These are written into `problems` like any other advisory, with zero points,
 * so the action plan, exports and UI need no special case.
 */
export const SITE_FINDING_CODES = [
  'ORPHAN_PAGE',
  'DEEP_CRAWL_DEPTH',
  'UNREACHABLE_BY_LINKS',
  'BROKEN_INTERNAL_LINK',
  'DUPLICATE_CONTENT',
  'JS_ONLY_INLINKS',
  'REDIRECT_TARGET_LINKED',
  'NEAR_DUPLICATE_CONTENT',
  'BROKEN_EXTERNAL_LINK',
  'EXTERNAL_LINK_REDIRECT',
  'LINK_TO_NONINDEXABLE',
  'SITEMAP_ORPHAN',
];

function insertFinding(statement, scanId, urlId, code, definition, evidence) {
  statement.run({
    scanId,
    urlId,
    code,
    severity: definition.severity,
    category: definition.category,
    pointsLost: 0,
    evidenceJson: JSON.stringify(evidence),
    affectedBotsJson: '[]',
  });
}

/** Below this, "nothing links to it" says more about the URL list than the site. */
const MIN_URLS_FOR_ORPHANS = 2;

export function applySiteFindings(scanId, { config = getConfig(), definitions = SITE_FINDING_DEFS } = {}) {
  const db = getDb();
  const defs = definitions;

  const clear = db.prepare(
    `DELETE FROM problems WHERE scan_id = ? AND code IN (${SITE_FINDING_CODES.map(() => '?').join(',')})`,
  );
  const insert = db.prepare(
    `INSERT INTO problems (scan_id, url_id, code, severity, category, points_lost, evidence_json, affected_bots_json)
     VALUES (@scanId, @urlId, @code, @severity, @category, @pointsLost, @evidenceJson, @affectedBotsJson)`,
  );

  const counts = {};
  const run = db.transaction(() => {
    clear.run(scanId, ...SITE_FINDING_CODES);

    // "Nothing links here" needs other pages that could have. With one URL
    // every scan reported its only page as a high-severity orphan.
    const graphSize = db.prepare('SELECT COUNT(*) AS n FROM url_graph WHERE scan_id = ?').get(scanId).n;
    const orphanable = graphSize >= MIN_URLS_FOR_ORPHANS;

    // --- pages nothing links to -------------------------------------------
    // Sitemap-listed orphans are reported as SITEMAP_ORPHAN below, which says
    // more; listing them here too made one page two findings.
    const orphans = !orphanable ? [] : db
      .prepare(
        `SELECT g.url_id, g.outlinks FROM url_graph g
         LEFT JOIN url_results r ON r.url_id = g.url_id
         WHERE g.scan_id = ? AND g.inlinks = 0 AND COALESCE(r.in_sitemap, 0) = 0`,
      )
      .all(scanId);
    for (const row of orphans) {
      insertFinding(insert, scanId, row.url_id, 'ORPHAN_PAGE', defs.ORPHAN_PAGE, { outlinks: row.outlinks });
    }
    counts.ORPHAN_PAGE = orphans.length;

    // --- pages buried too deep --------------------------------------------
    const deep = db
      .prepare('SELECT url_id, crawl_depth FROM url_graph WHERE scan_id = ? AND crawl_depth > ?')
      .all(scanId, config.crawl.maxDepth);
    for (const row of deep) {
      insertFinding(insert, scanId, row.url_id, 'DEEP_CRAWL_DEPTH', defs.DEEP_CRAWL_DEPTH, {
        crawlDepth: row.crawl_depth, threshold: config.crawl.maxDepth,
      });
    }
    counts.DEEP_CRAWL_DEPTH = deep.length;

    // --- crawled, but not reachable by following links --------------------
    const unreachable = db
      .prepare(
        `SELECT url_id, inlinks FROM url_graph
         WHERE scan_id = ? AND crawl_depth IS NULL AND inlinks > 0`,
      )
      .all(scanId);
    for (const row of unreachable) {
      insertFinding(insert, scanId, row.url_id, 'UNREACHABLE_BY_LINKS', defs.UNREACHABLE_BY_LINKS, {
        inlinks: row.inlinks,
      });
    }
    counts.UNREACHABLE_BY_LINKS = unreachable.length;

    // --- internal links pointing at an error ------------------------------
    const broken = db
      .prepare(
        `SELECT l.from_url_id, l.to_url, r.http_status, r.error, COUNT(*) AS n
         FROM links l JOIN url_results r ON r.url_id = l.to_url_id
         WHERE l.scan_id = ? AND (r.http_status >= 400 OR r.error IS NOT NULL)
         GROUP BY l.from_url_id, l.to_url`,
      )
      .all(scanId);
    for (const row of broken) {
      insertFinding(insert, scanId, row.from_url_id, 'BROKEN_INTERNAL_LINK', defs.BROKEN_INTERNAL_LINK, {
        target: row.to_url, status: row.http_status, error: row.error,
      });
    }
    counts.BROKEN_INTERNAL_LINK = broken.length;

    // --- identical body text across URLs ----------------------------------
    const duplicates = db
      .prepare(
        `SELECT g.url_id, g.duplicate_of, u.url AS canonicalUrl,
                (SELECT COUNT(*) FROM url_graph d WHERE d.scan_id = g.scan_id AND d.content_hash = g.content_hash) AS clusterSize
         FROM url_graph g
         JOIN urls u ON u.id = g.duplicate_of
         WHERE g.scan_id = ? AND g.duplicate_of IS NOT NULL`,
      )
      .all(scanId);
    for (const row of duplicates) {
      insertFinding(insert, scanId, row.url_id, 'DUPLICATE_CONTENT', defs.DUPLICATE_CONTENT, {
        sameAs: row.canonicalUrl, clusterSize: row.clusterSize,
      });
    }
    counts.DUPLICATE_CONTENT = duplicates.length;

    // --- pages only reachable through JavaScript-injected links -----------
    const jsOnly = db
      .prepare(
        `SELECT url_id, inlinks, inlinks_raw FROM url_graph
         WHERE scan_id = ? AND inlinks > 0 AND inlinks_raw = 0`,
      )
      .all(scanId);
    for (const row of jsOnly) {
      insertFinding(insert, scanId, row.url_id, 'JS_ONLY_INLINKS', defs.JS_ONLY_INLINKS, {
        inlinks: row.inlinks, inlinksInRawHtml: row.inlinks_raw,
      });
    }
    counts.JS_ONLY_INLINKS = jsOnly.length;

    // --- internal links pointing at a redirect ----------------------------
    const redirected = db
      .prepare(
        `SELECT l.from_url_id, l.to_url, r.final_url, r.redirect_hops
         FROM links l JOIN url_results r ON r.url_id = l.to_url_id
         WHERE l.scan_id = ? AND r.redirect_hops > 0 AND r.http_status < 400`,
      )
      .all(scanId);
    for (const row of redirected) {
      insertFinding(insert, scanId, row.from_url_id, 'REDIRECT_TARGET_LINKED', defs.REDIRECT_TARGET_LINKED, {
        target: row.to_url, redirectsTo: row.final_url, hops: row.redirect_hops,
      });
    }
    counts.REDIRECT_TARGET_LINKED = redirected.length;

    // --- near-identical body text -----------------------------------------
    // Exact duplicates are already covered above and would otherwise be
    // reported twice, so the ones with an exact match are excluded here.
    const nearDuplicates = db
      .prepare(
        `SELECT g.url_id, u.url AS canonicalUrl
         FROM url_graph g
         JOIN urls u ON u.id = g.near_duplicate_of
         WHERE g.scan_id = ? AND g.near_duplicate_of IS NOT NULL AND g.duplicate_of IS NULL`,
      )
      .all(scanId);
    for (const row of nearDuplicates) {
      insertFinding(insert, scanId, row.url_id, 'NEAR_DUPLICATE_CONTENT', defs.NEAR_DUPLICATE_CONTENT, {
        nearlyIdenticalTo: row.canonicalUrl,
        threshold: config.scoring.nearDuplicateMinSimilarity,
      });
    }
    counts.NEAR_DUPLICATE_CONTENT = nearDuplicates.length;

    // --- outbound links that no longer resolve ----------------------------
    const brokenExternal = db
      .prepare(
        `SELECT e.from_url_id, e.to_url, r.status, r.error
         FROM external_links e
         JOIN external_link_results r ON r.scan_id = e.scan_id AND r.url = e.to_url
         WHERE e.scan_id = ? AND (r.status IS NULL OR r.status >= 400)`,
      )
      .all(scanId);
    for (const row of brokenExternal) {
      insertFinding(insert, scanId, row.from_url_id, 'BROKEN_EXTERNAL_LINK', defs.BROKEN_EXTERNAL_LINK, {
        target: row.to_url, status: row.status, error: row.error,
      });
    }
    counts.BROKEN_EXTERNAL_LINK = brokenExternal.length;

    const redirectedExternal = db
      .prepare(
        `SELECT e.from_url_id, e.to_url, r.final_url
         FROM external_links e
         JOIN external_link_results r ON r.scan_id = e.scan_id AND r.url = e.to_url
         WHERE e.scan_id = ? AND r.redirected = 1 AND r.status < 400`,
      )
      .all(scanId);
    for (const row of redirectedExternal) {
      insertFinding(insert, scanId, row.from_url_id, 'EXTERNAL_LINK_REDIRECT', defs.EXTERNAL_LINK_REDIRECT, {
        target: row.to_url, redirectsTo: row.final_url,
      });
    }
    counts.EXTERNAL_LINK_REDIRECT = redirectedExternal.length;

    // --- internal links pointing at pages that cannot be indexed ----------
    const toNonIndexable = db
      .prepare(
        `SELECT l.from_url_id, l.to_url, r.blocked, r.block_reason
         FROM links l JOIN url_results r ON r.url_id = l.to_url_id
         WHERE l.scan_id = ? AND r.blocked = 1 AND r.http_status < 400
         GROUP BY l.from_url_id, l.to_url`,
      )
      .all(scanId);
    for (const row of toNonIndexable) {
      insertFinding(insert, scanId, row.from_url_id, 'LINK_TO_NONINDEXABLE', defs.LINK_TO_NONINDEXABLE, {
        target: row.to_url, reason: row.block_reason,
      });
    }
    counts.LINK_TO_NONINDEXABLE = toNonIndexable.length;

    // --- in the sitemap, but nothing on the site links to it --------------
    // Distinct from ORPHAN_PAGE: the sitemap asserts the page matters, which
    // makes the missing internal link a contradiction rather than an oversight.
    const sitemapOrphans = !orphanable ? [] : db
      .prepare(
        `SELECT g.url_id FROM url_graph g
         JOIN url_results r ON r.url_id = g.url_id
         WHERE g.scan_id = ? AND g.inlinks = 0 AND r.in_sitemap = 1`,
      )
      .all(scanId);
    for (const row of sitemapOrphans) {
      insertFinding(insert, scanId, row.url_id, 'SITEMAP_ORPHAN', defs.SITEMAP_ORPHAN, {});
    }
    counts.SITEMAP_ORPHAN = sitemapOrphans.length;
  });

  run();
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  logger.info({ scanId, total, ...counts }, 'site-wide findings written');
  return counts;
}
