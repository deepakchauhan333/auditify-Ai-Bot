import { describe, it, expect } from 'vitest';
import { score, gradeFor, HARD_FAIL_CAP } from '../src/scoring/scorer.js';
import { getWeights, validateWeights, WeightsError } from '../src/scoring/weights.js';
import { CHECKS } from '../src/checks/index.js';
import { makeFacts, makeBot } from './fixtures/facts.js';

const weights = getWeights();

describe('weights.json', () => {
  it('sums to exactly 100', () => {
    expect(weights.categories.reduce((sum, c) => sum + c.weight, 0)).toBe(100);
  });

  it('gives every category check points that sum to its weight', () => {
    for (const category of weights.categories) {
      const total = category.checks.reduce((sum, c) => sum + c.points, 0);
      expect(`${category.id}=${total}`).toBe(`${category.id}=${category.weight}`);
    }
  });

  it('references only implemented checks, and implements no orphans', () => {
    const declared = weights.categories.flatMap(c => c.checks.map(check => check.id)).sort();
    expect(declared).toEqual(Object.keys(CHECKS).sort());
  });

  it('rejects a weights file that does not sum to 100', () => {
    const broken = structuredClone(weights);
    broken.categories[0].weight = 30;
    expect(() => validateWeights(broken)).toThrow(WeightsError);
  });
});

describe('determinism', () => {
  it('produces byte-identical output over 100 runs', () => {
    const facts = makeFacts();
    const first = JSON.stringify(score(facts));
    for (let i = 0; i < 100; i++) {
      expect(JSON.stringify(score(makeFacts()))).toBe(first);
    }
  });

  it('does not mutate the facts it is given', () => {
    const facts = makeFacts();
    const before = JSON.stringify(facts);
    score(facts);
    expect(JSON.stringify(facts)).toBe(before);
  });
});

describe('scoring a healthy page', () => {
  const result = score(makeFacts());

  it('scores near the top of the range', () => {
    expect(result.score).toBeGreaterThanOrEqual(90);
    expect(result.grade).toBe('excellent');
    expect(result.blocked).toBe(false);
  });

  it('reports every category with earned never exceeding max', () => {
    expect(result.categories).toHaveLength(6);
    for (const category of result.categories) {
      expect(category.earned).toBeLessThanOrEqual(category.max);
      expect(category.max).toBe(category.weight);
    }
  });

  it('totals 100 available points when every check applies', () => {
    expect(result.max).toBe(100);
  });
});

