#!/usr/bin/env node
import { getConfig } from '../../src/config.js';
import { discoverSitemaps } from '../../src/engine/sitemap.js';
import { createRobotsCache } from '../../src/engine/robots.js';
import { createRateLimiter } from '../../src/engine/rateLimiter.js';
import { parseUrl } from '../../src/util/url.js';

/**
 * Prints a site's sitemap URLs, one per line, for the CI workflow to feed into
 * a scan.
 *
 * Separate from the CLI because it writes only URLs to stdout — anything else
 * would end up in the file the workflow builds. Diagnostics go to stderr, where
 * the run log picks them up.
 */
const [, , target, cap] = process.argv;

if (!target) {
  process.stderr.write('usage: collect-sitemap.js <url> [maxUrls]\n');
  process.exit(1);
}

const limit = Math.max(1, Number(cap) || 100);
const config = getConfig();

let origin;
try {
  origin = parseUrl(target).origin;
} catch (err) {
  process.stderr.write(`Could not parse "${target}": ${err.reason ?? err.message}\n`);
  process.exit(1);
}

const limiter = createRateLimiter({ perDomainRps: config.engine.perDomainRps });
const robots = await createRobotsCache({ limiter, config }).get(origin);
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), config.sitemap.discoverTimeoutMs);

let found = [];
try {
  const result = await discoverSitemaps({ origin, robots, limiter, signal: controller.signal, config });
  found = result.urls ?? [];
  for (const warning of result.warnings ?? []) process.stderr.write(`warning: ${warning}\n`);
} catch (err) {
  process.stderr.write(`Sitemap discovery failed: ${err.message}\n`);
} finally {
  clearTimeout(timer);
}

if (!found.length) {
  // Falling back to the single URL beats failing the run: a site with no
  // sitemap is a finding, not a reason to produce no audit at all.
  process.stderr.write('No sitemap URLs found — auditing the supplied URL only.\n');
  process.stdout.write(`${target}\n`);
  process.exit(0);
}

// Truncation is stated rather than silent, so a partial audit is never read as
// a complete one.
if (found.length > limit) {
  process.stderr.write(`Sitemap has ${found.length} URLs; auditing the first ${limit}.\n`);
}
process.stdout.write(`${found.slice(0, limit).join('\n')}\n`);
