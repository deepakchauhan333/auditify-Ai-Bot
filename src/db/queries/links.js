import { getDb } from '../index.js';
import { getConfig } from '../../config.js';

/**
 * Links are written per URL as it completes, then resolved to internal ids in
 * one pass at the end. Resolving during the crawl is not possible: a page can
 * link to a URL that has not been crawled yet.
 */
export function insertLinks(scanId, fromUrlId, links) {
  if (!links.length) return 0;
  const db = getDb();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO links (scan_id, from_url_id, to_url, anchor, nofollow, in_raw)
     VALUES (@scanId, @fromUrlId, @toUrl, @anchor, @nofollow, @inRaw)`,
  );
  const clear = db.prepare('DELETE FROM links WHERE from_url_id = ?');

  const write = db.transaction(rows => {
    clear.run(fromUrlId);
    let written = 0;
    for (const row of rows) written += insert.run(row).changes;
    return written;
  });

  const cap = getConfig().engine.maxLinksPerUrl;
  return write(links.slice(0, cap).map(link => ({
    scanId,
    fromUrlId,
    toUrl: link.url,
    anchor: link.anchor ?? null,
    nofollow: Number(!!link.nofollow),
    inRaw: Number(link.inRaw !== false),
  })));
}

/** Matches link targets to crawled URLs. Everything unmatched is an external or uncrawled page. */
export function resolveLinkTargets(scanId) {
  return getDb()
    .prepare(
      `UPDATE links SET to_url_id = (
         SELECT u.id FROM urls u WHERE u.scan_id = links.scan_id AND u.normalized_url = links.to_url
       )
       WHERE scan_id = ? AND to_url_id IS NULL`,
    )
    .run(scanId).changes;
}

export function linkCounts(scanId) {
  return getDb()
    .prepare(
      `SELECT to_url_id AS urlId,
              COUNT(*)                                        AS inlinks,
              SUM(CASE WHEN in_raw = 1 THEN 1 ELSE 0 END)     AS inlinksRaw,
              COUNT(DISTINCT anchor)                          AS uniqueAnchors
       FROM links
       WHERE scan_id = ? AND to_url_id IS NOT NULL AND nofollow = 0
       GROUP BY to_url_id`,
    )
    .all(scanId);
}

export function outlinkCounts(scanId) {
  return getDb()
    .prepare('SELECT from_url_id AS urlId, COUNT(*) AS outlinks FROM links WHERE scan_id = ? GROUP BY from_url_id')
    .all(scanId);
}

/** Adjacency list for the internal graph — the input to depth and link-score passes. */
export function internalEdges(scanId) {
  return getDb()
    .prepare('SELECT from_url_id AS from_id, to_url_id AS to_id FROM links WHERE scan_id = ? AND to_url_id IS NOT NULL')
    .all(scanId);
}

export function inlinksFor(urlId, { limit = 100 } = {}) {
  return getDb()
    .prepare(
      `SELECT u.url AS fromUrl, l.anchor, l.nofollow, l.in_raw AS inRaw, r.score AS fromScore
       FROM links l
       JOIN urls u ON u.id = l.from_url_id
       LEFT JOIN url_results r ON r.url_id = l.from_url_id
       WHERE l.to_url_id = ? ORDER BY r.score DESC LIMIT ?`,
    )
    .all(urlId, limit);
}

export function outlinksFor(urlId, { limit = 200 } = {}) {
  return getDb()
    .prepare(
      `SELECT l.to_url AS toUrl, l.anchor, l.nofollow, l.in_raw AS inRaw,
              l.to_url_id AS toUrlId, r.score AS toScore, r.http_status AS toStatus
       FROM links l
       LEFT JOIN url_results r ON r.url_id = l.to_url_id
       WHERE l.from_url_id = ? ORDER BY l.id LIMIT ?`,
    )
    .all(urlId, limit);
}

const GRAPH_COLUMNS = [
  'url_id', 'scan_id', 'inlinks', 'inlinks_raw', 'outlinks',
  'unique_anchors', 'crawl_depth', 'link_score', 'duplicate_of', 'content_hash', 'content_sketch', 'near_duplicate_of',
];

export function writeGraph(scanId, rows) {
  const db = getDb();
  const insert = db.prepare(
    `INSERT INTO url_graph (${GRAPH_COLUMNS.join(', ')})
     VALUES (${GRAPH_COLUMNS.map(c => '@' + c).join(', ')})
     ON CONFLICT (url_id) DO UPDATE SET ${GRAPH_COLUMNS.filter(c => c !== 'url_id')
      .map(c => `${c} = excluded.${c}`)
      .join(', ')}`,
  );
  const writeAll = db.transaction(all => {
    for (const row of all) insert.run(row);
  });
  writeAll(rows.map(row => ({
    url_id: row.urlId,
    scan_id: scanId,
    inlinks: row.inlinks ?? 0,
    inlinks_raw: row.inlinksRaw ?? 0,
    outlinks: row.outlinks ?? 0,
    unique_anchors: row.uniqueAnchors ?? 0,
    crawl_depth: row.crawlDepth ?? null,
    link_score: row.linkScore ?? 0,
    duplicate_of: row.duplicateOf ?? null,
    content_hash: row.contentHash ?? null,
    content_sketch: row.contentSketch ?? null,
    near_duplicate_of: row.nearDuplicateOf ?? null,
  })));
  return rows.length;
}

export function getGraph(urlId) {
  const row = getDb().prepare('SELECT * FROM url_graph WHERE url_id = ?').get(urlId);
  if (!row) return null;
  return {
    inlinks: row.inlinks,
    inlinksRaw: row.inlinks_raw,
    outlinks: row.outlinks,
    uniqueAnchors: row.unique_anchors,
    crawlDepth: row.crawl_depth,
    linkScore: row.link_score,
    duplicateOf: row.duplicate_of,
    contentHash: row.content_hash,
  };
}

/** Pages with no internal links pointing at them — invisible to link-following crawlers. */
export function orphanUrls(scanId, { limit = 500 } = {}) {
  return getDb()
    .prepare(
      `SELECT u.id AS urlId, u.url, r.score, g.outlinks
       FROM urls u
       JOIN url_graph g ON g.url_id = u.id
       LEFT JOIN url_results r ON r.url_id = u.id
       WHERE g.scan_id = ? AND g.inlinks = 0
       ORDER BY r.score DESC LIMIT ?`,
    )
    .all(scanId, limit);
}

export function depthDistribution(scanId) {
  return getDb()
    .prepare(
      `SELECT crawl_depth AS depth, COUNT(*) AS urls
       FROM url_graph WHERE scan_id = ? GROUP BY crawl_depth ORDER BY crawl_depth IS NULL, crawl_depth`,
    )
    .all(scanId);
}

export function duplicateClusters(scanId, { limit = 100 } = {}) {
  return getDb()
    .prepare(
      `SELECT content_hash AS hash, COUNT(*) AS urls, group_concat(url_id) AS ids
       FROM url_graph
       WHERE scan_id = ? AND content_hash IS NOT NULL
       GROUP BY content_hash HAVING COUNT(*) > 1
       ORDER BY COUNT(*) DESC LIMIT ?`,
    )
    .all(scanId, limit);
}

/** Internal links whose target returned an error, or was never reachable. */
export function brokenInternalLinks(scanId, { limit = 500 } = {}) {
  return getDb()
    .prepare(
      `SELECT src.url AS fromUrl, l.to_url AS toUrl, l.anchor, r.http_status AS status, r.error
       FROM links l
       JOIN urls src ON src.id = l.from_url_id
       JOIN url_results r ON r.url_id = l.to_url_id
       WHERE l.scan_id = ? AND (r.http_status >= 400 OR r.error IS NOT NULL)
       ORDER BY src.url LIMIT ?`,
    )
    .all(scanId, limit);
}

export function topLinkedUrls(scanId, { limit = 50 } = {}) {
  return getDb()
    .prepare(
      `SELECT u.url, g.inlinks, g.inlinks_raw AS inlinksRaw, g.link_score AS linkScore,
              g.crawl_depth AS crawlDepth, r.score
       FROM url_graph g
       JOIN urls u ON u.id = g.url_id
       LEFT JOIN url_results r ON r.url_id = g.url_id
       WHERE g.scan_id = ? ORDER BY g.link_score DESC LIMIT ?`,
    )
    .all(scanId, limit);
}

/** Outbound links, stored apart from the internal graph — see schema.js. */
export function insertExternalLinks(scanId, fromUrlId, links) {
  if (!links.length) return 0;
  const db = getDb();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO external_links (scan_id, from_url_id, to_url, anchor, nofollow)
     VALUES (@scanId, @fromUrlId, @toUrl, @anchor, @nofollow)`,
  );
  const clear = db.prepare('DELETE FROM external_links WHERE from_url_id = ?');

  const write = db.transaction(rows => {
    clear.run(fromUrlId);
    let written = 0;
    for (const row of rows) written += insert.run(row).changes;
    return written;
  });

  const cap = getConfig().engine.maxLinksPerUrl;
  return write(links.slice(0, cap).map(link => ({
    scanId,
    fromUrlId,
    toUrl: typeof link === 'string' ? link : link.url,
    anchor: typeof link === 'string' ? null : link.anchor ?? null,
    nofollow: typeof link === 'string' ? 0 : Number(!!link.nofollow),
  })));
}

