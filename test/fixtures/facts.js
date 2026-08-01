/**
 * Deterministic facts fixture. Every scoring test starts from a healthy page —
 * healthy against the advisory layer too, so a test asserting "no problems"
 * genuinely means the page is clean rather than that the check never ran.
 */
export function makeSignals(overrides = {}) {
  return {
    head: {
      titleCount: 1, canonicalCount: 1, descriptionCount: 1, viewportCount: 1,
      charsetCount: 1, robotsMetaCount: 0, orphanedMeta: [], baseHref: null,
      metaRefresh: null, hasFavicon: true, preconnects: 1,
      prev: null, next: null, amphtml: null, mobileAlternate: null,
    },
    duplicateIds: [],
    emptyHeadings: [],
    deprecatedTags: [],
    inlineStyles: 2,
    inlineScripts: 1,
    iframes: 0,
    forms: { total: 1, insecureAction: 0 },
    anchors: {
      empty: 0, emptySamples: [], generic: 0, genericSamples: [],
      internalNofollow: 0, blankUnsafe: 0, blankUnsafeSamples: [],
      protocolRelative: 0, insecureInternal: 0,
    },
    images: {
      total: 4, missingDimensions: 0, lazy: 3, withSrcset: 4,
      legacyFormat: 0, altTooLong: 0, decorative: 0, sources: [],
    },
    schema: {
      blocks: [{ types: ['Article'], properties: ['headline', 'url'], emptyProperties: [], url: 'https://example.com/page' }],
      microdata: 0,
      rdfa: 0,
    },
    placeholderText: null,
    metaKeywords: null,
    generator: null,
    ...overrides,
  };
}

export function makeRawFacts(overrides = {}) {
  return {
    title: 'Deterministic fixture page for scoring tests',
    metaDescription: 'A fixture page with a meta description that sits comfortably inside the fifty to one sixty range.',
    metaRobots: null,
    metaRobotsList: [],
    canonical: 'https://example.com/page',
    canonicalRaw: 'https://example.com/page',
    hreflang: [],
    headings: { h1: ['Fixture heading'], h2: ['First section', 'Second section'], h3: [], h4: [], h5: [], h6: [] },
    h1: 'Fixture heading',
    h1Count: 1,
    jsonld: [{ valid: true, types: ['Article'], hasType: true, bytes: 120 }],
    links: { total: 12, nofollow: 0, sameOrigin: [], sameOriginCount: 9, external: [], externalCount: 3 },
    images: { total: 4, missingAlt: 0 },
    og: { title: 'Fixture', description: 'Fixture', image: 'https://example.com/og.png', url: null, type: 'article' },
    twitter: { card: 'summary', title: null, image: null },
    mixedContent: [],
    hasNoscript: false,
    scriptCount: 3,
    stylesheetCount: 2,
    // Advisory-clean by default, so a test asserting "no problems" means it.
    lang: 'en-GB',
    viewport: 'width=device-width, initial-scale=1',
    charset: 'utf-8',
    htmlBytes: 48000,
    renderBlockingScripts: 0,
    jsonldTypes: ['Article', 'BreadcrumbList'],
    text: 'word '.repeat(600).trim(),
    wordCount: 600,
    paragraphs: [{ text: 'A substantial paragraph of body copy.', words: 30 }],
    textSample: 'word word word',
    readability: {
      flesch: 62.4, words: 600, sentences: 40, wordsPerSentence: 15,
      syllablesPerWord: 1.5, longSentences: 0, longestSentenceWords: 22,
    },
    simhash: '0123456789abcdef',
    signals: makeSignals(overrides.signals ?? {}),
    ...overrides,
  };
}

export function makeBot(overrides = {}) {
  return {
    botKey: 'googlebot-smartphone',
    name: 'Googlebot Smartphone',
    tier: 'search',
    renderEngine: 'chromium',
    probeMode: 'http',
    robotsVerdict: 'allowed',
    matchedRule: null,
    httpStatus: 200,
    contentLength: 4200,
    bodyHash: 'a'.repeat(64),
    elapsedMs: 210,
    outcome: 'ok',
    contentBlind: false,
    matchesBaseline: true,
    lengthDeltaPct: 0,
    flags: [],
    error: null,
    ...overrides,
  };
}

