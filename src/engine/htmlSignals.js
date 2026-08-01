import { normalizeWhitespace, truncate } from '../util/text.js';
import { resolveUrl, isSameOrigin } from '../util/url.js';

/**
 * The second layer of HTML extraction: everything the advisory checks need that
 * the core facts do not.
 *
 * These are kept apart from `extractFacts` on purpose. The core facts feed the
 * 0–100 score and the raw-vs-rendered parity diff, and that set has to stay
 * small and stable. These signals feed zero-point checks only, so they can grow
 * freely without changing what a score means.
 */

/**
 * Metadata that only works inside <head>. A parser closes the head at the first
 * body element, so anything after that point is reparented into the body — and
 * the tag then has no effect while still looking correct in the source file.
 *
 * The stray element itself is never visible here, because the parser has already
 * moved it by the time this runs. Finding the *consequence* is both possible and
 * more useful: these selectors sitting in <body> is the symptom that matters.
 */
const HEAD_ONLY_IN_BODY = [
  ['canonical', 'body link[rel~="canonical" i]'],
  ['robots meta', 'body meta[name="robots" i]'],
  ['hreflang', 'body link[rel~="alternate" i][hreflang]'],
  ['title', 'body title'],
  ['meta description', 'body meta[name="description" i]'],
  ['Open Graph', 'body meta[property^="og:" i]'],
];

const DEPRECATED_TAGS = ['center', 'font', 'marquee', 'blink', 'big', 'strike', 'tt', 'frame', 'frameset', 'applet', 'acronym'];

/** Anchor text that tells a crawler — and a screen reader — nothing about the target. */
const GENERIC_ANCHORS = new Set([
  'click here', 'here', 'read more', 'more', 'learn more', 'link', 'this', 'this page',
  'continue', 'continue reading', 'go', 'download', 'view', 'see more', 'details', 'info',
]);

const LEGACY_IMAGE_FORMATS = new Set(['jpg', 'jpeg', 'png', 'gif', 'bmp']);

const PLACEHOLDER_PATTERNS = [
  /lorem ipsum/i,
  /dolor sit amet/i,
  /\blipsum\b/i,
  /insert (?:your )?(?:text|content) here/i,
  /\bTODO\b:/,
  /coming soon\.{0,3}$/i,
];

function headSignals($) {
  const orphaned = HEAD_ONLY_IN_BODY.filter(([, selector]) => $(selector).length > 0).map(([label]) => label);

  return {
    orphanedMeta: orphaned,
    titleCount: $('head title').length || $('title').length,
    canonicalCount: $('link[rel~="canonical" i]').length,
    descriptionCount: $('meta[name="description" i]').length,
    viewportCount: $('meta[name="viewport" i]').length,
    charsetCount: $('meta[charset]').length,
    robotsMetaCount: $('meta[name="robots" i]').length,
    baseHref: $('base[href]').first().attr('href') ?? null,
    metaRefresh: $('meta[http-equiv="refresh" i]').first().attr('content') ?? null,
    hasFavicon: $('link[rel~="icon" i], link[rel="shortcut icon" i]').length > 0,
    preconnects: $('link[rel~="preconnect" i], link[rel~="dns-prefetch" i]').length,
    prev: $('link[rel~="prev" i]').first().attr('href') ?? null,
    next: $('link[rel~="next" i]').first().attr('href') ?? null,
    amphtml: $('link[rel~="amphtml" i]').first().attr('href') ?? null,
    mobileAlternate: $('link[rel~="alternate" i][media]').first().attr('href') ?? null,
  };
}

function duplicateIds($) {
  const seen = new Set();
  const duplicates = new Set();
  $('[id]').each((_, node) => {
    const id = $(node).attr('id');
    if (!id) return;
    if (seen.has(id)) duplicates.add(id);
    else seen.add(id);
  });
  return [...duplicates].slice(0, 20);
}

