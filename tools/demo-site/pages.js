import { prose } from './prose.js';

/**
 * A deliberately flawed site, for verifying the checker against known faults.
 *
 * Every page declares the codes it is built to trigger. That list is the point:
 * it lets you check the tool against a known answer instead of taking its word,
 * and `npm run demo:verify` fails when a page stops triggering what it claims.
 *
 * Nothing here is a template to copy. Several pages are wrong on purpose.
 */


const layout = ({ title, head = '', body, lang = 'en' }) => `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
${head}
</head>
<body>
<nav><a href="/">Home</a> <a href="/clean">Clean page</a> <a href="/thin">Thin page</a></nav>
<main>${body}</main>
<footer><p>Demo fixture — deliberately imperfect.</p></footer>
</body>
</html>`;

/** Sent on every response unless a page overrides them. */
export const SECURE_HEADERS = {
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'SAMEORIGIN',
  'content-security-policy': "default-src 'self'",
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=()',
  etag: '"demo"',
  'cache-control': 'public, max-age=300',
};

export const PAGES = {
  '/': {
    triggers: [],
    note: 'The control. Built correctly — a near-empty finding list here means the checker is not simply firing on everything.',
    html: () => layout({
      title: 'Rillex demo site — how the two-fetch model works',
      head: `
<link rel="canonical" href="http://localhost:7799/">
<meta name="description" content="A deliberately imperfect demo site used to verify that the Rillex Bot Vision checker reports real faults and stays quiet otherwise.">
<link rel="icon" href="/favicon.ico" sizes="any">
<meta property="og:title" content="Rillex demo site">
<meta property="og:description" content="Verification fixture for the checker.">
<meta property="og:image" content="http://localhost:7799/og.png">
<meta name="twitter:card" content="summary">
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"Article","headline":"How the two-fetch model works","url":"http://localhost:7799/"}
</script>`,
      body: `<h1>How the two-fetch model works</h1>
${prose('parity')}
<h2>Why raw HTML matters</h2>
${prose('parity')}
<h2>What the renderer adds</h2>
${prose('parity')}
<p>Further reading: <a href="https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics">Google's JavaScript SEO basics</a>.</p>
<img src="/photo.webp" width="800" height="600" alt="Diagram of the two-fetch pipeline" loading="lazy" srcset="/photo.webp 800w">`,
    }),
  },

  '/broken-head': {
    triggers: ['HEAD_CLOSED_EARLY'],
    note: 'A <div> before the canonical. The parser closes the head at the div, so the canonical and robots tags land in the body and do nothing.',
    html: () => layout({
      title: 'Head closed early',
      head: `<div>An analytics pixel that emits markup</div>
<link rel="canonical" href="http://localhost:7799/broken-head">
<meta name="robots" content="index, follow">
<meta name="description" content="This description is after the stray element and is therefore parsed as body content.">`,
      body: `<h1>Head closed early</h1>${prose('headParsing')}<h2>Detail</h2>${prose('headParsing')}`,
    }),
  },

  '/duplicate-meta': {
    triggers: ['MULTIPLE_TITLE', 'MULTIPLE_CANONICAL', 'MULTIPLE_ROBOTS_META', 'MULTIPLE_META_DESC'],
    note: 'A layout and a page template both emitting the same singleton tags.',
    html: () => `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Layout default title</title>
<title>Page specific title</title>
<link rel="canonical" href="http://localhost:7799/duplicate-meta">
<link rel="canonical" href="http://localhost:7799/duplicate-meta?utm_source=x">
<meta name="robots" content="index, follow">
<meta name="robots" content="noarchive">
<meta name="description" content="The layout description, which is generic and says very little about anything.">
<meta name="description" content="The page description, which is specific and never gets used.">
<link rel="icon" href="/favicon.ico">
</head><body><main><h1>Duplicate metadata</h1>${prose('duplication')}<h2>Detail</h2>${prose('duplication')}</main></body></html>`,
  },

  '/insecure': {
    // NO_HSTS and INSECURE_COOKIES are absent on purpose: both are gated on the
    // page being HTTPS, and this fixture is served over plain HTTP. They are
    // covered by unit tests instead — a fixture cannot exercise everything.
    triggers: ['NO_CSP', 'NO_XCTO', 'NO_FRAME_PROTECTION', 'NO_REFERRER_POLICY',
      'NO_PERMISSIONS_POLICY', 'SERVER_VERSION_LEAK', 'UNSAFE_BLANK_LINKS',
      'PROTOCOL_RELATIVE_LINKS', 'NO_ETAG_OR_LASTMOD'],
    note: 'Every security header stripped, a versioned Server header, and unsafe links.',
    headers: {
      server: 'nginx/1.18.0',
      'x-powered-by': 'PHP/7.4.3',
      'set-cookie': 'session=abc123; Path=/',
      'cache-control': 'no-store',
    },
    stripSecure: true,
    html: () => layout({
      title: 'Missing security headers',
      head: `<link rel="canonical" href="http://localhost:7799/insecure">
<meta name="description" content="A page served without any of the security headers a site is expected to send in 2026.">
<link rel="icon" href="/favicon.ico">`,
      body: `<h1>Missing security headers</h1>${prose('headers')}<h2>Detail</h2>${prose('headers')}
<p><a href="https://example.com/" target="_blank">Opens in a new tab with no rel</a></p>
<p><a href="//example.com/protocol-relative">A protocol-relative link</a></p>`,
    }),
  },

  '/thin': {
    triggers: ['THIN_CONTENT', 'PLACEHOLDER_TEXT', 'CANONICAL_MISSING', 'META_DESC_LENGTH', 'EMPTY_HEADING'],
    note: 'Almost no content, lorem ipsum left in, an empty heading, no canonical, a two-word description.',
    html: () => layout({
      title: 'Thin',
      head: '<meta name="description" content="Too short.">',
      body: '<h1>Thin page</h1><h2></h2><p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>',
    }),
  },

  '/schema-bad': {
    triggers: ['SCHEMA_MISSING_REQUIRED', 'SCHEMA_DUPLICATE_TYPE', 'SCHEMA_EMPTY_VALUES', 'SCHEMA_URL_MISMATCH'],
    note: 'Product without a name, two Article blocks, an empty property, and a schema url pointing elsewhere.',
    html: () => layout({
      title: 'Structured data faults',
      head: `<link rel="canonical" href="http://localhost:7799/schema-bad">
<meta name="description" content="Structured data that validates as schema.org but earns no rich result, which is the failure mode nothing warns you about.">
<link rel="icon" href="/favicon.ico">
<script type="application/ld+json">
{"@context":"https://schema.org","@graph":[
 {"@type":"Product","description":"A product with no name property at all"},
 {"@type":"Article","headline":"First article block","url":"http://localhost:7799/somewhere-else"},
 {"@type":"Article","headline":"Second article block","author":""}
]}
</script>`,
      body: `<h1>Structured data faults</h1>${prose('schema')}<h2>Detail</h2>${prose('schema')}`,
    }),
  },

  '/images': {
    triggers: ['IMG_NO_DIMENSIONS', 'IMG_ALT_TOO_LONG', 'IMG_NO_LAZY_LOADING', 'IMG_LEGACY_FORMAT', 'IMG_NO_SRCSET'],
    note: 'Twelve images: no width/height, no lazy loading, no srcset, JPEG only, and one very long alt.',
    html: () => layout({
      title: 'Image handling faults',
      head: `<link rel="canonical" href="http://localhost:7799/images">
<meta name="description" content="Images shipped without dimensions, lazy loading or responsive sources, which is what makes a gallery page feel slow.">
<link rel="icon" href="/favicon.ico">`,
      body: `<h1>Image handling faults</h1>${prose('images')}<h2>Gallery</h2>
${Array.from({ length: 12 }, (_, i) => `<img src="/photo-${i}.jpg" alt="Photo ${i}">`).join('\n')}
<img src="/photo-long.jpg" alt="${'A very long alt attribute that keeps describing the image well past the point where a screen reader user would want it to stop, '.repeat(2)}">
${prose('images')}`,
    }),
  },

  '/hreflang-broken': {
    triggers: ['HREFLANG_NO_XDEFAULT', 'HREFLANG_NO_SELF'],
    note: 'An hreflang set that lists the other languages but never itself, and has no x-default.',
    html: () => layout({
      title: 'Broken hreflang set',
      head: `<link rel="canonical" href="http://localhost:7799/hreflang-broken">
<meta name="description" content="An hreflang cluster that Google will disregard entirely because the set is incomplete on every member.">
<link rel="icon" href="/favicon.ico">
<link rel="alternate" hreflang="fr" href="http://localhost:7799/fr/page">
<link rel="alternate" hreflang="de" href="http://localhost:7799/de/page">`,
      body: `<h1>Broken hreflang set</h1>${prose('hreflang')}<h2>Detail</h2>${prose('hreflang')}`,
    }),
  },

  '/links': {
    triggers: ['EMPTY_ANCHOR_TEXT', 'GENERIC_ANCHOR_TEXT', 'INTERNAL_NOFOLLOW', 'BROKEN_EXTERNAL_LINK'],
    note: 'Icon links with no label, four "read more" links, internal nofollow, and an outbound link that 404s.',
    html: () => layout({
      title: 'Link and anchor faults',
      head: `<link rel="canonical" href="http://localhost:7799/links">
<meta name="description" content="Anchor text is the part of a page a crawler reads and a person never notices, which is why it degrades without anyone seeing it.">
<link rel="icon" href="/favicon.ico">`,
      body: `<h1>Link and anchor faults</h1>${prose('anchors')}<h2>Links</h2>
<p><a href="/clean"></a> <a href="/thin"><span></span></a></p>
<p><a href="/clean">Read more</a> <a href="/thin">Click here</a> <a href="/images">Learn more</a> <a href="/insecure">More</a></p>
<p><a href="/clean" rel="nofollow">An internal link marked nofollow</a></p>
<p><a href="https://example.com/a-page-that-does-not-exist-anywhere-at-all">An outbound link that no longer resolves</a></p>
${prose('anchors')}`,
    }),
  },

  '/near-duplicate-a': {
    // The cluster representative carries no finding — the same convention as
    // exact duplicates. The pair is reported once, on the other page.
    triggers: [],
    note: 'Paired with /near-duplicate-b, differing by one sentence. An exact hash misses this; the MinHash sketch does not.',
    html: () => layout({
      title: 'Regional page — north',
      head: `<link rel="canonical" href="http://localhost:7799/near-duplicate-a">
<meta name="description" content="A templated regional page where only the location name changes between one page and the next.">
<link rel="icon" href="/favicon.ico">`,
      body: `<h1>Our northern service area</h1>${prose('regionalNorth')}<h2>Coverage</h2>${prose('regionalNorth')}
<p>We have served the northern region since two thousand and nine.</p>`,
    }),
  },

  '/near-duplicate-b': {
    triggers: ['NEAR_DUPLICATE_CONTENT'],
    note: 'The pair for /near-duplicate-a, and the page the finding is recorded against.',
    html: () => layout({
      title: 'Regional page — south',
      head: `<link rel="canonical" href="http://localhost:7799/near-duplicate-b">
<meta name="description" content="A templated regional page where only the location name changes between one page and the next.">
<link rel="icon" href="/favicon.ico">`,
      body: `<h1>Our southern service area</h1>${prose('regionalSouth')}<h2>Coverage</h2>${prose('regionalSouth')}
<p>We have served the southern region since two thousand and nine.</p>`,
    }),
  },

  '/paginated': {
    triggers: ['PAGINATION_CANONICAL_TO_FIRST'],
    note: 'Page two of a series canonicalising back to page one — everything only linked from here loses its discovery path.',
    html: () => layout({
      title: 'Archive, page 2',
      head: `<link rel="canonical" href="http://localhost:7799/">
<link rel="prev" href="http://localhost:7799/">
<link rel="next" href="http://localhost:7799/paginated?page=3">
<meta name="description" content="The second page of an archive, canonicalising to the first page in a way that hides everything below it.">
<link rel="icon" href="/favicon.ico">`,
      body: `<h1>Archive, page 2</h1>${prose('pagination')}<h2>More entries</h2>${prose('pagination')}`,
    }),
  },

  '/csr': {
    triggers: ['JS_ONLY_CONTENT'],
    note: 'A client-rendered shell. Raw HTML has no readable text at all, which is what every AI crawler receives.',
    // The site-wide default-src 'self' blocks the inline script this page exists
    // to demonstrate — the first run of this fixture rendered an empty page and
    // the checker was right to call it thin.
    headers: { 'content-security-policy': "default-src 'self'; script-src 'unsafe-inline'" },
    html: () => `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Client-rendered page</title>
<link rel="canonical" href="http://localhost:7799/csr">
<meta name="description" content="A page whose entire body is written by JavaScript after load, which is invisible to every crawler that does not run scripts.">
<link rel="icon" href="/favicon.ico">
</head><body><div id="root"></div>
<script>
  document.getElementById('root').innerHTML =
    '<main><h1>Rendered by JavaScript<\\/h1>' + ${JSON.stringify(prose('csr'))} +
    '<h2>Second section<\\/h2>' + ${JSON.stringify(prose('csr'))} + '<\\/main>';
</script>
</body></html>`,
  },

  '/orphan': {
    triggers: ['ORPHAN_PAGE', 'SITEMAP_ORPHAN'],
    note: 'In the sitemap, linked from nowhere. A link-following crawler never reaches it.',
    html: () => layout({
      title: 'Orphaned page',
      head: `<link rel="canonical" href="http://localhost:7799/orphan">
<meta name="description" content="A page listed in the sitemap that no other page on the site links to, so nothing but the sitemap knows it exists.">
<link rel="icon" href="/favicon.ico">`,
      body: `<h1>Orphaned page</h1>${prose('orphan')}<h2>Detail</h2>${prose('orphan')}`,
    }),
  },

  '/noindex-in-sitemap': {
    triggers: ['NOINDEX', 'NOINDEX_IN_SITEMAP'],
    note: 'The sitemap asks for indexing; the page refuses it. Search Console reports this as an error.',
    html: () => layout({
      title: 'Noindex, but listed in the sitemap',
      head: `<meta name="robots" content="noindex, follow">
<link rel="canonical" href="http://localhost:7799/noindex-in-sitemap">
<meta name="description" content="A contradiction between the sitemap and the page directive, which costs crawl budget on every pass.">
<link rel="icon" href="/favicon.ico">`,
      body: `<h1>Noindex, but in the sitemap</h1>${prose('noindex')}<h2>Detail</h2>${prose('noindex')}`,
    }),
  },

  '/clean': {
    triggers: [],
    note: 'A second correct page, so the crawl has more than one healthy example.',
    html: () => layout({
      title: 'A correctly built page for comparison',
      head: `<link rel="canonical" href="http://localhost:7799/clean">
<meta name="description" content="A second correctly built page, so a crawl of this fixture contains healthy examples as well as faulty ones.">
<link rel="icon" href="/favicon.ico">
<meta property="og:title" content="A correctly built page">
<meta property="og:description" content="Comparison page.">
<meta property="og:image" content="http://localhost:7799/og.png">
<meta name="twitter:card" content="summary">
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"Article","headline":"A correctly built page","url":"http://localhost:7799/clean"}
</script>`,
      body: `<h1>A correctly built page</h1>${prose('control')}<h2>First section</h2>${prose('control')}<h2>Second section</h2>${prose('control')}
<p>See also <a href="/">the two-fetch explanation</a> and <a href="/near-duplicate-a">a regional page</a>.</p>
<img src="/photo.webp" width="800" height="600" alt="A diagram" loading="lazy" srcset="/photo.webp 800w">`,
    }),
  },
};

/** Every page except the orphan is linked from the home page, so the crawl reaches them. */
export const LINKED_FROM_HOME = Object.keys(PAGES).filter(path => path !== '/' && path !== '/orphan');

export const SITEMAP_PATHS = Object.keys(PAGES);
