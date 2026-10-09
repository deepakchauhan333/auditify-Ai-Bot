/**
 * Pure presentation helpers — no DOM, so they are unit-tested in Node
 * (test/ui-present.test.js) and reused by every screen that shows findings.
 */

/** Average glyph advance of an 11px badge plus its padding and gap, in characters. */
const BADGE_CHROME_CHARS = 3;

/**
 * How many problem badges fit a cell of `budgetChars` characters without one
 * being cut mid-word. The first badge is always shown (CSS ellipsises it if it
 * alone is too long); the rest go into a `+n` marker rather than being clipped.
 */
export function fitBadgeCount(codes, budgetChars, max = Infinity) {
  if (!codes.length) return 0;
  // Reserve room for the "+n" marker whenever something will overflow.
  const overflowChars = 4;
  let used = 0;
  let count = 0;
  for (const code of codes) {
    if (count >= max) break;
    const width = String(code).length + BADGE_CHROME_CHARS;
    const remaining = codes.length - count - 1;
    const reserve = remaining > 0 ? overflowChars : 0;
    if (count > 0 && used + width + reserve > budgetChars) break;
    used += width;
    count++;
  }
  return Math.max(1, count);
}

const ACRONYMS = new Set(['url', 'urls', 'http', 'https', 'html', 'css', 'js', 'ttfb', 'id', 'ua', 'csr', 'ssr', 'lcp', 'cls', 'inp', 'dns', 'tls', 'jsonld', 'h1']);

/** `blockedStylesheetCount` → "Blocked stylesheet count"; `x_robots_tag` → "X robots tag". */
export function humanizeKey(key) {
  const words = String(key)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(word => (ACRONYMS.has(word.toLowerCase()) ? word.toUpperCase() : word.toLowerCase()));
  if (!words.length) return '';
  const [first, ...rest] = words;
  return [first.charAt(0).toUpperCase() + first.slice(1), ...rest].join(' ');
}

const MAX_LIST_ITEMS = 8;

/**
 * One evidence value as a single readable line. Nested objects become
 * `key: value` pairs rather than JSON, because the person reading this is
 * deciding what to fix, not debugging the scanner.
 */
export function formatEvidenceValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number') return Number.isInteger(value) ? value.toLocaleString('en-US') : String(Number(value.toFixed(2)));
  if (Array.isArray(value)) {
    if (!value.length) return 'none';
    const shown = value.slice(0, MAX_LIST_ITEMS).map(formatEvidenceValue);
    const more = value.length > MAX_LIST_ITEMS ? ` and ${value.length - MAX_LIST_ITEMS} more` : '';
    return `${shown.join(', ')}${more}`;
  }
  if (typeof value === 'object') {
    const pairs = Object.entries(value).map(([key, inner]) => `${humanizeKey(key).toLowerCase()}: ${formatEvidenceValue(inner)}`);
    return pairs.length ? pairs.join(' · ') : '—';
  }
  return String(value);
}

/** `[label, text]` rows for an evidence object, in its own key order. */
export function evidenceEntries(evidence) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    return evidence === null || evidence === undefined ? [] : [['Value', formatEvidenceValue(evidence)]];
  }
  return Object.entries(evidence).map(([key, value]) => [humanizeKey(key), formatEvidenceValue(value)]);
}

/**
 * One-line explanations for the terms this tool coined or borrowed. Shown as
 * tooltips wherever the bare word would otherwise appear unexplained.
 */
export const GLOSSARY = {
  ok: 'The bot fetched the page and saw the same content a browser does.',
  blocked: 'The bot is not allowed to index this page — robots.txt, noindex, or an error status.',
  blind: 'The bot fetched the page but cannot run JavaScript, so content added by scripts is invisible to it.',
  divergent: 'The bot was served different content from the Chrome baseline — possible cloaking or bot-specific rules.',
  error: 'The request failed — timeout, connection error or similar.',
  parity: 'Share of the rendered page’s words already present in the raw HTML. Low parity means most content needs JavaScript.',
  linkScore: 'Internal PageRank, 0–100, relative to the strongest page on the site.',
  depth: 'Fewest link clicks from an entry point to this page.',
  inlinks: 'Internal pages that link to this one.',
  botsOk: 'How many bots fetched this page and saw its content.',
  rawRendered: 'Words in the raw HTML / words after JavaScript runs.',
  blockedScore: 'Hard fail: this page cannot be indexed as-is, so it gets no score.',
};

/** Every terminal scan status — no more events will arrive and no control applies. */
export const TERMINAL_STATUSES = new Set(['completed', 'cancelled', 'failed']);

/**
 * Which progress controls apply to a scan in `status`. Derived from the status
 * the server reports, never from which button was last clicked — a cancelled
 * scan must not come back with Pause and Resume enabled.
 */
export function controlState(status) {
  return {
    pause: status === 'running',
    resume: status === 'paused',
    cancel: status === 'running' || status === 'paused' || status === 'created',
    showEta: status === 'running',
  };
}
