import * as cheerio from 'cheerio';

/**
 * Counting nav and footer text as content is the fastest way to break this tool:
 * a client-rendered page that ships its chrome in the HTML shell would look like
 * it has content when the raw HTML has none. Stripped selectors are semantic
 * elements and ARIA landmarks plus a short list of unambiguous class/id hooks —
 * deliberately not `.menu` or similar, which are real content on some sites.
 */
export const CHROME_SELECTORS = [
  'script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'object', 'embed',
  'nav', 'header', 'footer', 'aside',
  '[role="navigation"]', '[role="banner"]', '[role="contentinfo"]', '[role="complementary"]', '[role="search"]',
  '[aria-hidden="true"]', '[hidden]',
  '.navbar', '.nav', '.site-header', '.site-footer', '.breadcrumb', '.breadcrumbs',
  '.skip-link', '.cookie-banner', '.cookie-consent',
  '#header', '#footer', '#nav',
];

/** Elements whose boundaries imply whitespace — without this `<p>a</p><p>b</p>` reads as "ab". */
const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'br', 'caption', 'dd', 'details', 'div', 'dl', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr',
  'html', 'legend', 'li', 'main', 'nav', 'ol', 'option', 'p', 'pre', 'section', 'summary', 'table', 'tbody',
  'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
]);

const PARAGRAPH_TAGS = ['p', 'li', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'td', 'dd', 'figcaption'];

// Hiragana/katakana, CJK ideographs (incl. ext-A) and hangul syllables are
// counted per character — whitespace splitting reports 1 word for a whole page.
const CJK_RE = /[぀-ヿ㐀-䶿一-鿿가-힯]/g;

export function normalizeWhitespace(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function collectText(nodes, out) {
  for (const node of nodes ?? []) {
    if (node.type === 'text') {
      out.push(node.data);
      continue;
    }
    if (node.type !== 'tag') continue;
    const isBlock = BLOCK_TAGS.has(node.name);
    if (isBlock) out.push(' ');
    collectText(node.children, out);
    if (isBlock) out.push(' ');
  }
}

export function stripChrome($) {
  $(CHROME_SELECTORS.join(',')).remove();
  return $;
}

/**
 * The share of the page's text `<main>` must hold to be trusted as the content.
 *
 * Plenty of sites wrap only a hero or a single panel in `<main>` and leave the
 * rest of the article in sibling sections. Scoping to it unconditionally then
 * reports a fraction of the real word count — a 3,000-word page measured at 213
 * — and every downstream check reads that as thin content.
 */
const MAIN_MIN_SHARE = 0.5;

/** `<main>` when it genuinely holds the content, otherwise the whole body. */
function contentScope($) {
  const body = $('body').length ? $('body') : $.root();

  for (const selector of ['main', '[role="main"]']) {
    const node = $(selector).first();
    if (!node.length) continue;

    const bodyLength = normalizeWhitespace(body.text()).length;
    if (!bodyLength) return node;
    // Trust it only when most of the page's text is actually inside it.
    return normalizeWhitespace(node.text()).length / bodyLength >= MAIN_MIN_SHARE ? node : body;
  }
  return body;
}

export function loadHtml(html) {
  return cheerio.load(String(html ?? ''));
}

/**
 * Readable body text with chrome removed. Raw HTML and rendered DOM must both go
 * through this exact function or the parity ratio compares two different things.
 */
export function readableText(html) {
  if (!html) return '';
  const $ = loadHtml(html);
  stripChrome($);
  const out = [];
  collectText(contentScope($).toArray(), out);
  return normalizeWhitespace(out.join(''));
}

export function wordCount(text) {
  const normalized = normalizeWhitespace(text);
  if (!normalized) return 0;
  const cjkChars = normalized.match(CJK_RE)?.length ?? 0;
  const words = normalized
    .replace(CJK_RE, ' ')
    .split(/\s+/)
    .filter(token => /[\p{L}\p{N}]/u.test(token)).length;
  return words + cjkChars;
}

export function wordCountOfHtml(html) {
  return wordCount(readableText(html));
}

/**
 * Text, word count and paragraphs from an already-parsed document. Strips chrome
 * in place, so call it after any structural extraction that needs nav or footer
 * links — internal-link discovery legitimately counts them.
 */
export function extractReadable($) {
  stripChrome($);
  const out = [];
  collectText(contentScope($).toArray(), out);
  const text = normalizeWhitespace(out.join(''));
  return { text, wordCount: wordCount(text), paragraphs: paragraphsFrom($) };
}

/** Block-level chunks of readable text, longest first — feeds `content.mainInRaw`. */
export function paragraphs(html, options) {
  if (!html) return [];
  const $ = loadHtml(html);
  stripChrome($);
  return paragraphsFrom($, options);
}

export function paragraphsFrom($, { minWords = 8 } = {}) {
  const scope = contentScope($);
  const found = [];
  scope.find(PARAGRAPH_TAGS.join(',')).each((_, el) => {
    const out = [];
    collectText([el], out);
    const text = normalizeWhitespace(out.join(''));
    const words = wordCount(text);
    if (words >= minWords) found.push({ text, words });
  });
  return found.sort((a, b) => b.words - a.words);
}

/** Loose containment test tolerant of whitespace and case differences. */
export function containsText(haystack, needle) {
  if (!needle) return false;
  const h = normalizeWhitespace(haystack).toLowerCase();
  const n = normalizeWhitespace(needle).toLowerCase();
  if (!h || !n) return false;
  if (h.includes(n)) return true;
  // Long paragraphs get reflowed or truncated; a distinctive opening run is enough.
  const probe = n.split(' ').slice(0, 12).join(' ');
  return probe.length >= 20 && h.includes(probe);
}

export function truncate(text, max = 300) {
  const normalized = normalizeWhitespace(text);
  return normalized.length <= max ? normalized : `${normalized.slice(0, max - 1)}…`;
}
