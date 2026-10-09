/**
 * Pure helpers for the Data screen (Screaming Frog-style column tabs). No DOM,
 * so they are unit-tested in Node (test/ui-dataTabs.test.js).
 *
 * The server owns which tabs, filters and sorts exist (`GET /columns`); these
 * helpers only interpret what it sent, so a filter added on the server shows up
 * here without a UI change.
 */

export const DEFAULT_TAB = 'response-codes';
export const DATA_DEFAULTS = { filter: 'all', sort: 'url', dir: 'asc', search: '', page: 1 };

/**
 * A pasted or stale link can name a tab, filter or sort that no longer exists.
 * Each bad part falls back to its default rather than failing the whole view —
 * a 400 from the server would leave the screen empty with no way back.
 */
export function resolveDataState(tabs, tabParam, query = {}) {
  const tab = tabs.find(entry => entry.id === tabParam) ?? tabs.find(entry => entry.id === DEFAULT_TAB) ?? tabs[0] ?? null;
  if (!tab) return null;
  const filterIds = tab.filters.map(entry => entry.id);
  const filter = filterIds.includes(query.filter) ? query.filter : (filterIds.includes('all') ? 'all' : filterIds[0]);
  const sort = tab.sorts.includes(query.sort) ? query.sort : (tab.sorts.includes('url') ? 'url' : tab.sorts[0]);
  const page = Number.parseInt(query.page, 10);
  return {
    tab: tab.id,
    tabRecognised: !tabParam || tab.id === tabParam,
    filter,
    sort,
    dir: query.dir === 'desc' ? 'desc' : 'asc',
    search: typeof query.search === 'string' ? query.search.trim() : '',
    page: Number.isFinite(page) && page > 0 ? page : 1,
  };
}

/** Tabs whose search box also matches the field itself, not just the URL (src/db/queries/columns.js). */
export const SEARCH_PLACEHOLDER = {
  'response-codes': 'Search URL or final URL…',
  titles: 'Search URL or title…',
  'meta-description': 'Search URL or description…',
  h1: 'Search URL or H1…',
  canonicals: 'Search URL or canonical…',
  directives: 'Search URL or directive…',
  hreflang: 'Search URL or language…',
};

export const BULK_EXPORTS = [
  { kind: 'links.csv', label: 'All internal links', detail: 'From, to, anchor text, nofollow, whether it is in the raw HTML, and the target’s status.' },
  { kind: 'external-links.csv', label: 'External links', detail: 'Every link that leaves the site, with where it was found.' },
  { kind: 'redirects.csv', label: 'Redirect chains', detail: 'Each redirect, hop by hop, from the first URL to the final one.' },
];

/** The hash path for a tab; its filter, sort and page go in the query. */
export function dataPath(scanId, tab) {
  return `/scans/${scanId}/data/${tab}`;
}

/** Query for `export.columns.csv` — exactly the rows on screen, so the file matches what was reviewed. */
export function columnsExportQuery({ tab, filter, search }) {
  const params = new URLSearchParams({ tab, filter: filter || 'all' });
  if (search) params.set('search', search);
  return params.toString();
}

/** Bucket for the coloured status pill. A null status means the request never got a response. */
export function statusClass(status) {
  if (status === null || status === undefined) return 'none';
  if (status >= 200 && status < 300) return '2xx';
  if (status >= 300 && status < 400) return '3xx';
  if (status >= 400 && status < 500) return '4xx';
  if (status >= 500) return '5xx';
  return 'other';
}

/**
 * Mirrors the server's "Over max length" / "Below min length" filters exactly
 * (src/db/queries/columns.js), so a flagged row is always one the filter counts:
 * empty values are "missing", never "too short".
 */
export function lengthState(length, { min, max }) {
  if (length === null || length === undefined || length === 0) return 'missing';
  if (Number.isFinite(max) && length > max) return 'over';
  if (Number.isFinite(min) && length < min) return 'under';
  return 'ok';
}

/** Thin when the larger of the two counts is under the threshold. SQLite's max() is NULL if either side is. */
export function isThin(rawWords, renderedWords, threshold) {
  if (rawWords === null || rawWords === undefined || renderedWords === null || renderedWords === undefined) return false;
  if (!Number.isFinite(threshold)) return false;
  return Math.max(rawWords, renderedWords) < threshold;
}

/** The rendered title only when JavaScript actually changed it — same rule as the "Changed by JavaScript" filter. */
export function changedTitle(title, titleRendered) {
  if (titleRendered === null || titleRendered === undefined) return null;
  return titleRendered === (title ?? '') ? null : titleRendered;
}

export const CANONICAL_STATES = {
  self: { label: 'Self-referencing', tone: 'ok', help: 'The canonical points at this page’s own URL.' },
  other: { label: 'Points to another URL', tone: 'warn', help: 'This page asks search engines to index a different URL instead.' },
  'cross-domain': { label: 'Points to another domain', tone: 'bad', help: 'The canonical sends this page’s ranking signals to a different domain.' },
  missing: { label: 'Missing', tone: 'warn', help: 'No canonical tag or header — search engines pick the URL themselves.' },
  malformed: { label: 'Malformed', tone: 'bad', help: 'The canonical value is not a usable absolute URL, so it is ignored.' },
};

