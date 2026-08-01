import { gunzipSync } from 'node:zlib';
import { XMLParser } from 'fast-xml-parser';
import { rawFetch } from './rawFetch.js';
import { getConfig } from '../config.js';
import { normalize, resolveUrl } from '../util/url.js';
import { getProfile } from '../bots/registry.js';
import { logger } from '../util/logger.js';

const WELL_KNOWN_PATHS = ['/sitemap.xml', '/sitemap_index.xml', '/sitemap.xml.gz'];

const parser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  trimValues: true,
  parseTagValue: false,
});

const asArray = value => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]);

function looksGzipped(url, headers, buffer) {
  if (/\.gz(\?|$)/i.test(url)) return true;
  if (/gzip|x-gzip/i.test(headers?.['content-type'] ?? '')) return true;
  return buffer?.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;
}

/** Sitemaps are commonly published as `.xml.gz`, which is a gzip payload rather than a transfer encoding. */
function sitemapText({ finalUrl, headers, buffer }) {
  if (!looksGzipped(finalUrl, headers, buffer)) return buffer.toString('utf8');
  try {
    return gunzipSync(buffer).toString('utf8');
  } catch (err) {
    logger.warn({ url: finalUrl, err: err.message }, 'gzipped sitemap could not be inflated');
    return '';
  }
}

/** Returns `{ kind, locs }` — `kind` is `index`, `urlset` or `unknown`. */
export function parseSitemapXml(xml) {
  if (!xml || !xml.trim().startsWith('<')) return { kind: 'unknown', locs: [] };
  let doc;
  try {
    doc = parser.parse(xml);
  } catch (err) {
    logger.warn({ err: err.message }, 'sitemap XML parse failed');
    return { kind: 'unknown', locs: [] };
  }

  if (doc.sitemapindex) {
    const locs = asArray(doc.sitemapindex.sitemap)
      .map(entry => (typeof entry === 'string' ? entry : entry?.loc))
      .filter(Boolean)
      .map(String);
    return { kind: 'index', locs };
  }
  if (doc.urlset) {
    const locs = asArray(doc.urlset.url)
      .map(entry => (typeof entry === 'string' ? entry : entry?.loc))
      .filter(Boolean)
      .map(String);
    return { kind: 'urlset', locs };
  }
  return { kind: 'unknown', locs: [] };
}

/**
 * Discovers and expands sitemaps for one origin. A missing sitemap is a finding,
 * not an error — callers get an empty list plus a warning and carry on.
 */
export async function discoverSitemaps({
  origin,
  robots = null,
  limiter = null,
  signal = null,
  config = getConfig(),
  maxUrls = config.sitemap.maxUrls,
  maxDepth = config.sitemap.maxDepth,
} = {}) {
  const userAgent = getProfile('googlebot-smartphone').uaString;
  const warnings = [];
  const seenSitemaps = new Set();
  const urls = new Set();
  const fetched = [];

  const declared = (robots?.sitemaps ?? []).map(href => resolveUrl(href, origin)).filter(Boolean);
  const queue = [
    ...declared.map(url => ({ url, depth: 0, declared: true })),
    ...WELL_KNOWN_PATHS.map(path => ({ url: `${origin}${path}`, depth: 0, declared: false })),
  ];

  let truncated = false;

  while (queue.length) {
    const { url, depth, declared: isDeclared } = queue.shift();
    if (seenSitemaps.has(url)) continue;
    seenSitemaps.add(url);

    const result = await rawFetch(url, {
      userAgent,
      accept: 'application/xml,text/xml,*/*;q=0.8',
      binary: true,
      limiter,
      signal,
      timeoutMs: config.engine.fetchTimeoutMs,
    });

    if (result.error || result.status !== 200) {
      // Only complain about sitemaps robots.txt actually promised; probing the
      // well-known paths and missing is normal.
      if (isDeclared) {
        warnings.push(`declared sitemap unreachable: ${url} (${result.error?.code ?? result.status})`);
      }
      continue;
    }

    const { kind, locs } = parseSitemapXml(sitemapText(result));
    fetched.push({ url, kind, entries: locs.length });

    if (kind === 'index') {
      if (depth >= maxDepth) {
        warnings.push(`sitemap index depth limit reached at ${url}`);
        continue;
      }
      for (const loc of locs) {
        const child = resolveUrl(loc, url);
        if (child) queue.push({ url: child, depth: depth + 1, declared: true });
      }
      continue;
    }

    if (kind === 'unknown') {
      warnings.push(`unrecognised sitemap format: ${url}`);
      continue;
    }

    for (const loc of locs) {
      if (urls.size >= maxUrls) {
        truncated = true;
        break;
      }
      try {
        urls.add(normalize(loc));
      } catch {
        // A malformed <loc> is the site's problem, not a reason to abandon the file.
      }
    }
    if (truncated) {
      warnings.push(`sitemap URL cap of ${maxUrls} reached`);
      break;
    }
  }

  return {
    sitemaps: fetched.map(f => f.url),
    detail: fetched,
    urls: [...urls],
    count: urls.size,
    truncated,
    warnings,
  };
}

/** Membership set for `index.inSitemap`, keyed on the normalised URL. */
export function sitemapMembership(urls) {
  return new Set(urls);
}
