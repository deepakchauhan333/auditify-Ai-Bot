import { createScope, SKIP_REASONS } from './crawlScope.js';
import { evaluateForBot } from './robots.js';
import * as urlQueries from '../db/queries/urls.js';
import { logger } from '../util/logger.js';

/**
 * The link-following crawl frontier: decides which discovered links get queued.
 *
 * A link is followed only when it is in scope (crawlScope.js), allowed by
 * robots.txt for Googlebot — the identity the page-level crawl runs as — and
 * the discovery cap has room. Everything left out is counted by reason, so a
 * report can say "412 URLs not crawled: blocked by robots.txt" instead of
 * leaving a section of the site silently missing.
 *
 * State lives in the database (`urls.discovery_depth`, `found_on_url_id`), so a
 * resumed crawl continues at the right depth instead of restarting at zero.
 */

const ROBOTS_IDENTITY = { robotsToken: 'Googlebot', fallbackTokens: [] };
const SKIP_SAMPLE_SIZE = 20;

export const SPIDER_SKIPS = Object.freeze({ ...SKIP_REASONS, ROBOTS: 'robots', NOFOLLOW: 'nofollow', LIMIT: 'limit' });

export function createSpider({ scanId, config, robotsCache }) {
  const crawl = config.crawl;
  const seen = new Set();
  const depthOf = new Map();
  const skipped = {};
  const samples = {};
  let discovered = 0;
  let scope = null;

  function skip(reason, url) {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
    samples[reason] ??= [];
    if (samples[reason].length < SKIP_SAMPLE_SIZE) samples[reason].push(url);
  }

  /** Loads every URL already in the scan, so a resume neither re-queues nor re-depths anything. */
  function init() {
    const rows = urlQueries.allUrls(scanId);
    const seeds = [];
    for (const row of rows) {
      seen.add(row.normalized_url);
      depthOf.set(row.id, row.discovery_depth ?? 0);
      if (!row.discovery_depth) seeds.push(row.normalized_url);
    }
    discovered = urlQueries.countDiscovered(scanId);
    if (crawl.followLinks) scope = createScope(crawl, seeds);
  }

  async function robotsAllows(url) {
    if (!crawl.respectRobots) return true;
    try {
      const robots = await robotsCache.get(url);
      return evaluateForBot(robots, url, ROBOTS_IDENTITY).verdict !== 'disallowed';
    } catch (err) {
      // robots.js already treats an unreachable robots.txt as allow-all; this is
      // only a parse or abort failure, and dropping the link is the safe side.
      logger.warn({ url, err: err.message }, 'robots check failed for a discovered URL — not following it');
      return false;
    }
  }

  /** Both caps apply: discoveries per crawl, and URLs per scan including the seeds. */
  function room() {
    return Math.max(0, Math.min(
      crawl.maxDiscovered - discovered,
      config.engine.maxUrlsPerScan - urlQueries.countUrls(scanId),
    ));
  }

  /** Returns the newly queued rows for the links found on `fromUrlId`. */
  async function discover(fromUrlId, links) {
    if (!scope) return [];
    const depth = (depthOf.get(fromUrlId) ?? 0) + 1;
    const accepted = [];

    for (const link of links) {
      if (seen.has(link.url)) continue;
      seen.add(link.url);
      if (link.nofollow && !crawl.followNofollow) { skip(SPIDER_SKIPS.NOFOLLOW, link.url); continue; }
      const verdict = scope.check(link.url, depth);
      if (!verdict.ok) { skip(verdict.reason, link.url); continue; }
      if (!(await robotsAllows(link.url))) { skip(SPIDER_SKIPS.ROBOTS, link.url); continue; }
      accepted.push({ url: link.url, depth, foundOn: fromUrlId });
    }
    if (!accepted.length) return [];

    const available = room();
    for (const entry of accepted.slice(available)) skip(SPIDER_SKIPS.LIMIT, entry.url);
    if (!available) return [];
    const added = urlQueries.addDiscoveredUrls(scanId, accepted.slice(0, available));
    for (const row of added) depthOf.set(row.id, row.discovery_depth);
    discovered += added.length;
    return added;
  }

  function stats() {
    return {
      followLinks: !!crawl.followLinks,
      discovered,
      skipped: { ...skipped },
      skippedTotal: Object.values(skipped).reduce((sum, n) => sum + n, 0),
      samples: structuredClone(samples),
    };
  }

  return { init, discover, stats, depthOf: id => depthOf.get(id) ?? 0 };
}