describe('hard-fail override', () => {
  it('caps a robots-disallowed page at 20 and keeps the raw score', () => {
    const result = score(makeFacts({ robots: { verdict: 'disallowed', matchedRule: 'Disallow: /' } }));
    expect(result.blocked).toBe(true);
    expect(result.blockReason).toBe('ROBOTS_DISALLOW');
    expect(result.score).toBeLessThanOrEqual(HARD_FAIL_CAP);
    expect(result.rawScore).toBeGreaterThan(result.score);
    expect(result.grade).toBe('critical');
  });

  it('caps a noindex page at 20', () => {
    const result = score(makeFacts({ index: { noindex: true, xRobotsTag: 'noindex' } }));
    expect(result.blocked).toBe(true);
    expect(result.blockReason).toBe('NOINDEX');
    expect(result.score).toBeLessThanOrEqual(HARD_FAIL_CAP);
  });

  it('caps a 4xx page at 20', () => {
    const result = score(makeFacts({ http: { status: 404, ok: false } }));
    expect(result.blocked).toBe(true);
    expect(result.blockReason).toBe('HTTP_ERROR');
    expect(result.score).toBeLessThanOrEqual(HARD_FAIL_CAP);
  });

  it('does not trigger on a 304', () => {
    expect(score(makeFacts({ http: { status: 304 } })).blocked).toBe(false);
  });

  /**
   * A URL with no status fails only the checks that need a response — a little
   * under half the total — so without this it scored in the fifties and read as
   * "needs-work" for a hostname that does not exist.
   */
  describe('a URL that never responded', () => {
    const unreachable = error => makeFacts({
      http: { status: null, ok: false, error },
      timing: { ttfbMs: null, domReadyMs: null, loadMs: null, totalMs: null },
      rendered: null,
      parity: null,
      render: { attempted: false, completed: false, fallbackUsed: false, consoleErrors: 0, pageErrors: 0, errorSamples: [] },
      resources: { list: [] },
      raw: { wordCount: 0, text: '', title: null, h1: null, h1Count: 0, metaDescription: null, jsonld: [], links: { total: 0, sameOriginCount: 0, externalCount: 0, nofollow: 0, sameOrigin: [], external: [] }, images: { total: 0, missingAlt: 0 }, hreflang: [], canonical: null, mixedContent: [] },
    });

    for (const error of ['DNS_FAIL', 'REDIRECT_LOOP', 'TIMEOUT', 'CONNECTION_REFUSED']) {
      it(`caps a ${error} URL at 20 and names the reason`, () => {
        const result = score(unreachable(error));
        expect(result.blocked).toBe(true);
        expect(result.blockReason).toBe(error);
        expect(result.score).toBeLessThanOrEqual(HARD_FAIL_CAP);
        expect(result.grade).toBe('critical');
      });
    }

    it('reports the matching problem code', () => {
      expect(score(unreachable('DNS_FAIL')).problems.map(p => p.code)).toContain('DNS_FAIL');
      expect(score(unreachable('TIMEOUT')).problems.map(p => p.code)).toContain('FETCH_FAILED');
      expect(score(unreachable('REDIRECT_LOOP')).problems.map(p => p.code)).toContain('REDIRECT_LOOP');
    });
  });
});

describe('quick mode — render checks are excluded, not failed', () => {
  const quick = score(makeFacts({
    rendered: null,
    parity: null,
    render: { attempted: false, completed: false, fallbackUsed: false, consoleErrors: 0, pageErrors: 0, errorSamples: [] },
    resources: { list: [] },
  }));

  it('drops the render category and parity checks from the denominator', () => {
    const render = quick.categories.find(c => c.id === 'render');
    expect(render.max).toBe(0);
    expect(render.earned).toBe(0);
    expect(quick.max).toBeLessThan(100);
  });

  it('still scores the page highly rather than punishing it for not rendering', () => {
    expect(quick.score).toBeGreaterThanOrEqual(90);
  });
});

describe('non-HTML files are judged as files, not as broken pages', () => {
  const pdf = score(makeFacts({
    http: { contentType: 'application/pdf' },
    raw: { title: null, metaDescription: null, h1Count: 0, h1: null, jsonld: [], wordCount: 0 },
  }));

  it('reports none of the page-only problems a PDF cannot have', () => {
    const codes = pdf.problems.map(p => p.code);
    for (const code of ['MISSING_TITLE', 'NO_H1', 'THIN_CONTENT', 'MISSING_META_DESC', 'SOFT_404', 'JSONLD_MISSING']) {
      expect(codes).not.toContain(code);
    }
    expect(pdf.problems.every(p => !p.advisory)).toBe(true);
  });

  it('scores it on access and indexability alone', () => {
    const applicable = pdf.categories.flatMap(c => c.checks).filter(c => c.applicable).map(c => c.id);
    expect(applicable).toContain('http.ok');
    expect(applicable).not.toContain('meta.title');
    expect(pdf.score).toBeGreaterThanOrEqual(90);
  });

  it('still reports a file that search engines cannot reach', () => {
    const blocked = score(makeFacts({ http: { contentType: 'application/pdf' }, robots: { verdict: 'disallowed', matchedRule: 'Disallow: /' } }));
    expect(blocked.problems.map(p => p.code)).toContain('ROBOTS_DISALLOW');
  });
});

