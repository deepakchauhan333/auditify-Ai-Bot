import { registrableDomain } from '../util/url.js';

/**
 * Which discovered links a link-following crawl may queue. Pure: the spider asks
 * `check(url, depth)` and gets back either `{ ok: true }` or the reason it was
 * left out, which is counted and shown so a user can see why a section of the
 * site was never reached.
 *
 * robots.txt is not decided here — it needs a network fetch — see spider.js.
 */

export const SKIP_REASONS = Object.freeze({
  OFF_SITE: 'off-site',
  EXCLUDED: 'excluded',
  NOT_INCLUDED: 'not-included',
  FILE_TYPE: 'file-type',
  QUERY_STRING: 'query-string',
  URL_TOO_LONG: 'url-too-long',
  DEPTH_LIMIT: 'depth-limit',
});

export class ScopeError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ScopeError';
    this.code = 'INVALID_VALUE';
    this.details = details;
  }
}

/** Compiles user-supplied patterns once, failing on the first invalid one by name. */
export function compilePatterns(patterns, key) {
  return (patterns ?? []).map(pattern => {
    if (typeof pattern !== 'string' || !pattern.trim()) {
      throw new ScopeError(`${key} entries must be non-empty text`, { key });
    }
    try {
      return new RegExp(pattern, 'i');
    } catch (err) {
      throw new ScopeError(`${key} pattern "${pattern}" is not a valid regular expression: ${err.message}`, { key, pattern });
    }
  });
}

/** Discovered links arrive normalised and absolute, so a parse failure just means "not crawlable". */
function safeParse(url) {
  try {
    return new URL(url);
  } catch (err) {
    if (err instanceof TypeError) return null;
    throw err;
  }
}

function extensionOf(pathname) {
  const match = /\.([a-z0-9]{1,8})$/i.exec(pathname);
  return match ? `.${match[1].toLowerCase()}` : null;
}

/**
 * @param crawl   the `crawl` config section
 * @param seeds   the start URLs; "on site" is defined relative to them
 */
export function createScope(crawl, seeds) {
  const include = compilePatterns(crawl.include, 'crawl.include');
  const exclude = compilePatterns(crawl.exclude, 'crawl.exclude');
  const skipExtensions = new Set((crawl.skipExtensions ?? []).map(ext => ext.toLowerCase()));

  const seedOrigins = new Set();
  const seedSites = new Set();
  for (const seed of seeds) {
    const parsed = safeParse(seed);
    if (!parsed) continue;
    seedOrigins.add(parsed.origin);
    const site = registrableDomain(seed);
    if (site) seedSites.add(site);
  }

  // `sameOriginOnly: false` widens the site to every subdomain of the seed's
  // registrable domain — blog.example.com alongside www.example.com — but never
  // to a different domain.
  const onSite = parsed => (crawl.sameOriginOnly
    ? seedOrigins.has(parsed.origin)
    : seedSites.has(registrableDomain(parsed.href)));

  function check(url, depth) {
    const parsed = safeParse(url);
    if (!parsed || !onSite(parsed)) return { ok: false, reason: SKIP_REASONS.OFF_SITE };
    if (depth > crawl.maxDepth) return { ok: false, reason: SKIP_REASONS.DEPTH_LIMIT };
    if (url.length > crawl.maxUrlLength) return { ok: false, reason: SKIP_REASONS.URL_TOO_LONG };
    if (crawl.ignoreQueryStrings && parsed.search) return { ok: false, reason: SKIP_REASONS.QUERY_STRING };
    if (skipExtensions.has(extensionOf(parsed.pathname))) return { ok: false, reason: SKIP_REASONS.FILE_TYPE };
    // Exclude wins over include, as in every crawler users already know: an
    // include pattern for /blog/ plus an exclude for /blog/tag/ means no tags.
    if (exclude.some(pattern => pattern.test(url))) return { ok: false, reason: SKIP_REASONS.EXCLUDED };
    if (include.length && !include.some(pattern => pattern.test(url))) return { ok: false, reason: SKIP_REASONS.NOT_INCLUDED };
    return { ok: true, reason: null };
  }

  return { check, onSite: url => { const parsed = safeParse(url); return !!parsed && onSite(parsed); } };
}
