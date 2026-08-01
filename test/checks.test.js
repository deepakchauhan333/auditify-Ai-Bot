import { describe, it, expect } from 'vitest';
import { makeFacts, makeSignals } from './fixtures/facts.js';
import { detectAdvisories, ADVISORY_CODES } from '../src/scoring/advisories.js';
import { PROBLEM_DEFS } from '../src/scoring/problemDetector.js';
import { getConfig } from '../src/config.js';
import { readability, countSyllables, splitSentences } from '../src/util/readability.js';
import { sketch, similarity, clusterNearDuplicates } from '../src/util/nearDuplicate.js';
import { extractFacts } from '../src/engine/extract.js';

const config = getConfig();

/** Runs the advisory layer over a fixture and returns just the codes that fired. */
function codesFor(overrides = {}) {
  const facts = makeFacts(overrides);
  return detectAdvisories(facts, { config, definitions: PROBLEM_DEFS }).map(problem => problem.code);
}

function evidenceFor(code, overrides = {}) {
  const facts = makeFacts(overrides);
  return detectAdvisories(facts, { config, definitions: PROBLEM_DEFS }).find(p => p.code === code)?.evidence ?? null;
}

/** Overrides `raw.signals` while keeping the rest of the clean fixture intact. */
const withSignals = patch => ({ raw: { signals: makeSignals(patch) } });

describe('the check catalogue', () => {
  it('has complete copy for every advisory code', () => {
    const missing = ADVISORY_CODES.filter(code => !PROBLEM_DEFS[code]);
    expect(missing).toEqual([]);
  });

  it('gives every check a severity, category, effort and fix steps', () => {
    for (const code of ADVISORY_CODES) {
      const definition = PROBLEM_DEFS[code];
      expect(['critical', 'high', 'medium', 'low'], code).toContain(definition.severity);
      expect(['access', 'indexability', 'render', 'parity', 'content', 'structure'], code).toContain(definition.category);
      expect(['low', 'medium', 'high'], code).toContain(definition.effort);
      expect(definition.how.length, code).toBeGreaterThan(1);
      expect(definition.verify, code).toBeTruthy();
      expect(definition.searchQuery, code).toBeTruthy();
    }
  });

  it('never emits a duplicate code', () => {
    expect(new Set(ADVISORY_CODES).size).toBe(ADVISORY_CODES.length);
  });

  it('stays silent on a healthy page', () => {
    expect(codesFor()).toEqual([]);
  });

  it('reports nothing at all when the fetch itself failed', () => {
    // A 403 challenge page really does lack a canonical, a favicon and every
    // security header — but all of it is downstream of the block, and fifteen
    // advisories would bury the one finding that matters.
    expect(codesFor({ http: { status: 403, ok: false } })).toEqual([]);
    expect(codesFor({ http: { status: null, ok: false, error: 'DNS_FAIL' } })).toEqual([]);
    expect(codesFor({ http: { status: 500, ok: false } })).toEqual([]);
  });

  it('reports nothing for a response that is not a document', () => {
    expect(codesFor({ http: { contentType: 'application/pdf' } })).toEqual([]);
    expect(codesFor({ http: { contentType: 'image/png' } })).toEqual([]);
  });

  it('still runs on a redirect that resolved to a page', () => {
    // The gate is about failed fetches, not about hops — a sitemap entry that
    // redirects is itself a finding, and it can only be seen here.
    expect(codesFor({ http: { status: 200, hops: 2 } })).toEqual(['REDIRECT_IN_SITEMAP']);
  });
});