describe('problem detection', () => {
  it('fires JS_ONLY_CONTENT and marks the blind bots', () => {
    const facts = makeFacts({
      parity: { parityPct: 4.2, verdict: 'csr-only', wordRaw: 27, wordRendered: 640 },
      bots: [
        makeBot(),
        makeBot({ botKey: 'gptbot', tier: 'ai', renderEngine: 'none', contentBlind: true, outcome: 'blind', flags: ['CONTENT_BLIND'] }),
      ],
    });
    const result = score(facts);
    const problem = result.problems.find(p => p.code === 'JS_ONLY_CONTENT');
    expect(problem).toBeDefined();
    expect(problem.severity).toBe('high');
    expect(problem.affectedBots).toContain('gptbot');
    expect(problem.pointsLost).toBeGreaterThan(0);
  });

  it('fires CSS_BLOCKED with the blocking rule as evidence', () => {
    const facts = makeFacts({
      resources: {
        list: [
          { url: 'https://example.com/a.css', type: 'stylesheet', blocked: true, isThirdParty: false, blockReason: 'robots-disallow', matchedRule: 'Disallow: /assets/' },
          { url: 'https://example.com/b.css', type: 'stylesheet', blocked: false, isThirdParty: false, blockReason: null, matchedRule: null },
        ],
      },
    });
    const result = score(facts);
    const problem = result.problems.find(p => p.code === 'CSS_BLOCKED');
    expect(problem.severity).toBe('critical');
    expect(problem.evidence.rule).toBe('Disallow: /assets/');
    expect(result.categories.find(c => c.id === 'render').earned).toBeLessThan(20);
  });

  it('weights a third-party blocked resource at 0.3', () => {
    const first = score(makeFacts({
      resources: { list: [{ url: 'https://cdn.other.com/a.css', type: 'stylesheet', blocked: true, isThirdParty: true, blockReason: 'robots-disallow', matchedRule: null }] },
    }));
    const second = score(makeFacts({
      resources: { list: [{ url: 'https://example.com/a.css', type: 'stylesheet', blocked: true, isThirdParty: false, blockReason: 'robots-disallow', matchedRule: null }] },
    }));
    const cssOf = result => result.categories.find(c => c.id === 'render').checks.find(c => c.id === 'resource.cssReachable');
    expect(cssOf(first).earned).toBeGreaterThan(cssOf(second).earned);
    expect(cssOf(first).ratio).toBeCloseTo(0.7, 5);
    expect(cssOf(second).ratio).toBe(0);
  });

  /**
   * A bot that receives 403 gets a short error page — ~100% shorter than the
   * baseline. Reporting that as cloaking accuses the site of a spam-policy
   * violation for what is really a WAF block.
   */
  it('does not accuse a WAF-blocked bot of cloaking', () => {
    const facts = makeFacts({
      bots: [
        makeBot({ botKey: 'chrome-baseline', tier: 'control', httpStatus: 200, contentLength: 120000 }),
        makeBot({
          botKey: 'gptbot', tier: 'ai', renderEngine: 'none',
          httpStatus: 403, contentLength: 20, outcome: 'blocked',
          bodyHash: 'b'.repeat(64), lengthDeltaPct: 99.98,
          matchesBaseline: false, flags: ['WAF_BLOCK', 'STATUS_DIVERGENCE'],
        }),
      ],
    });
    const codes = score(facts).problems.map(p => p.code);
    expect(codes).toContain('WAF_BLOCK_AI');
    expect(codes).not.toContain('CLOAKING_SUSPECT');
  });

  it('reports the rule that blocked the bots, not the page-level Googlebot rule', () => {
    const facts = makeFacts({
      // Googlebot is allowed by `Allow: /`; GPTBot is blocked by its own group.
      robots: { verdict: 'allowed', matchedRule: 'Allow: /' },
      bots: [
        makeBot(),
        makeBot({
          botKey: 'gptbot', name: 'GPTBot', tier: 'ai', renderEngine: 'none', robotsVerdict: 'disallowed',
          matchedRule: 'Disallow: /', httpStatus: null, outcome: 'blocked', flags: ['ROBOTS_DISALLOW'],
        }),
      ],
    });
    const problems = score(facts).problems;
    // Only an AI crawler is blocked, so this is not the critical search-engine block.
    expect(problems.map(p => p.code)).not.toContain('ROBOTS_DISALLOW');
    const problem = problems.find(p => p.code === 'AI_CRAWLERS_BLOCKED');
    expect(problem.severity).toBe('medium');
    expect(problem.evidence.matchedRule).toBe('Disallow: /');
    expect(problem.evidence.googlebotBlocked).toBe(false);
    expect(problem.evidence.blockedFor).toEqual(['GPTBot']);
    expect(problem.affectedBots).toEqual(['gptbot']);
  });

  it('keeps the robots block critical when a search engine is the one blocked', () => {
    const facts = makeFacts({
      robots: { verdict: 'allowed', matchedRule: 'Allow: /' },
      bots: [
        makeBot(),
        makeBot({
          botKey: 'bingbot-desktop', name: 'Bingbot Desktop', tier: 'search', robotsVerdict: 'disallowed',
          matchedRule: 'Disallow: /', httpStatus: null, outcome: 'blocked', flags: ['ROBOTS_DISALLOW'],
        }),
      ],
    });
    const problems = score(facts).problems;
    const problem = problems.find(p => p.code === 'ROBOTS_DISALLOW');
    expect(problem.severity).toBe('critical');
    expect(problem.evidence.blockedFor).toEqual(['Bingbot Desktop']);
    expect(problems.map(p => p.code)).not.toContain('AI_CRAWLERS_BLOCKED');
  });

  it('sorts scored problems before advisories, worst first within each', () => {
    const facts = makeFacts({
      index: { noindex: true },
      raw: { title: null, metaDescription: null, h1Count: 0, h1: null, jsonld: [] },
    });
    const problems = score(facts).problems;
    const order = { critical: 0, high: 1, medium: 2, low: 3 };

    // Advisories carry 0 points, so they are grouped after the scored problems
    // rather than interleaved by severity — otherwise a low-severity scored
    // problem would sort below a high-severity zero-point one.
    const advisoryFlags = problems.map(p => Number(p.advisory));
    expect(advisoryFlags).toEqual([...advisoryFlags].sort((a, b) => a - b));

    for (const advisory of [false, true]) {
      const group = problems.filter(p => p.advisory === advisory).map(p => order[p.severity]);
      expect(group).toEqual([...group].sort((a, b) => a - b));
    }
  });

  it('reports nothing at all on a clean page — scored or advisory', () => {
    expect(score(makeFacts()).problems.map(p => p.code)).toEqual([]);
  });

  it('can be asked for scored problems only', () => {
    const facts = makeFacts({ raw: { viewport: null, lang: null } });
    const withAdvisories = score(facts).problems.map(p => p.code);
    const scoredOnly = score(facts, { advisories: false }).problems.map(p => p.code);

    expect(withAdvisories).toContain('MISSING_VIEWPORT');
    expect(scoredOnly).not.toContain('MISSING_VIEWPORT');
    expect(scoredOnly).toEqual([]);
  });
});