export function makeFacts(overrides = {}) {
  const raw = makeRawFacts(overrides.raw ?? {});
  const rendered = overrides.rendered === null ? null : makeRawFacts({ wordCount: 640, ...(overrides.rendered ?? {}) });

  const base = {
    url: 'https://example.com/page',
    finalUrl: 'https://example.com/page',
    host: 'example.com',
    robots: { verdict: 'allowed', matchedRule: null, exists: true },
    http: {
      status: 200,
      ok: true,
      contentType: 'text/html; charset=utf-8',
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-encoding': 'br',
        'cache-control': 'public, max-age=0, s-maxage=3600',
        etag: '"fixture-etag"',
        'strict-transport-security': 'max-age=31536000; includeSubDomains',
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'SAMEORIGIN',
        'content-security-policy': "default-src 'self'",
        'referrer-policy': 'strict-origin-when-cross-origin',
        'permissions-policy': 'camera=(), microphone=()',
      },
      setCookies: [],
      redirectChain: [],
      hops: 0,
      error: null,
      truncated: false,
    },
    timing: { ttfbMs: 320, domReadyMs: 900, loadMs: 1400, totalMs: 1600 },
    tls: {
      probed: true,
      secure: true,
      authorized: true,
      error: null,
      version: 'TLSv1.3',
      issuer: 'Fixture CA',
      expiresAt: '2099-01-01T00:00:00.000Z',
      daysToExpiry: 900,
      httpVersion: 'HTTP/2',
    },
    raw,
    rendered,
    parity: {
      wordRaw: 600,
      wordRendered: 640,
      parityPct: 93.8,
      verdict: 'ssr',
      linkRaw: 9,
      linkRendered: 9,
      linkDelta: 0,
      titleMatch: true,
      h1Match: true,
      jsonldRaw: 1,
      jsonldRendered: 1,
      mainInRawRatio: 1,
      mainInRawFound: 1,
      mainInRawChecked: 1,
    },
    resources: {
      list: [
        { url: 'https://example.com/a.css', type: 'stylesheet', blocked: false, isThirdParty: false, blockReason: null, matchedRule: null },
        { url: 'https://example.com/a.js', type: 'script', blocked: false, isThirdParty: false, blockReason: null, matchedRule: null },
      ],
    },
    render: { attempted: true, completed: true, fallbackUsed: false, consoleErrors: 0, pageErrors: 0, errorSamples: [], timeoutMs: 30000 },
    index: {
      noindex: false,
      xRobotsTag: null,
      canonicalState: 'self',
      inSitemap: true,
      sitemapAvailable: true,
      soft404: { isSoft404: false, reasons: [] },
    },
    bots: [
      makeBot(),
      makeBot({ botKey: 'chrome-baseline', name: 'Chrome', tier: 'control', robotsVerdict: 'no-robots' }),
      makeBot({ botKey: 'gptbot', name: 'GPTBot', tier: 'ai', renderEngine: 'none' }),
      makeBot({ botKey: 'claudebot', name: 'ClaudeBot', tier: 'ai', renderEngine: 'none' }),
      makeBot({ botKey: 'google-extended', name: 'Google-Extended', tier: 'ai', renderEngine: 'none', probeMode: 'robots-only', httpStatus: null, flags: ['ROBOTS_ONLY'] }),
      makeBot({ botKey: 'twitterbot', name: 'Twitterbot', tier: 'social', renderEngine: 'none' }),
    ],
    duplicates: { title: false, h1: false },
  };

  return {
    ...base,
    ...overrides,
    raw,
    rendered,
    http: { ...base.http, ...(overrides.http ?? {}) },
    index: { ...base.index, ...(overrides.index ?? {}) },
    render: { ...base.render, ...(overrides.render ?? {}) },
    parity: overrides.parity === null ? null : { ...base.parity, ...(overrides.parity ?? {}) },
    tls: { ...base.tls, ...(overrides.tls ?? {}) },
    timing: { ...base.timing, ...(overrides.timing ?? {}) },
    resources: overrides.resources ?? base.resources,
    bots: overrides.bots ?? base.bots,
    duplicates: { ...base.duplicates, ...(overrides.duplicates ?? {}) },
    robots: { ...base.robots, ...(overrides.robots ?? {}) },
  };
}