function anchorSignals($, baseUrl) {
  const signals = {
    empty: 0,
    emptySamples: [],
    generic: 0,
    genericSamples: [],
    internalNofollow: 0,
    blankUnsafe: 0,
    blankUnsafeSamples: [],
    protocolRelative: 0,
    insecureInternal: 0,
  };
  const httpsPage = String(baseUrl).startsWith('https:');

  $('a[href]').each((_, node) => {
    const anchor = $(node);
    const href = (anchor.attr('href') ?? '').trim();
    if (!href || /^(#|javascript:|mailto:|tel:|data:)/i.test(href)) return;

    if (href.startsWith('//')) signals.protocolRelative++;
    if (httpsPage && /^http:\/\//i.test(href)) {
      const resolved = resolveUrl(href, baseUrl);
      if (resolved && isSameOrigin(resolved.replace(/^http:/, 'https:'), baseUrl)) signals.insecureInternal++;
    }

    const rel = (anchor.attr('rel') ?? '').toLowerCase();
    // An image link carries its meaning in the alt text, so it is not "empty".
    const text = normalizeWhitespace(anchor.text());
    const alt = normalizeWhitespace(anchor.find('img[alt]').attr('alt') ?? '');
    const label = text || alt || normalizeWhitespace(anchor.attr('aria-label') ?? '') || normalizeWhitespace(anchor.attr('title') ?? '');

    if (!label) {
      signals.empty++;
      if (signals.emptySamples.length < 5) signals.emptySamples.push(truncate(href, 100));
    } else if (GENERIC_ANCHORS.has(label.toLowerCase().replace(/[.!→>\s]+$/, ''))) {
      signals.generic++;
      if (signals.genericSamples.length < 5) signals.genericSamples.push(label);
    }

    if (anchor.attr('target') === '_blank' && !/\bno(opener|referrer)\b/.test(rel)) {
      signals.blankUnsafe++;
      if (signals.blankUnsafeSamples.length < 5) signals.blankUnsafeSamples.push(truncate(href, 100));
    }

    const resolved = resolveUrl(href, baseUrl);
    if (resolved && isSameOrigin(resolved, baseUrl) && /\bnofollow\b/.test(rel)) signals.internalNofollow++;
  });

  return signals;
}

function imageSignals($, baseUrl) {
  const signals = {
    total: 0,
    missingDimensions: 0,
    lazy: 0,
    withSrcset: 0,
    legacyFormat: 0,
    altTooLong: 0,
    decorative: 0,
    sources: [],
  };

  $('img').each((_, node) => {
    const img = $(node);
    signals.total++;

    const width = img.attr('width');
    const height = img.attr('height');
    const style = img.attr('style') ?? '';
    const styled = /(^|;)\s*(width|aspect-ratio)\s*:/i.test(style);
    if ((!width || !height) && !styled) signals.missingDimensions++;

    if ((img.attr('loading') ?? '').toLowerCase() === 'lazy') signals.lazy++;
    if (img.attr('srcset')) signals.withSrcset++;

    const alt = img.attr('alt');
    if (alt !== undefined && normalizeWhitespace(alt) === '') signals.decorative++;
    if (alt && alt.length > 125) signals.altTooLong++;

    const src = img.attr('src') ?? '';
    const extension = extensionOf(src);
    if (extension && LEGACY_IMAGE_FORMATS.has(extension)) {
      // A <picture> wrapper means a modern format is offered and this is the fallback.
      if (!img.parent().is('picture')) signals.legacyFormat++;
    }
    const resolved = src ? resolveUrl(src, baseUrl) : null;
    if (resolved && signals.sources.length < 200) signals.sources.push(resolved);
  });

  return signals;
}

function extensionOf(src) {
  const match = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(String(src).split('?')[0]);
  return match ? match[1].toLowerCase() : null;
}

function formSignals($, baseUrl) {
  let total = 0;
  let insecureAction = 0;
  const httpsPage = String(baseUrl).startsWith('https:');

  $('form').each((_, node) => {
    total++;
    const action = $(node).attr('action') ?? '';
    if (httpsPage && /^http:\/\//i.test(action)) insecureAction++;
  });
  return { total, insecureAction };
}

/**
 * Structured-data blocks with their properties, not just their types. Google's
 * rich-result eligibility turns on required properties being present, so the
 * type alone cannot tell you whether the markup does anything.
 */
function schemaSignals($) {
  const blocks = [];
  $('script[type="application/ld+json"]').each((_, node) => {
    let parsed;
    try {
      parsed = JSON.parse($(node).contents().text());
    } catch {
      return;
    }
    for (const entry of flattenGraph(parsed)) {
      const type = entry['@type'];
      const types = Array.isArray(type) ? type : type ? [type] : [];
      if (!types.length) continue;
      blocks.push({
        types: types.map(String),
        properties: Object.keys(entry).filter(key => !key.startsWith('@')),
        emptyProperties: Object.entries(entry)
          .filter(([key, value]) => !key.startsWith('@') && isEmptyValue(value))
          .map(([key]) => key),
        url: typeof entry.url === 'string' ? entry.url : null,
      });
    }
  });

  return {
    blocks,
    microdata: $('[itemscope]').length,
    rdfa: $('[typeof][vocab], [property][typeof]').length,
  };
}

/** `@graph` and nested arrays are both normal ways to ship several entities. */
function flattenGraph(node, depth = 0) {
  if (depth > 4 || node === null || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(entry => flattenGraph(entry, depth + 1));
  const nested = Array.isArray(node['@graph']) ? node['@graph'].flatMap(entry => flattenGraph(entry, depth + 1)) : [];
  return node['@type'] ? [node, ...nested] : nested;
}

function isEmptyValue(value) {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return normalizeWhitespace(value) === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/**
 * Everything the advisory layer reads beyond the core facts.
 *
 * Must run before `extractReadable`, which strips script, nav and footer nodes
 * out of the document in place — every signal here reads the intact DOM.
 */
export function extractSignals($, { baseUrl }) {
  return {
    head: headSignals($),
    duplicateIds: duplicateIds($),
    // extractFacts drops empty headings from its lists, so the only place an
    // empty <h2> can be counted is here, against the DOM itself.
    emptyHeadings: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']
      .filter(tag => $(tag).toArray().some(node => normalizeWhitespace($(node).text()) === '')),
    deprecatedTags: DEPRECATED_TAGS.filter(tag => $(tag).length > 0),
    inlineStyles: $('[style]').length,
    inlineScripts: $('script:not([src])').length,
    iframes: $('iframe').length,
    forms: formSignals($, baseUrl),
    anchors: anchorSignals($, baseUrl),
    images: imageSignals($, baseUrl),
    schema: schemaSignals($),
    metaKeywords: $('meta[name="keywords" i]').first().attr('content') ?? null,
    generator: $('meta[name="generator" i]').first().attr('content') ?? null,
  };
}

/** Run against readable text, which only exists after chrome stripping. */
export function findPlaceholderText(text) {
  for (const pattern of PLACEHOLDER_PATTERNS) {
    const match = pattern.exec(text ?? '');
    if (match) return truncate(match[0], 80);
  }
  return null;
}

export { GENERIC_ANCHORS, DEPRECATED_TAGS };