describe('security checks', () => {
  const strip = name => {
    const headers = { ...makeFacts().http.headers };
    delete headers[name];
    return { http: { headers } };
  };

  it('flags each missing security header independently', () => {
    expect(codesFor(strip('strict-transport-security'))).toContain('NO_HSTS');
    expect(codesFor(strip('x-content-type-options'))).toContain('NO_XCTO');
    expect(codesFor(strip('content-security-policy'))).toContain('NO_CSP');
    expect(codesFor(strip('referrer-policy'))).toContain('NO_REFERRER_POLICY');
    expect(codesFor(strip('permissions-policy'))).toContain('NO_PERMISSIONS_POLICY');
  });

  it('accepts CSP frame-ancestors in place of X-Frame-Options', () => {
    const headers = { ...makeFacts().http.headers, 'content-security-policy': "frame-ancestors 'self'" };
    delete headers['x-frame-options'];
    expect(codesFor({ http: { headers } })).not.toContain('NO_FRAME_PROTECTION');
  });

  it('flags an HSTS max-age too short to be trusted', () => {
    const headers = { ...makeFacts().http.headers, 'strict-transport-security': 'max-age=600' };
    expect(evidenceFor('NO_HSTS', { http: { headers } })).toMatchObject({ maxAge: 600 });
  });

  it('reports which cookie is missing which flag', () => {
    const evidence = evidenceFor('INSECURE_COOKIES', {
      http: { setCookies: ['sid=abc; Path=/; Expires=Wed, 09 Jun 2027 10:18:14 GMT', 'ok=1; Secure; HttpOnly; SameSite=Lax'] },
    });
    expect(evidence.cookies).toEqual([{ name: 'sid', missing: ['Secure', 'HttpOnly', 'SameSite'] }]);
  });

  it('only reports version leaks that actually contain a version', () => {
    const generic = { ...makeFacts().http.headers, server: 'nginx' };
    const versioned = { ...makeFacts().http.headers, server: 'nginx/1.24.0' };
    expect(codesFor({ http: { headers: generic } })).not.toContain('SERVER_VERSION_LEAK');
    expect(codesFor({ http: { headers: versioned } })).toContain('SERVER_VERSION_LEAK');
  });

  it('does not ask an HTTP page for HSTS, but does report the page itself', () => {
    const codes = codesFor({ url: 'http://example.com/page', finalUrl: 'http://example.com/page' });
    expect(codes).toContain('INSECURE_PAGE');
    expect(codes).not.toContain('NO_HSTS');
  });

  it('warns about an expiring certificate only in the window above the scored check', () => {
    expect(codesFor({ tls: { daysToExpiry: 25 } })).toContain('TLS_EXPIRING_SOON');
    // Below certExpiryWarnDays the scored TLS check owns it — saying it twice is noise.
    expect(codesFor({ tls: { daysToExpiry: 5 } })).not.toContain('TLS_EXPIRING_SOON');
    expect(codesFor({ tls: { daysToExpiry: 200 } })).not.toContain('TLS_EXPIRING_SOON');
  });
});

describe('markup checks', () => {
  it('flags duplicated singleton head elements', () => {
    expect(codesFor(withSignals({ head: { ...makeSignals().head, titleCount: 2 } }))).toContain('MULTIPLE_TITLE');
    expect(codesFor(withSignals({ head: { ...makeSignals().head, canonicalCount: 2 } }))).toContain('MULTIPLE_CANONICAL');
    expect(codesFor(withSignals({ head: { ...makeSignals().head, robotsMetaCount: 2 } }))).toContain('MULTIPLE_ROBOTS_META');
  });

  it('names the metadata that was reparented out of the head', () => {
    const evidence = evidenceFor('HEAD_CLOSED_EARLY', withSignals({ head: { ...makeSignals().head, orphanedMeta: ['canonical'] } }));
    expect(evidence).toEqual({ orphaned: ['canonical'] });
  });

  it('reports an iframe only on a page with little text of its own', () => {
    expect(codesFor(withSignals({ iframes: 1 }))).not.toContain('CONTENT_IN_IFRAME');
    const thin = makeFacts({ raw: { wordCount: 40, signals: makeSignals({ iframes: 1 }) } });
    const codes = detectAdvisories(thin, { config, definitions: PROBLEM_DEFS }).map(p => p.code);
    expect(codes).toContain('CONTENT_IN_IFRAME');
  });

  it('caps the reported duplicate id list', () => {
    const ids = Array.from({ length: 20 }, (_, index) => `id-${index}`);
    const evidence = evidenceFor('DUPLICATE_IDS', withSignals({ duplicateIds: ids }));
    expect(evidence.count).toBe(20);
    expect(evidence.ids).toHaveLength(10);
  });
});