/**
 * Advisories widen what the tool reports without touching the score, so the
 * documented 0–100 model stays comparable scan over scan.
 */
describe('advisory layer', () => {
  it('flags a title the site HTML-encoded twice, and leaves a normal ampersand alone', () => {
    // The parser has already decoded once, so "&amp;" here means "&amp;amp;" in the source.
    const doubled = score(makeFacts({ raw: { title: 'Crypto Casino &amp; Sportsbook' } })).problems;
    expect(doubled.find(p => p.code === 'ENCODED_ENTITY_IN_SNIPPET')?.evidence).toEqual({ title: 'Crypto Casino &amp; Sportsbook' });
    const plain = score(makeFacts({ raw: { title: 'Crypto Casino & Sportsbook' } })).problems;
    expect(plain.map(p => p.code)).not.toContain('ENCODED_ENTITY_IN_SNIPPET');
  });

  it('never changes the score', () => {
    const clean = makeFacts();
    const withIssues = makeFacts({
      raw: { viewport: null, lang: null, renderBlockingScripts: 9, jsonldTypes: [] },
      http: { headers: { 'content-type': 'text/html' } },
    });

    const scoredCodes = score(withIssues).problems.filter(p => !p.advisory).map(p => p.code);
    expect(scoredCodes).toEqual([]);
    expect(score(withIssues).score).toBe(score(clean).score);
  });

  it('carries zero points and is flagged as advisory', () => {
    const result = score(makeFacts({ raw: { viewport: null } }));
    const advisory = result.problems.find(p => p.code === 'MISSING_VIEWPORT');
    expect(advisory).toMatchObject({ advisory: true, pointsLost: 0 });
  });

  it('sorts advisories after every scored problem', () => {
    const result = score(makeFacts({ index: { noindex: true }, raw: { viewport: null, lang: null } }));
    const firstAdvisory = result.problems.findIndex(p => p.advisory);
    const lastScored = result.problems.map(p => p.advisory).lastIndexOf(false);
    expect(firstAdvisory).toBeGreaterThan(lastScored);
  });

  it('detects a heading level skip', () => {
    const result = score(makeFacts({
      raw: { headings: { h1: ['Title'], h2: [], h3: ['Sub'], h4: [], h5: [], h6: [] } },
    }));
    const advisory = result.problems.find(p => p.code === 'HEADING_SKIP');
    expect(advisory.evidence.skipped).toEqual(['h1 → h3']);
  });

  it('does not flag compression on a small response', () => {
    const codes = score(makeFacts({
      raw: { htmlBytes: 4000 },
      http: { headers: { 'content-type': 'text/html', 'cache-control': 'public, max-age=60' } },
    })).problems.map(p => p.code);
    expect(codes).not.toContain('NO_COMPRESSION');
  });

  it('flags uncompressed HTML once it is worth compressing', () => {
    const codes = score(makeFacts({
      raw: { htmlBytes: 120000 },
      http: { headers: { 'content-type': 'text/html', 'cache-control': 'public, max-age=60' } },
    })).problems.map(p => p.code);
    expect(codes).toContain('NO_COMPRESSION');
  });

  it('every advisory carries a definition with fix steps and a search query', async () => {
    const { ADVISORY_CODES, PROBLEM_DEFS } = await import('../src/scoring/problemDetector.js');
    for (const code of ADVISORY_CODES) {
      const definition = PROBLEM_DEFS[code];
      expect(`${code}:defined`).toBe(`${code}:${definition ? 'defined' : 'missing'}`);
      expect(definition.how.length).toBeGreaterThan(0);
      expect(definition.searchQuery.length).toBeGreaterThan(0);
      expect(definition.cause.length).toBeGreaterThan(0);
    }
  });
});

