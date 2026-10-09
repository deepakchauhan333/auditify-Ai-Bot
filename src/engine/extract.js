import { loadHtml, extractReadable, normalizeWhitespace, truncate } from '../util/text.js';
import { extractSignals, findPlaceholderText } from './htmlSignals.js';
import { readability } from '../util/readability.js';
import { sketch } from '../util/nearDuplicate.js';
import { resolveUrl, isSameOrigin, isSameSite, isThirdParty, normalize } from '../util/url.js';

const HEADING_TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];

/** Directives that matter, drawn from `robots` plus the Google-specific override. */
const ROBOTS_META_NAMES = ['robots', 'googlebot', 'googlebot-news', 'bingbot'];

function metaContent($, name) {
  const node = $(`meta[name="${name}" i]`).first();
  const content = node.attr('content');
  return content === undefined ? null : normalizeWhitespace(content);
}

function propertyContent($, property) {
  const node = $(`meta[property="${property}" i]`).first();
  const content = node.attr('content');
  return content === undefined ? null : normalizeWhitespace(content);
}

function extractHeadings($) {
  const headings = {};
  for (const tag of HEADING_TAGS) {
    headings[tag] = $(tag)
      .map((_, el) => normalizeWhitespace($(el).text()))
      .get()
      .filter(Boolean);
  }
  return headings;
}

function extractJsonLd($) {
  return $('script[type="application/ld+json"]')
    .map((_, el) => {
      const raw = $(el).contents().text();
      try {
        const parsed = JSON.parse(raw);
        const nodes = Array.isArray(parsed) ? parsed : [parsed];
        const types = nodes.flatMap(node => {
          const type = node?.['@type'];
          return Array.isArray(type) ? type : type ? [type] : [];
        });
        return { valid: true, types, hasType: types.length > 0, bytes: raw.length };
      } catch (err) {
        return { valid: false, types: [], hasType: false, bytes: raw.length, error: err.message };
      }
    })
    .get();
}

/**
 * Anchor text and rel are captured per link, not just counted: the internal link
 * graph is what orphan-page, crawl-depth and internal-link-score analysis is
 * built from, and anchor text is a ranking signal in its own right.
 */