describe('indexability checks', () => {
  it('flags a relative canonical but not an absolute one', () => {
    expect(codesFor({ raw: { canonicalRaw: '/page' } })).toContain('CANONICAL_RELATIVE');
    expect(codesFor()).not.toContain('CANONICAL_RELATIVE');
  });

  it('flags directives that block quoting', () => {
    const codes = codesFor({ raw: { metaRobots: 'index, follow, nosnippet' } });
    expect(codes).toContain('AI_SNIPPET_BLOCKED');
    expect(evidenceFor('AI_SNIPPET_BLOCKED', { raw: { metaRobots: 'max-snippet:0' } }).directives).toEqual(['max-snippet:0']);
  });

  it('reads nofollow from the X-Robots-Tag header as well as the meta tag', () => {
    expect(codesFor({ index: { xRobotsTag: 'nofollow' } })).toContain('NOFOLLOW_PAGE');
  });

  it('contradicts the sitemap only when the page is actually in it', () => {
    expect(codesFor({ index: { noindex: true, inSitemap: true } })).toContain('NOINDEX_IN_SITEMAP');
    expect(codesFor({ index: { noindex: true, inSitemap: false } })).not.toContain('NOINDEX_IN_SITEMAP');
  });

  it('flags a paginated page that canonicalises elsewhere', () => {
    const paginated = withSignals({ head: { ...makeSignals().head, next: '/page/3' } });
    expect(codesFor({ ...paginated, index: { canonicalState: 'other' } })).toContain('PAGINATION_CANONICAL_TO_FIRST');
    expect(codesFor(paginated)).not.toContain('PAGINATION_CANONICAL_TO_FIRST');
  });

  it('requires an hreflang set to include x-default and itself', () => {
    const hreflang = [
      { lang: 'en', href: 'https://example.com/en' },
      { lang: 'fr', href: 'https://example.com/fr' },
    ];
    const codes = codesFor({ raw: { hreflang } });
    expect(codes).toContain('HREFLANG_NO_XDEFAULT');
    expect(codes).toContain('HREFLANG_NO_SELF');
  });

  it('accepts a self-referencing hreflang entry that differs only by trailing slash', () => {
    const hreflang = [
      { lang: 'x-default', href: 'https://example.com/page' },
      { lang: 'en', href: 'https://example.com/page/' },
      { lang: 'fr', href: 'https://example.com/fr/page' },
    ];
    expect(codesFor({ raw: { hreflang } })).not.toContain('HREFLANG_NO_SELF');
  });

  it('says nothing about hreflang on a page with no alternates', () => {
    const codes = codesFor();
    expect(codes).not.toContain('HREFLANG_NO_XDEFAULT');
    expect(codes).not.toContain('HREFLANG_NO_SELF');
  });
});

describe('link and media checks', () => {
  it('flags empty and generic anchor text separately', () => {
    const codes = codesFor(withSignals({
      anchors: { ...makeSignals().anchors, empty: 3, emptySamples: ['/a'], generic: 2, genericSamples: ['read more'] },
    }));
    expect(codes).toContain('EMPTY_ANCHOR_TEXT');
    expect(codes).toContain('GENERIC_ANCHOR_TEXT');
  });

  it('reports oversized images largest first', () => {
    const evidence = evidenceFor('IMG_OVERSIZED', {
      resources: {
        list: [
          { url: 'https://example.com/small.jpg', type: 'image', bytes: 4000, isThirdParty: false },
          { url: 'https://example.com/huge.jpg', type: 'image', bytes: 900000, isThirdParty: false },
          { url: 'https://example.com/big.jpg', type: 'image', bytes: 400000, isThirdParty: false },
        ],
      },
    });
    expect(evidence.count).toBe(2);
    expect(evidence.largest[0].url).toContain('huge.jpg');
  });

  it('flags images that returned an error', () => {
    const evidence = evidenceFor('IMG_BROKEN', {
      resources: { list: [{ url: 'https://example.com/gone.png', type: 'image', status: 404, isThirdParty: false }] },
    });
    expect(evidence.samples).toEqual([{ url: 'https://example.com/gone.png', status: 404 }]);
  });

  it('does not treat an unchecked resource as broken', () => {
    const codes = codesFor({
      resources: { list: [{ url: 'https://example.com/x.png', type: 'image', status: null, isThirdParty: false }] },
    });
    expect(codes).not.toContain('IMG_BROKEN');
  });

  it('only asks a substantial page for outbound links', () => {
    expect(codesFor({ raw: { wordCount: 900, links: { total: 5, nofollow: 0, sameOriginCount: 5, externalCount: 0 } } }))
      .toContain('NO_EXTERNAL_LINKS');
    expect(codesFor({ raw: { wordCount: 90, links: { total: 5, nofollow: 0, sameOriginCount: 5, externalCount: 0 } } }))
      .not.toContain('NO_EXTERNAL_LINKS');
  });
});

