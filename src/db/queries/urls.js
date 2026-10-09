import { getDb } from '../index.js';
import { registrableDomain, hostnameOf } from '../../util/url.js';

/**
 * `UNIQUE (scan_id, normalized_url)` is the dedupe mechanism — INSERT OR IGNORE
 * lets the database absorb duplicates in a 10,000-line paste for free.
 */
export function insertUrls(scanId, entries, source = 'manual') {
  const db = getDb();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO urls (scan_id, url, normalized_url, domain, source)
     VALUES (@scanId, @url, @normalizedUrl, @domain, @source)`,
  );
  const insertMany = db.transaction(rows => {
    let inserted = 0;
    for (const row of rows) inserted += insert.run(row).changes;
    return inserted;
  });

  return insertMany(
    entries.map(entry => ({
      scanId,
      url: entry.input ?? entry.normalized,
      normalizedUrl: entry.normalized,
      domain: hostnameOf(entry.normalized),
      source,
    })),
  );
}

/**
 * Adds URLs found by following links, in one transaction. Returns only the rows
 * that were new — the UNIQUE constraint does the deduplication, so two pages
 * linking to the same target cannot queue it twice. Depth and parent are stored
 * so a resumed crawl keeps honouring maxDepth.
 */
export function addDiscoveredUrls(scanId, entries) {
  const db = getDb();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO urls (scan_id, url, normalized_url, domain, source, discovery_depth, found_on_url_id)
     VALUES (@scanId, @url, @url, @domain, 'discovered', @depth, @foundOn)`,
  );
  const run = db.transaction(rows => {
    const added = [];
    for (const row of rows) {
      const info = insert.run({ scanId, ...row });
      if (info.changes) {
        added.push({
          id: info.lastInsertRowid, url: row.url, normalized_url: row.url, domain: row.domain,
          attempts: 0, discovery_depth: row.depth,
        });
      }
    }
    return added;
  });
  return run(entries.map(entry => ({ url: entry.url, domain: hostnameOf(entry.url), depth: entry.depth, foundOn: entry.foundOn })));
}

export function countDiscovered(scanId) {
  return getDb().prepare("SELECT COUNT(*) AS n FROM urls WHERE scan_id = ? AND source = 'discovered'").get(scanId).n;
}

export function countUrls(scanId) {
  return getDb().prepare('SELECT COUNT(*) AS n FROM urls WHERE scan_id = ?').get(scanId).n;
}

export function queuedUrls(scanId, limit = null) {
  const sql = `SELECT id, url, normalized_url, domain, attempts, discovery_depth FROM urls
               WHERE scan_id = ? AND state IN ('queued','running')
               ORDER BY id${limit ? ' LIMIT ' + Number(limit) : ''}`;
  return getDb().prepare(sql).all(scanId);
}

export function allUrls(scanId) {
  return getDb()
    .prepare('SELECT id, url, normalized_url, domain, state, discovery_depth FROM urls WHERE scan_id = ? ORDER BY id')
    .all(scanId);
}

export function getUrlRow(urlId) {
  return getDb().prepare('SELECT * FROM urls WHERE id = ?').get(urlId) ?? null;
}

export function setUrlState(urlId, state) {
  getDb().prepare('UPDATE urls SET state = ? WHERE id = ?').run(state, urlId);
}

export function bumpAttempts(urlId) {
  getDb().prepare('UPDATE urls SET attempts = attempts + 1, state = ? WHERE id = ?').run('running', urlId);
}

/** Cancelling marks everything unfinished as skipped, which keeps it out of probedCount. */
export function skipRemaining(scanId) {
  return getDb()
    .prepare("UPDATE urls SET state = 'skipped' WHERE scan_id = ? AND state IN ('queued','running')")
    .run(scanId).changes;
}

/** A crash leaves rows in `running`; resume must put them back in the queue. */
export function requeueRunning(scanId) {
  return getDb().prepare("UPDATE urls SET state = 'queued' WHERE scan_id = ? AND state = 'running'").run(scanId).changes;
}

export function distinctDomains(scanId) {
  return getDb()
    .prepare('SELECT DISTINCT domain FROM urls WHERE scan_id = ? ORDER BY domain')
    .all(scanId)
    .map(row => row.domain);
}

export function primaryDomain(entries) {
  const counts = new Map();
  for (const entry of entries) {
    const domain = registrableDomain(entry.normalized);
    counts.set(domain, (counts.get(domain) ?? 0) + 1);
  }
  let best = null;
  for (const [domain, count] of counts) {
    if (!best || count > best.count) best = { domain, count };
  }
  return best?.domain ?? null;
}

/** Stored separately: it is fetched after robots.txt and must not delay the crawl's start. */
export function setDomainLlmsTxt(scanId, domain, result) {
  getDb()
    .prepare('UPDATE domains SET llms_txt_json = ? WHERE scan_id = ? AND domain = ?')
    .run(JSON.stringify(result), scanId, domain);
}

export function upsertDomainFacts(scanId, domain, facts) {
  getDb()
    .prepare(
      `INSERT INTO domains (scan_id, domain, robots_exists, robots_status, robots_body, robots_bytes,
                            sitemap_urls, sitemap_url_count, crawl_delay_json, ip_address, dns_ms,
                            tls_version, tls_issuer, tls_expires_at, http_version, server_header, compression)
       VALUES (@scanId, @domain, @robotsExists, @robotsStatus, @robotsBody, @robotsBytes,
               @sitemapUrls, @sitemapUrlCount, @crawlDelayJson, @ipAddress, @dnsMs,
               @tlsVersion, @tlsIssuer, @tlsExpiresAt, @httpVersion, @serverHeader, @compression)
       ON CONFLICT (scan_id, domain) DO UPDATE SET
         robots_exists = excluded.robots_exists,
         robots_status = excluded.robots_status,
         robots_body = excluded.robots_body,
         robots_bytes = excluded.robots_bytes,
         sitemap_urls = excluded.sitemap_urls,
         sitemap_url_count = excluded.sitemap_url_count,
         crawl_delay_json = excluded.crawl_delay_json,
         ip_address = excluded.ip_address,
         dns_ms = excluded.dns_ms,
         tls_version = excluded.tls_version,
         tls_issuer = excluded.tls_issuer,
         tls_expires_at = excluded.tls_expires_at,
         http_version = excluded.http_version,
         server_header = excluded.server_header,
         compression = excluded.compression`,
    )
    .run({
      scanId,
      domain,
      robotsExists: Number(!!facts.robotsExists),
      robotsStatus: facts.robotsStatus ?? null,
      robotsBody: facts.robotsBody ?? null,
      robotsBytes: facts.robotsBytes ?? null,
      sitemapUrls: JSON.stringify(facts.sitemapUrls ?? []),
      sitemapUrlCount: facts.sitemapUrlCount ?? 0,
      crawlDelayJson: JSON.stringify(facts.crawlDelays ?? {}),
      ipAddress: facts.ipAddress ?? null,
      dnsMs: facts.dnsMs ?? null,
      tlsVersion: facts.tlsVersion ?? null,
      tlsIssuer: facts.tlsIssuer ?? null,
      tlsExpiresAt: facts.tlsExpiresAt ?? null,
      httpVersion: facts.httpVersion ?? null,
      serverHeader: facts.serverHeader ?? null,
      compression: facts.compression ?? null,
    });
}

export function listDomains(scanId) {
  return getDb().prepare('SELECT * FROM domains WHERE scan_id = ? ORDER BY domain').all(scanId);
}
