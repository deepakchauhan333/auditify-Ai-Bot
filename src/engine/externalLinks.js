import { rawFetch } from './rawFetch.js';
import { getConfig } from '../config.js';
import { logger } from '../util/logger.js';
import { getProfile } from '../bots/registry.js';
import { externalLinkTargets, writeExternalLinkResults } from '../db/queries/links.js';

/**
 * Checks the outbound links a scan collected.
 *
 * This is the one part of the audit that touches hosts the user does not own,
 * so it is deliberately conservative: HEAD before GET, one request per distinct
 * URL across the whole scan, a hard cap on how many are checked, low
 * concurrency, and the transparent user agent rather than a bot identity. A
 * broken-link check is not a reason to hammer someone else's server.
 *
 * It runs after the crawl rather than during it, because the same external URL
 * is typically linked from hundreds of pages and checking it once is the whole
 * point.
 */
const TRANSPARENT_UA = 'RillexBotVision/1.0 (+https://github.com/rillex/bot-vision)';

export async function checkExternalLinks(scanId, { config = getConfig(), signal = null } = {}) {
  const settings = config.externalLinks ?? {};
  if (settings.enabled === false) return { checked: 0, broken: 0, redirected: 0, skipped: 0 };

  const cap = settings.maxPerScan ?? 2000;
  const targets = externalLinkTargets(scanId, { limit: cap + 1 });
  // Report the truncation rather than letting a partial check read as complete.
  const skipped = Math.max(0, targets.length - cap);
  const queue = targets.slice(0, cap);

  if (!queue.length) return { checked: 0, broken: 0, redirected: 0, skipped: 0 };

  const results = [];
  const concurrency = Math.max(1, Math.min(settings.concurrency ?? 4, 8));
  let cursor = 0;

  async function worker() {
    while (cursor < queue.length) {
      if (signal?.aborted) return;
      const target = queue[cursor++];
      results.push(await checkOne(target, settings, signal));
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));

  const broken = results.filter(result => result.broken).length;
  const redirected = results.filter(result => result.redirected).length;
  writeExternalLinkResults(scanId, results);

  logger.info(
    { scanId, checked: results.length, broken, redirected, skipped },
    'external links checked',
  );
  return { checked: results.length, broken, redirected, skipped };
}

async function checkOne(target, settings, signal) {
  const base = { url: target.url, status: null, error: null, broken: false, redirected: false, finalUrl: null };

  let response;
  try {
    response = await rawFetch(target.url, {
      method: 'HEAD',
      userAgent: TRANSPARENT_UA,
      timeoutMs: settings.timeoutMs ?? 8000,
      maxBodyBytes: 0,
      signal,
    });
  } catch (err) {
    logger.debug({ url: target.url, err: err.message }, 'external HEAD threw');
    return { ...base, error: 'FETCH_FAILED', broken: true };
  }

  // Plenty of servers answer HEAD with 400, 403 or 405 while serving GET
  // normally. Reporting those as broken links would be wrong, so any HEAD
  // failure is retried once with a byte-limited GET before we call it.
  if (response.status === null || response.status >= 400) {
    try {
      response = await rawFetch(target.url, {
        method: 'GET',
        userAgent: TRANSPARENT_UA,
        timeoutMs: settings.timeoutMs ?? 8000,
        maxBodyBytes: 2048,
        signal,
      });
    } catch (err) {
      logger.debug({ url: target.url, err: err.message }, 'external GET threw');
      return { ...base, error: 'FETCH_FAILED', broken: true };
    }
  }

  const status = response.status ?? null;
  return {
    url: target.url,
    status,
    error: response.error?.code ?? null,
    broken: status === null || status >= 400,
    redirected: (response.hops ?? 0) > 0,
    finalUrl: response.finalUrl ?? null,
  };
}