describe('content and schema checks', () => {
  it('reports low readability only above the word threshold', () => {
    const dense = { flesch: 12, words: 800, sentences: 20, wordsPerSentence: 40, syllablesPerWord: 2.1, longSentences: 9, longestSentenceWords: 70 };
    expect(codesFor({ raw: { readability: dense } })).toContain('LOW_READABILITY');
    expect(codesFor({ raw: { readability: { ...dense, words: 50 } } })).not.toContain('LOW_READABILITY');
  });

  it('flags placeholder text', () => {
    expect(evidenceFor('PLACEHOLDER_TEXT', withSignals({ placeholderText: 'Lorem ipsum' })))
      .toEqual({ match: 'Lorem ipsum' });
  });

  it('flags a schema type missing a required property', () => {
    const evidence = evidenceFor('SCHEMA_MISSING_REQUIRED', withSignals({
      schema: { blocks: [{ types: ['Product'], properties: ['description'], emptyProperties: [], url: null }], microdata: 0, rdfa: 0 },
    }));
    expect(evidence.types).toEqual([{ type: 'Product', missing: ['name'] }]);
  });

  it('ignores schema types it has no requirements for', () => {
    expect(codesFor(withSignals({
      schema: { blocks: [{ types: ['WebPage'], properties: [], emptyProperties: [], url: null }], microdata: 0, rdfa: 0 },
    }))).not.toContain('SCHEMA_MISSING_REQUIRED');
  });

  it('flags two Article blocks but not two ListItem blocks', () => {
    const twice = type => withSignals({
      schema: {
        blocks: [
          { types: [type], properties: ['headline', 'name'], emptyProperties: [], url: null },
          { types: [type], properties: ['headline', 'name'], emptyProperties: [], url: null },
        ],
        microdata: 0,
        rdfa: 0,
      },
    });
    expect(codesFor(twice('Article'))).toContain('SCHEMA_DUPLICATE_TYPE');
    expect(codesFor(twice('ListItem'))).not.toContain('SCHEMA_DUPLICATE_TYPE');
  });

  it('flags microdata only when there is no JSON-LD at all', () => {
    const clean = makeSignals();
    expect(codesFor(withSignals({ microdata: 4, schema: { ...clean.schema, microdata: 4 } })))
      .not.toContain('SCHEMA_MICRODATA_ONLY');
    expect(codesFor(withSignals({ schema: { blocks: [], microdata: 4, rdfa: 0 } })))
      .toContain('SCHEMA_MICRODATA_ONLY');
  });
});

describe('signal extraction', () => {
  const extract = html => extractFacts(html, { baseUrl: 'https://example.com/page' }).signals;

  it('detects metadata the parser pushed out of the head', () => {
    // The parser has already moved the <div> by the time this runs, so the stray
    // element itself is unfindable — the canonical landing in <body> is the
    // observable symptom, and the one that actually costs anything.
    const broken = extract('<html><head><title>T</title><div>x</div><link rel="canonical" href="/p"></head><body></body></html>');
    expect(broken.head.orphanedMeta).toEqual(['canonical']);

    const intact = extract('<html><head><title>T</title><link rel="canonical" href="/p"></head><body><div>x</div></body></html>');
    expect(intact.head.orphanedMeta).toEqual([]);
  });

  it('counts unsafe target=_blank links but not safe ones', () => {
    const signals = extract(`
      <a href="https://other.test/a" target="_blank">a</a>
      <a href="https://other.test/b" target="_blank" rel="noopener">b</a>
    `);
    expect(signals.anchors.blankUnsafe).toBe(1);
  });

  it('treats an image link with alt text as labelled', () => {
    const signals = extract('<a href="/x"><img src="/i.png" alt="Pricing"></a><a href="/y"><img src="/j.png" alt=""></a>');
    expect(signals.anchors.empty).toBe(1);
  });

  it('does not count a picture-wrapped JPEG as legacy-only', () => {
    const signals = extract(`
      <img src="/plain.jpg" width="10" height="10">
      <picture><source srcset="/x.avif" type="image/avif"><img src="/x.jpg" width="10" height="10"></picture>
    `);
    expect(signals.images.legacyFormat).toBe(1);
  });

  it('accepts CSS aspect-ratio in place of width and height attributes', () => {
    const signals = extract('<img src="/a.png" style="aspect-ratio: 16/9"><img src="/b.png">');
    expect(signals.images.missingDimensions).toBe(1);
  });

  it('reads schema entities out of an @graph', () => {
    const signals = extract(`<script type="application/ld+json">
      {"@context":"https://schema.org","@graph":[{"@type":"Article","headline":"H"},{"@type":"Person","name":""}]}
    </script>`);
    expect(signals.schema.blocks.map(block => block.types[0])).toEqual(['Article', 'Person']);
    expect(signals.schema.blocks[1].emptyProperties).toEqual(['name']);
  });

  it('survives malformed JSON-LD without throwing', () => {
    expect(() => extract('<script type="application/ld+json">{not json</script>')).not.toThrow();
    expect(extract('<script type="application/ld+json">{not json</script>').schema.blocks).toEqual([]);
  });

  it('finds duplicate ids and empty headings', () => {
    const signals = extract('<h2></h2><h2>Real</h2><div id="a"></div><span id="a"></span>');
    expect(signals.emptyHeadings).toEqual(['h2']);
    expect(signals.duplicateIds).toEqual(['a']);
  });
});

