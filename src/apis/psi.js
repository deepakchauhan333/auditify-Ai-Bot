import { request } from 'undici';
import { getDb } from '../db/index.js';
import { getConfig } from '../config.js';
import { logger } from '../util/logger.js';

const ENDPOINT = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';

/**
 * The one feature that touches an external service. Keyless, free, no account,
 * and off by default.
 *
 * PSI measures user experience, not crawlability. It is deliberately never wired
 * into the score — mixing the two makes the number harder to reason about, and
 * a scan run without network access would otherwise produce different scores.
 */
export class PsiUnavailableError extends Error {
  constructor(message, { retryAfterMs = null } = {}) {
    super(message);
    this.name = 'PsiUnavailableError';
    this.code = 'PSI_UNAVAILABLE';
    this.retryAfterMs = retryAfterMs;
  }
}

function readMetrics(document) {
  const audits = document?.lighthouseResult?.audits ?? {};
  const categories = document?.lighthouseResult?.categories ?? {};
  const field = document?.loadingExperience?.metrics ?? {};

  const numeric = key => {
    const value = audits[key]?.numericValue;
    return Number.isFinite(value) ? Math.round(value) : null;
  };

  return {
    lcpMs: field.LARGEST_CONTENTFUL_PAINT_MS?.percentile ?? numeric('largest-contentful-paint'),
    cls: field.CUMULATIVE_LAYOUT_SHIFT_SCORE?.percentile !== undefined
      ? field.CUMULATIVE_LAYOUT_SHIFT_SCORE.percentile / 100
      : (Number.isFinite(audits['cumulative-layout-shift']?.numericValue)
        ? Number(audits['cumulative-layout-shift'].numericValue.toFixed(3))
        : null),
    inpMs: field.INTERACTION_TO_NEXT_PAINT?.percentile ?? numeric('interaction-to-next-paint'),
    performanceScore: Number.isFinite(categories.performance?.score)
      ? Math.round(categories.performance.score * 100)
      : null,
  };
}

export async function fetchPsi(url, { strategy = 'mobile', timeoutMs = 60000 } = {}) {
  const target = `${ENDPOINT}?url=${encodeURIComponent(url)}&strategy=${strategy}&category=performance`;
  let response;
  try {
    response = await request(target, { headersTimeout: timeoutMs, bodyTimeout: timeoutMs });
  } catch (err) {
    throw new PsiUnavailableError(`PageSpeed Insights unreachable: ${err.message}`);
  }

  if (response.statusCode === 429) {
    await response.body.dump();
    const retryAfter = Number(response.headers['retry-after']);
    throw new PsiUnavailableError('PageSpeed Insights rate limit reached', {
      retryAfterMs: Number.isFinite(retryAfter) ? retryAfter * 1000 : 60000,
    });
  }
  if (response.statusCode !== 200) {
    await response.body.dump();
    throw new PsiUnavailableError(`PageSpeed Insights returned ${response.statusCode}`);
  }

  return readMetrics(await response.body.json());
}

function isFresh(fetchedAt, ttlHours) {
  if (!fetchedAt) return false;
  return Date.now() - Date.parse(fetchedAt) < ttlHours * 3600000;
}

/**
 * Enriches a scan's URLs with Core Web Vitals. Stops early and reports partial
 * progress on a rate limit rather than failing the whole run.
 */
export async function enrichScanWithPsi(scanId, { limit = 25, config = getConfig() } = {}) {
  if (!config.psi.enabled) throw new PsiUnavailableError('PageSpeed enrichment is disabled in settings');

  const db = getDb();
  const rows = db
    .prepare(
      `SELECT r.url_id AS urlId, u.normalized_url AS url, r.psi_fetched_at AS fetchedAt
       FROM url_results r JOIN urls u ON u.id = r.url_id
       WHERE r.scan_id = ? AND r.http_status = 200
       ORDER BY r.score ASC LIMIT ?`,
    )
    .all(scanId, limit);

  const update = db.prepare(
    `UPDATE url_results SET psi_lcp_ms = @lcpMs, psi_cls = @cls, psi_inp_ms = @inpMs,
                            psi_perf_score = @performanceScore, psi_fetched_at = @fetchedAt
     WHERE url_id = @urlId`,
  );

  let updated = 0;
  let skipped = 0;
  let stoppedEarly = null;

  for (const row of rows) {
    if (isFresh(row.fetchedAt, config.psi.cacheTtlHours)) {
      skipped++;
      continue;
    }
    try {
      const metrics = await fetchPsi(row.url, { strategy: config.psi.strategy });
      update.run({ ...metrics, urlId: row.urlId, fetchedAt: new Date().toISOString() });
      updated++;
    } catch (err) {
      logger.warn({ url: row.url, err: err.message }, 'PageSpeed enrichment failed for URL');
      if (err.retryAfterMs) {
        stoppedEarly = err.message;
        break;
      }
    }
  }

  return { requested: rows.length, updated, skipped, stoppedEarly };
}

export function psiForUrl(urlId) {
  const row = getDb()
    .prepare('SELECT psi_lcp_ms, psi_cls, psi_inp_ms, psi_perf_score, psi_fetched_at FROM url_results WHERE url_id = ?')
    .get(urlId);
  if (!row?.psi_fetched_at) return null;
  return {
    lcpMs: row.psi_lcp_ms,
    cls: row.psi_cls,
    inpMs: row.psi_inp_ms,
    performanceScore: row.psi_perf_score,
    fetchedAt: row.psi_fetched_at,
  };
}
