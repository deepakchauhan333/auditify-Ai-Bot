import { getScan } from '../db/queries/scans.js';
import { allUrls, listDomains } from '../db/queries/urls.js';
import { scanSummary, urlDetail, problemsReport } from './payloads.js';
import { buildActionPlan } from './actionPlan.js';
import { aiVisibilityReport } from './aiVisibility.js';

/** Full nested dump: scan + summary + every URL detail payload. */
export function buildJsonReport(scanId) {
  const scan = getScan(scanId);
  if (!scan) return null;

  const urls = allUrls(scanId)
    .map(row => urlDetail(scanId, row.id))
    .filter(Boolean);

  return {
    generatedAt: new Date().toISOString(),
    scan: {
      id: scan.id,
      name: scan.name,
      targetDomain: scan.targetDomain,
      mode: scan.mode,
      status: scan.status,
      botKeys: scan.botKeys,
      weightsVersion: scan.weightsVersion,
      urlTotal: scan.urlTotal,
      urlDone: scan.urlDone,
      urlFailed: scan.urlFailed,
      createdAt: scan.createdAt,
      startedAt: scan.startedAt,
      finishedAt: scan.finishedAt,
    },
    summary: scanSummary(scanId),
    actionPlan: buildActionPlan(scanId),
    aiVisibility: aiVisibilityReport(scanId),
    problems: problemsReport(scanId),
    domains: listDomains(scanId).map(row => ({
      domain: row.domain,
      robotsExists: !!row.robots_exists,
      robotsStatus: row.robots_status,
      sitemapUrlCount: row.sitemap_url_count,
      sitemaps: JSON.parse(row.sitemap_urls),
      crawlDelays: JSON.parse(row.crawl_delay_json),
      ip: row.ip_address,
      dnsMs: row.dns_ms,
      tlsVersion: row.tls_version,
      tlsIssuer: row.tls_issuer,
      tlsExpiresAt: row.tls_expires_at,
      httpVersion: row.http_version,
    })),
    urls,
  };
}

/** One JSON object per line — lets a 10,000-URL export stream instead of buffering. */
export function* ndjsonReport(scanId) {
  const scan = getScan(scanId);
  if (!scan) return;
  yield JSON.stringify({ type: 'scan', data: scan }) + '\n';
  yield JSON.stringify({ type: 'summary', data: scanSummary(scanId) }) + '\n';
  for (const row of allUrls(scanId)) {
    const detail = urlDetail(scanId, row.id);
    if (detail) yield JSON.stringify({ type: 'url', data: detail }) + '\n';
  }
}