describe('readability', () => {
  const prose = 'The cat sat on the mat. A dog ran past the gate. Birds sang in the tall tree by the road. '.repeat(20);

  it('returns null below the minimum word count', () => {
    expect(readability('Too short.')).toBeNull();
  });

  it('returns null for text that is not predominantly Latin script', () => {
    expect(readability('これはテストです。'.repeat(60))).toBeNull();
  });

  it('scores plain prose as easy to read', () => {
    const stats = readability(prose);
    expect(stats.flesch).toBeGreaterThan(70);
    expect(stats.longSentences).toBe(0);
  });

  it('counts long sentences', () => {
    const stats = readability(`${prose} ${'word '.repeat(45)}.`);
    expect(stats.longSentences).toBe(1);
    expect(stats.longestSentenceWords).toBeGreaterThan(40);
  });

  it('counts syllables in a way that is monotonic for obvious cases', () => {
    expect(countSyllables('cat')).toBe(1);
    expect(countSyllables('running')).toBe(2);
    expect(countSyllables('')).toBe(0);
  });

  it('splits on sentence punctuation including CJK stops', () => {
    expect(splitSentences('One. Two! Three?')).toHaveLength(3);
  });
});

describe('near-duplicate sketches', () => {
  const base = 'the quick brown fox jumps over the lazy dog and then keeps running through the wide open field '.repeat(9);
  const edited = base.replace('lazy dog', 'sleepy cat');
  const unrelated = 'completely different words about entirely unrelated subjects such as marine biology and tidal patterns '.repeat(9);

  it('is deterministic', () => {
    expect(sketch(base)).toBe(sketch(base));
  });

  it('returns null for text too short to sketch meaningfully', () => {
    expect(sketch('one two three')).toBeNull();
  });

  it('produces a fixed-width hex sketch', () => {
    expect(sketch(base)).toMatch(/^[0-9a-f]{512}$/);
  });

  it('scores a document against itself as identical', () => {
    expect(similarity(sketch(base), sketch(base))).toBe(1);
  });

  it('separates a small edit from unrelated text by a wide margin', () => {
    // This is the case a 64-bit SimHash got wrong: it put a two-word edit
    // 13 bits away, indistinguishable from noise. Jaccard keeps them apart.
    expect(similarity(sketch(base), sketch(edited))).toBeGreaterThan(0.7);
    expect(similarity(sketch(base), sketch(unrelated))).toBeLessThan(0.1);
  });

  it('returns null rather than a number when a sketch is missing or malformed', () => {
    expect(similarity(null, sketch(base))).toBeNull();
    expect(similarity('abc', 'abcdef')).toBeNull();
  });

  it('clusters near-identical documents onto one representative', () => {
    const items = [
      { id: 1, sketch: sketch(base) },
      { id: 2, sketch: sketch(edited) },
      { id: 3, sketch: sketch(unrelated) },
    ];
    const clusters = clusterNearDuplicates(items, { threshold: 0.7 });
    expect(clusters.get(2)).toBe(1);
    expect(clusters.has(3)).toBe(false);
    expect(clusters.has(1)).toBe(false);
  });

  it('leaves documents alone when they are already exact duplicates', () => {
    const items = [{ id: 1, sketch: sketch(base) }, { id: 2, sketch: sketch(edited) }];
    const clusters = clusterNearDuplicates(items, { threshold: 0.7, skip: new Set([2]) });
    expect(clusters.size).toBe(0);
  });
});