export function canonicalLabel(state) {
  return CANONICAL_STATES[state] ?? { label: state ? String(state) : 'Not checked', tone: 'none', help: null };
}

export const PARITY_VERDICTS = {
  ssr: { label: 'In raw HTML', tone: 'ok', help: 'Server-rendered: the content is already in the raw HTML every bot downloads.' },
  hybrid: { label: 'Partly needs JS', tone: 'warn', help: 'Some content only appears after JavaScript runs — bots that cannot run it miss that part.' },
  'csr-only': { label: 'Needs JavaScript', tone: 'bad', help: 'The content only exists after JavaScript runs. AI crawlers see an empty page.' },
};

export function parityLabel(verdict) {
  return PARITY_VERDICTS[verdict] ?? { label: 'Not rendered', tone: 'none', help: 'The page was not rendered in a browser, so there is nothing to compare.' };
}

const BLOCK_REASONS = {
  ROBOTS_DISALLOW: 'Blocked by robots.txt',
  NOINDEX: 'noindex',
  HTTP_ERROR: 'Error status',
};

export function blockReasonLabel(code) {
  if (!code) return null;
  return BLOCK_REASONS[code] ?? String(code).toLowerCase().replaceAll('_', ' ');
}

/** Flags that change how a directive reads; anything else is shown but not toned. */
export function directiveTone(value) {
  const text = String(value ?? '').toLowerCase();
  if (/\b(noindex|none)\b/.test(text)) return 'bad';
  if (/\b(nofollow|nosnippet|noarchive|noimageindex)\b/.test(text)) return 'warn';
  return null;
}

/**
 * What an empty filter says. "No rows" makes people wonder whether the tab
 * broke; "No pages with a missing title" tells them the site passed.
 */
const EMPTY_MESSAGES = {
  'response-codes': {
    success: 'No pages returned a 2xx status.',
    redirect: 'No pages redirect.',
    'redirect-chain': 'No redirect chains of two or more hops.',
    'client-error': 'No pages returned a 4xx error.',
    'server-error': 'No pages returned a 5xx error.',
    'no-response': 'Every page responded.',
    'blocked-robots': 'No pages are blocked by robots.txt.',
  },
  titles: {
    missing: 'No pages with a missing title.',
    duplicate: 'No pages share a title with another page.',
    'too-long': limits => `No titles over ${limits.titleMaxChars ?? 'the maximum'} characters.`,
    'too-short': limits => `No titles under ${limits.titleMinChars ?? 'the minimum'} characters.`,
    'same-as-h1': 'No pages whose title is identical to their H1.',
    'changed-by-js': 'No titles are changed by JavaScript.',
  },
  'meta-description': {
    missing: 'No pages with a missing meta description.',
    duplicate: 'No pages share a meta description with another page.',
    'too-long': limits => `No meta descriptions over ${limits.descMaxChars ?? 'the maximum'} characters.`,
    'too-short': limits => `No meta descriptions under ${limits.descMinChars ?? 'the minimum'} characters.`,
  },
  h1: {
    missing: 'No pages without an H1.',
    multiple: 'No pages with more than one H1.',
    duplicate: 'No pages share an H1 with another page.',
  },
  canonicals: {
    self: 'No pages with a self-referencing canonical.',
    canonicalised: 'No pages are canonicalised to another URL.',
    'cross-domain': 'No canonicals point to another domain.',
    missing: 'No pages with a missing canonical.',
    malformed: 'No malformed canonicals.',
  },
  directives: {
    noindex: 'No pages are marked noindex.',
    nofollow: 'No pages are marked nofollow.',
    nosnippet: 'No pages are marked nosnippet.',
    'x-robots-tag': 'No pages send an X-Robots-Tag header.',
    none: 'Every page sets at least one robots directive.',
  },
  hreflang: {
    present: 'No pages declare hreflang alternates.',
    absent: 'Every page declares hreflang alternates.',
  },
  images: {
    'missing-alt': 'No pages with images missing alt text.',
    'no-images': 'Every page has at least one image.',
  },
  content: {
    thin: limits => `No thin pages (under ${limits.thinContentWords ?? 'the minimum'} words).`,
    'js-only': 'No pages whose content only appears after JavaScript.',
    partial: 'No pages whose content partly depends on JavaScript.',
  },
};

export function emptyMessage({ tab, filter, filterLabel = null, search = '', limits = {} }) {
  if (search) return `No pages in this view match “${search}”.`;
  if (filter === 'all') return 'This scan has no crawled pages yet.';
  const message = EMPTY_MESSAGES[tab]?.[filter];
  if (typeof message === 'function') return message(limits);
  if (message) return message;
  return `No pages match “${filterLabel ?? filter}”.`;
}

/** "1–1,000 of 1,892" — the range on this page, not just the page count. "0" when nothing matches. */
export function rangeLabel({ page, limit, total, shown }) {
  const format = value => new Intl.NumberFormat('en-US').format(value);
  if (!total) return '0';
  if (!shown) return `0 of ${format(total)}`;
  const first = (page - 1) * limit + 1;
  return `${format(first)}–${format(first + shown - 1)} of ${format(total)}`;
}