/** Distinct outbound URLs, most-linked first so a truncated check covers the ones that matter. */
export function externalLinkTargets(scanId, { limit = 2000 } = {}) {
  return getDb()
    .prepare(
      `SELECT to_url AS url, COUNT(*) AS links
       FROM external_links WHERE scan_id = ?
       GROUP BY to_url ORDER BY links DESC, to_url LIMIT ?`,
    )
    .all(scanId, limit);
}

export function writeExternalLinkResults(scanId, results) {
  if (!results.length) return 0;
  const db = getDb();
  const insert = db.prepare(
    `INSERT INTO external_link_results (scan_id, url, status, error, redirected, final_url)
     VALUES (@scanId, @url, @status, @error, @redirected, @finalUrl)
     ON CONFLICT(scan_id, url) DO UPDATE SET
       status = excluded.status, error = excluded.error,
       redirected = excluded.redirected, final_url = excluded.final_url,
       checked_at = datetime('now')`,
  );
  const write = db.transaction(rows => {
    for (const row of rows) {
      insert.run({
        scanId,
        url: row.url,
        status: row.status ?? null,
        error: row.error ?? null,
        redirected: Number(!!row.redirected),
        finalUrl: row.finalUrl ?? null,
      });
    }
    return rows.length;
  });
  return write(results);
}