describe('parity.aiBots', () => {
  it('counts a blind-but-allowed AI bot as a failure', () => {
    const facts = makeFacts({
      bots: [
        makeBot({ botKey: 'gptbot', tier: 'ai', renderEngine: 'none', contentBlind: true, outcome: 'blind' }),
        makeBot({ botKey: 'claudebot', tier: 'ai', renderEngine: 'none' }),
      ],
    });
    const check = score(facts).categories.find(c => c.id === 'parity').checks.find(c => c.id === 'parity.aiBots');
    expect(check.ratio).toBe(0.5);
  });

  it('counts a robots-only profile on its robots verdict alone', () => {
    const facts = makeFacts({
      bots: [makeBot({ botKey: 'google-extended', tier: 'ai', probeMode: 'robots-only', httpStatus: null })],
    });
    const check = score(facts).categories.find(c => c.id === 'parity').checks.find(c => c.id === 'parity.aiBots');
    expect(check.ratio).toBe(1);
  });
});

describe('grade bands', () => {
  it('maps scores to the documented bands', () => {
    expect(gradeFor(100)).toBe('excellent');
    expect(gradeFor(90)).toBe('excellent');
    expect(gradeFor(89)).toBe('good');
    expect(gradeFor(75)).toBe('good');
    expect(gradeFor(74)).toBe('needs-work');
    expect(gradeFor(50)).toBe('needs-work');
    expect(gradeFor(49)).toBe('poor');
    expect(gradeFor(25)).toBe('poor');
    expect(gradeFor(24)).toBe('critical');
    expect(gradeFor(0)).toBe('critical');
  });
});