function extractLinks($, baseUrl, { includeSubdomains = false } = {}) {
  const internal = new Map();
  const external = new Set();
  let total = 0;
  let nofollow = 0;

  $('a[href]').each((_, node) => {
    const anchorEl = $(node);
    const href = anchorEl.attr('href');
    if (!href || /^(#|javascript:|mailto:|tel:|data:)/i.test(href.trim())) return;
    const resolved = resolveUrl(href, baseUrl);
    if (!resolved) return;

    total++;
    const rel = anchorEl.attr('rel') ?? '';
    const isNofollow = /\bnofollow\b/i.test(rel);
    if (isNofollow) nofollow++;

    // With subdomains in scope, blog.example.com is part of example.com's site:
    // its links feed the graph and the crawl instead of the outbound checker.
    const internalLink = includeSubdomains ? isSameSite(resolved, baseUrl) : isSameOrigin(resolved, baseUrl);
    if (!internalLink) {
      external.add(resolved);
      return;
    }
    // Fragment-only differences point at the same page.
    const target = normalizeTarget(resolved);
    if (!internal.has(target)) {
      internal.set(target, { url: target, anchor: truncate(anchorEl.text(), 120) || null, nofollow: isNofollow });
    }
  });

  return {
    total,
    nofollow,
    internal: [...internal.values()],
    sameOrigin: [...internal.keys()],
    sameOriginCount: internal.size,
    external: [...external],
    externalCount: external.size,
  };
}

function normalizeTarget(url) {
  try {
    return normalize(url);
  } catch {
    return url;
  }
}

function extractImages($) {
  let total = 0;
  let missingAlt = 0;
  $('img').each((_, el) => {
    total++;
    const alt = $(el).attr('alt');
    if (alt === undefined || normalizeWhitespace(alt) === '') missingAlt++;
  });
  return { total, missingAlt };
}

function extractHreflang($, baseUrl) {
  return $('link[rel~="alternate" i][hreflang]')
    .map((_, el) => ({
      lang: normalizeWhitespace($(el).attr('hreflang')),
      href: resolveUrl($(el).attr('href') ?? '', baseUrl),
    }))
    .get()
    .filter(entry => entry.lang && entry.href);
}

/** HTTPS pages loading HTTP subresources — the browser blocks them and the render breaks. */
function findMixedContent($, baseUrl) {
  if (!String(baseUrl).startsWith('https:')) return [];
  const found = new Set();
  $('[src], [href]').each((_, el) => {
    const node = $(el);
    const value = node.attr('src') ?? node.attr('href') ?? '';
    if (/^http:\/\//i.test(value) && el.name !== 'a') found.add(value);
  });
  return [...found];
}

/**
 * HTML → facts. The same function runs over raw HTML and the rendered DOM, which
 * is what makes the parity diff a like-for-like comparison.
 */
export function extractFacts(html, { baseUrl, includeSubdomains = false }) {
  const $ = loadHtml(html ?? '');

  const canonicalHref = $('link[rel~="canonical" i]').first().attr('href');
  const robotsDirectives = ROBOTS_META_NAMES.map(name => metaContent($, name)).filter(Boolean);
  const headings = extractHeadings($);
  const jsonld = extractJsonLd($);

  const facts = {
    title: normalizeWhitespace($('title').first().text()) || null,
    metaDescription: metaContent($, 'description'),
    // Display string only, so repeats read once; metaRobotsList keeps every tag for MULTIPLE_ROBOTS_META.
    metaRobots: robotsDirectives.length ? [...new Set(robotsDirectives)].join(', ') : null,
    metaRobotsList: robotsDirectives,
    canonical: canonicalHref ? resolveUrl(canonicalHref, baseUrl) : null,
    canonicalRaw: canonicalHref ?? null,
    hreflang: extractHreflang($, baseUrl),
    headings,
    h1: headings.h1[0] ?? null,
    h1Count: headings.h1.length,
    jsonld,
    links: extractLinks($, baseUrl, { includeSubdomains }),
    images: extractImages($),
    og: {
      title: propertyContent($, 'og:title'),
      description: propertyContent($, 'og:description'),
      image: propertyContent($, 'og:image'),
      url: propertyContent($, 'og:url'),
      type: propertyContent($, 'og:type'),
    },
    twitter: {
      card: metaContent($, 'twitter:card'),
      title: metaContent($, 'twitter:title'),
      image: metaContent($, 'twitter:image'),
    },
    mixedContent: findMixedContent($, baseUrl),
    hasNoscript: $('noscript').length > 0,
    scriptCount: $('script[src]').length,
    stylesheetCount: $('link[rel~="stylesheet" i]').length,

    // Signals for the advisory layer — cheap to read here, and every one of them
    // is something a developer can act on.
    lang: normalizeWhitespace($('html').attr('lang') ?? '') || null,
    viewport: metaContent($, 'viewport'),
    charset: $('meta[charset]').attr('charset') ?? null,
    htmlBytes: (html ?? '').length,
    // Scripts in <head> without defer/async hold up the parser, and Googlebot's
    // renderer has a finite budget like any browser.
    renderBlockingScripts: $('head script[src]').filter((_, el) => {
      const node = $(el);
      return node.attr('defer') === undefined && node.attr('async') === undefined
        && (node.attr('type') ?? '').toLowerCase() !== 'module';
    }).length,
    jsonldTypes: [...new Set(jsonld.flatMap(block => block.types))],
  };

  // Signals first: extractReadable strips script, nav and footer nodes out of
  // the document in place, and half of these signals live in exactly those nodes.
  facts.signals = extractSignals($, { baseUrl });

  // Chrome stripping happens last so link and image counts still see nav and
  // footer — AI crawlers genuinely discover pages through those links.
  const readable = extractReadable($);
  facts.text = readable.text;
  facts.wordCount = readable.wordCount;
  facts.paragraphs = readable.paragraphs;
  facts.textSample = truncate(readable.text, 400);
  // Links that survive chrome stripping. The soft-404 signature is "no
  // same-origin links other than nav", so it needs this count, not the total.
  facts.contentLinks = extractLinks($, baseUrl, { includeSubdomains });

  // Placeholder text is the one signal that needs the stripped text — a "coming
  // soon" in a footer is boilerplate, in the body it is an unfinished page.
  facts.signals.placeholderText = findPlaceholderText(readable.text);
  facts.readability = readability(readable.text);
  facts.contentSketch = sketch(readable.text);
  return facts;
}

export function hasNoindex(metaRobots, xRobotsTag) {
  return /\bnoindex\b/i.test(`${metaRobots ?? ''} ${xRobotsTag ?? ''}`);
}

export function hasNofollow(metaRobots, xRobotsTag) {
  return /\bnofollow\b/i.test(`${metaRobots ?? ''} ${xRobotsTag ?? ''}`);
}

/** self · other-host · cross-domain · missing · malformed */
export function canonicalState(canonical, pageUrl) {
  if (!canonical) return 'missing';
  let resolved;
  try {
    resolved = new URL(canonical);
  } catch {
    return 'malformed';
  }
  if (isSameOrigin(resolved.href, pageUrl)) {
    const a = new URL(pageUrl);
    const same = a.pathname === resolved.pathname && a.search === resolved.search;
    return same ? 'self' : 'other';
  }
  return isThirdParty(resolved.href, pageUrl) ? 'cross-domain' : 'other';
}