/** Broken outbound links joined back to the pages that contain them. */
export function brokenExternalLinks(scanId, { limit = 500 } = {}) {
  return getDb()
    .prepare(
      `SELECT src.normalized_url AS fromUrl, e.to_url AS toUrl, e.anchor,
              r.status, r.error
       FROM external_links e
       JOIN external_link_results r ON r.scan_id = e.scan_id AND r.url = e.to_url
       JOIN urls src ON src.id = e.from_url_id
       WHERE e.scan_id = ? AND (r.status IS NULL OR r.status >= 400)
       ORDER BY src.normalized_url LIMIT ?`,
    )
    .all(scanId, limit);
}

export function externalLinkSummary(scanId) {
  return getDb()
    .prepare(
      `SELECT COUNT(*) AS checked,
              SUM(CASE WHEN status IS NULL OR status >= 400 THEN 1 ELSE 0 END) AS broken,
              SUM(CASE WHEN redirected = 1 THEN 1 ELSE 0 END) AS redirected
       FROM external_link_results WHERE scan_id = ?`,
    )
    .get(scanId) ?? { checked: 0, broken: 0, redirected: 0 };
}

/** Points each near-duplicate at its cluster representative. */
export function writeNearDuplicates(scanId, pairs) {
  if (!pairs.length) return 0;
  const db = getDb();
  const update = db.prepare('UPDATE url_graph SET near_duplicate_of = ? WHERE url_id = ? AND scan_id = ?');
  const write = db.transaction(rows => {
    for (const row of rows) update.run(row.canonicalId, row.urlId, scanId);
    return rows.length;
  });
  return write(pairs);
}

export function nearDuplicateClusters(scanId, { limit = 200 } = {}) {
  const rows = getDb()
    .prepare(
      `SELECT g.near_duplicate_of AS canonicalId, g.url_id AS urlId,
              u.normalized_url AS url, r.score
       FROM url_graph g
       JOIN urls u ON u.id = g.url_id
       LEFT JOIN url_results r ON r.url_id = g.url_id
       WHERE g.scan_id = ? AND g.near_duplicate_of IS NOT NULL
       ORDER BY g.near_duplicate_of, u.normalized_url`,
    )
    .all(scanId);

  const canonicalUrl = new Map(
    getDb().prepare('SELECT id, normalized_url AS url FROM urls WHERE scan_id = ?').all(scanId).map(r => [r.id, r.url]),
  );

  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.canonicalId)) groups.set(row.canonicalId, []);
    groups.get(row.canonicalId).push(row);
  }
  return [...groups.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, limit)
    .map(([canonicalId, members]) => ({
      canonical: canonicalUrl.get(canonicalId) ?? null,
      canonicalId,
      count: members.length + 1,
      urls: members.slice(0, 10),
    }));
}
