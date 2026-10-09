import { FLAGS } from '../engine/botProbe.js';

const botsWithFlag = (facts, flag) => (facts.bots ?? []).filter(bot => bot.flags?.includes(flag));
const botsInTier = (bots, tier) => bots.filter(bot => bot.tier === tier).map(bot => bot.botKey);
const keys = bots => bots.map(bot => bot.botKey);

/**
 * Names the blocked bots, because "robots.txt blocks this URL" without saying
 * for whom reads as "blocked for everyone". The rule shown is the one that
 * blocked the listed bots — showing the page-level Googlebot `Allow: /` as the
 * reason GPTBot was blocked is worse than showing nothing.
 */
function blockEvidence(blocked, pageRule, googlebotBlocked) {
  const rules = [...new Set(blocked.map(bot => bot.matchedRule).filter(Boolean))];
  return {
    blockedFor: blocked.map(bot => bot.name ?? bot.botKey),
    matchedRule: pageRule ?? rules[0] ?? null,
    rules,
    botCount: blocked.length,
    googlebotBlocked,
  };
}

/**
 * Each detector returns evidence when it fires, or null. `checks` lists the
 * check ids whose lost points are attributed to this problem — severity drives
 * sort order and colour, never point loss, so the two stay decoupled and the
 * weights can be retuned without rewriting the taxonomy.
 */
export const DETECTORS = [
  {
    code: 'ROBOTS_DISALLOW',
    checks: ['robots.allowed'],
    detect: facts => {
      const blocked = botsWithFlag(facts, FLAGS.ROBOTS_DISALLOW);
      const pageDisallowed = facts.robots?.verdict === 'disallowed';
      // Critical means a search engine cannot crawl the page. A site that only
      // turns away GPTBot used to get this on every URL, with copy saying
      // nothing else mattered — AI_CRAWLERS_BLOCKED covers that case instead.
      if (!pageDisallowed && !blocked.some(bot => bot.tier === 'search')) return null;
      return { evidence: blockEvidence(blocked, pageDisallowed ? facts.robots.matchedRule : null, pageDisallowed), bots: keys(blocked) };
    },
  },
  {
    code: 'AI_CRAWLERS_BLOCKED',
    checks: [],
    advisory: true,
    detect: facts => {
      const blocked = botsWithFlag(facts, FLAGS.ROBOTS_DISALLOW);
      const searchBlocked = facts.robots?.verdict === 'disallowed' || blocked.some(bot => bot.tier === 'search');
      if (!blocked.length || searchBlocked) return null;
      return { evidence: blockEvidence(blocked, null, false), bots: keys(blocked) };
    },
  },
  {
    code: 'NOINDEX',
    checks: ['index.noNoindex'],
    detect: facts =>
      facts.index?.noindex
        ? { evidence: { metaRobots: facts.raw?.metaRobots ?? null, xRobotsTag: facts.index.xRobotsTag ?? null } }
        : null,
  },
  {
    code: 'CSS_BLOCKED',
    checks: ['resource.cssReachable'],
    detect: facts => {
      const blocked = (facts.resources?.list ?? []).filter(r => r.type === 'stylesheet' && r.blocked);
      if (!blocked.length) return null;
      return {
        evidence: {
          blocked: blocked.slice(0, 10).map(r => r.url),
          count: blocked.length,
          rule: blocked.find(r => r.matchedRule)?.matchedRule ?? null,
        },
        bots: (facts.bots ?? []).filter(b => b.renderEngine === 'chromium').map(b => b.botKey),
      };
    },
  },
  {
    code: 'JS_BLOCKED',
    checks: ['resource.jsReachable'],
    detect: facts => {
      const blocked = (facts.resources?.list ?? []).filter(r => r.type === 'script' && r.blocked);
      if (!blocked.length) return null;
      return {
        evidence: {
          blocked: blocked.slice(0, 10).map(r => r.url),
          count: blocked.length,
          rule: blocked.find(r => r.matchedRule)?.matchedRule ?? null,
        },
        bots: (facts.bots ?? []).filter(b => b.renderEngine === 'chromium').map(b => b.botKey),
      };
    },
  },
  {
    code: 'CLOAKING_SUSPECT',
    checks: ['parity.noCloaking'],
    detect: facts => {
      const suspects = botsWithFlag(facts, FLAGS.CLOAKING_SUSPECT);
      if (!suspects.length) return null;
      return {
        evidence: { bots: suspects.map(b => ({ botKey: b.botKey, lengthDeltaPct: b.lengthDeltaPct })) },
        bots: keys(suspects),
      };
    },
  },
  {
    code: 'HTTP_ERROR',
    checks: ['http.ok'],
    detect: facts => (facts.http?.status >= 400 ? { evidence: { status: facts.http.status } } : null),
  },
  {
    code: 'DNS_FAIL',
    checks: ['http.ok'],
    detect: facts => (facts.http?.error === 'DNS_FAIL' ? { evidence: { host: facts.host ?? null } } : null),
  },
  {
    code: 'TLS_ERROR',
    checks: ['tls.valid'],
    detect: facts => {
      if (facts.http?.error === 'TLS_ERROR') return { evidence: { error: 'TLS_ERROR' } };
      const tls = facts.tls;
      if (!tls || tls.probed === false || !tls.secure) return null;
      if (tls.authorized === false) return { evidence: { error: tls.error, issuer: tls.issuer } };
      return null;
    },
  },
  {
    code: 'REDIRECT_LOOP',
    checks: ['redirect.sane'],
    detect: facts =>
      facts.http?.error === 'REDIRECT_LOOP' ? { evidence: { chain: facts.http.redirectChain ?? [] } } : null,
  },
  {
    code: 'FETCH_FAILED',
    checks: ['http.ok'],
    detect: facts => {
      const error = facts.http?.error;
      if (!error || ['DNS_FAIL', 'TLS_ERROR', 'REDIRECT_LOOP'].includes(error)) return null;
      return { evidence: { error } };
    },
  },
  {
    code: 'JS_ONLY_CONTENT',
    checks: ['content.parity'],
    detect: facts => {
      if (facts.parity?.verdict !== 'csr-only') return null;
      const blind = (facts.bots ?? []).filter(bot => bot.contentBlind);
      return {
        evidence: {
          parityPct: facts.parity.parityPct,
          rawWords: facts.parity.wordRaw,
          renderedWords: facts.parity.wordRendered,
        },
        bots: keys(blind),
      };
    },
  },
  {
    code: 'PARTIAL_PARITY',
    checks: ['content.parity'],
    detect: facts =>
      facts.parity?.verdict === 'hybrid'
        ? { evidence: { parityPct: facts.parity.parityPct, missingWords: facts.parity.wordRendered - facts.parity.wordRaw } }
        : null,
  },
  {
    code: 'WAF_BLOCK_AI',
    checks: ['access.noWafBlock', 'parity.aiBots'],
    detect: facts => {
      const blocked = botsWithFlag(facts, FLAGS.WAF_BLOCK).filter(b => b.tier === 'ai');
      if (!blocked.length) return null;
      return { evidence: { statuses: [...new Set(blocked.map(b => b.httpStatus))] }, bots: keys(blocked) };
    },
  },
  {
    code: 'WAF_BLOCK_SEARCH',
    checks: ['access.noWafBlock', 'parity.searchBots'],
    detect: facts => {
      const blocked = botsWithFlag(facts, FLAGS.WAF_BLOCK).filter(b => b.tier === 'search');
      if (!blocked.length) return null;
      return { evidence: { statuses: [...new Set(blocked.map(b => b.httpStatus))] }, bots: keys(blocked) };
    },
  },
  {
    code: 'CHALLENGE_PAGE',
    checks: ['access.noWafBlock'],
    detect: facts => {
      const challenged = botsWithFlag(facts, FLAGS.CHALLENGE_PAGE);
      if (!challenged.length) return null;
      return { evidence: { count: challenged.length }, bots: keys(challenged) };
    },
  },
  {
    code: 'SOFT_404',
    checks: ['index.notSoft404'],
    detect: facts =>
      facts.index?.soft404?.isSoft404 ? { evidence: { reasons: facts.index.soft404.reasons } } : null,
  },
  {
    code: 'RATE_LIMITED',
    checks: ['access.noWafBlock'],
    detect: facts => {
      const limited = botsWithFlag(facts, FLAGS.RATE_LIMITED);
      if (!limited.length) return null;
      return { evidence: { count: limited.length }, bots: keys(limited) };
    },
  },
  {
    code: 'RENDER_TIMEOUT',
    checks: ['render.completed'],
    detect: facts =>
      facts.render?.attempted && facts.render.fallbackUsed
        ? { evidence: { timeoutMs: facts.render.timeoutMs ?? null } }
        : null,
  },
  {
    code: 'REDIRECT_CHAIN',
    checks: ['redirect.sane'],
    detect: facts =>
      (facts.http?.hops ?? 0) >= 2 ? { evidence: { hops: facts.http.hops, chain: facts.http.redirectChain } } : null,
  },
  {
    code: 'CANONICAL_MISMATCH',
    checks: ['index.canonicalValid'],
    detect: facts =>
      facts.index?.canonicalState === 'other' ? { evidence: { canonical: facts.raw?.canonical } } : null,
  },
  {
    code: 'CANONICAL_CROSS_DOMAIN',
    checks: ['index.canonicalValid'],
    detect: facts =>
      facts.index?.canonicalState === 'cross-domain' ? { evidence: { canonical: facts.raw?.canonical } } : null,
  },
  {
    code: 'THIN_CONTENT',
    checks: ['content.rawPresent'],
    detect: (facts, config) => {
      const words = facts.raw?.wordCount ?? 0;
      return words < config.scoring.thinContentWords
        ? { evidence: { rawWords: words, threshold: config.scoring.thinContentWords } }
        : null;
    },
  },
  {
    code: 'SLOW_TTFB',
    checks: ['perf.ttfb'],
    detect: (facts, config) => {
      const ttfb = facts.timing?.ttfbMs;
      return ttfb > config.scoring.slowTtfbMs ? { evidence: { ttfbMs: ttfb, threshold: config.scoring.slowTtfbMs } } : null;
    },
  },
  {
    code: 'JS_FATAL_ERROR',
    checks: ['render.noFatalError'],
    detect: facts =>
      (facts.render?.pageErrors ?? 0) > 0
        ? { evidence: { pageErrors: facts.render.pageErrors, samples: (facts.render.errorSamples ?? []).slice(0, 3) } }
        : null,
  },
  {
    code: 'DUPLICATE_TITLE',
    checks: ['meta.title'],
    detect: facts =>
      facts.duplicates?.title ? { evidence: { title: facts.raw?.title, sharedWith: facts.duplicates.titleCount ?? null } } : null,
  },
  {
    code: 'DUPLICATE_H1',
    checks: [],
    detect: facts =>
      facts.duplicates?.h1 ? { evidence: { h1: facts.raw?.h1, sharedWith: facts.duplicates.h1Count ?? null } } : null,
  },
  {
    code: 'DUPLICATE_META_DESC',
    checks: [],
    advisory: true,
    detect: facts =>
      facts.duplicates?.metaDescription
        ? { evidence: { metaDescription: facts.raw?.metaDescription, sharedWith: facts.duplicates.metaDescriptionCount ?? null } }
        : null,
  },
  {
    code: 'MIXED_CONTENT',
    checks: [],
    detect: facts => {
      const mixed = facts.raw?.mixedContent ?? [];
      return mixed.length ? { evidence: { count: mixed.length, samples: mixed.slice(0, 5) } } : null;
    },
  },
  {
    code: 'NO_H1',
    checks: ['content.h1Present'],
    detect: facts => ((facts.raw?.h1Count ?? 0) === 0 ? { evidence: {} } : null),
  },
  {
    code: 'MULTIPLE_H1',
    checks: ['content.h1Present'],
    detect: facts =>
      (facts.raw?.h1Count ?? 0) > 1 ? { evidence: { h1Count: facts.raw.h1Count, headings: facts.raw.headings?.h1?.slice(0, 4) } } : null,
  },
  {
    code: 'MISSING_TITLE',
    checks: ['meta.title'],
    detect: facts => (facts.raw?.title ? null : { evidence: {} }),
  },
  {
    code: 'TITLE_LENGTH',
    checks: ['meta.title'],
    detect: (facts, config) => {
      const title = facts.raw?.title;
      if (!title) return null;
      const { titleMinChars, titleMaxChars } = config.scoring;
      const length = title.length;
      return length < titleMinChars || length > titleMaxChars
        ? { evidence: { length, min: titleMinChars, max: titleMaxChars } }
        : null;
    },
  },
  {
    code: 'MISSING_META_DESC',
    checks: ['meta.description'],
    detect: facts => (facts.raw?.metaDescription ? null : { evidence: {} }),
  },
  {
    code: 'NOT_IN_SITEMAP',
    checks: ['index.inSitemap'],
    detect: facts =>
      facts.index?.sitemapAvailable && !facts.index?.inSitemap ? { evidence: {} } : null,
  },
  {
    code: 'NO_SITEMAP',
    checks: [],
    detect: facts => (facts.index?.sitemapAvailable === false ? { evidence: { domain: facts.host ?? null } } : null),
  },
  {
    code: 'JSONLD_INVALID',
    checks: ['structure.jsonld'],
    detect: facts => {
      const invalid = (facts.raw?.jsonld ?? []).filter(block => !block.valid);
      return invalid.length ? { evidence: { count: invalid.length, errors: invalid.map(b => b.error).slice(0, 3) } } : null;
    },
  },
  {
    code: 'JSONLD_MISSING',
    checks: ['structure.jsonld'],
    detect: facts => ((facts.raw?.jsonld ?? []).length === 0 ? { evidence: {} } : null),
  },
  {
    code: 'IMG_NO_ALT',
    checks: ['structure.imgAlt'],
    detect: facts => {
      const missing = facts.raw?.images?.missingAlt ?? 0;
      return missing ? { evidence: { missingAlt: missing, total: facts.raw.images.total } } : null;
    },
  },
  {
    code: 'HREFLANG_INVALID',
    checks: ['structure.hreflang'],
    detect: (facts, config, checkResults) => {
      const result = checkResults.get('structure.hreflang');
      if (!result || result.ratio >= 1 || !(facts.raw?.hreflang ?? []).length) return null;
      return { evidence: result.evidence ?? {} };
    },
  },
  {
    code: 'FEW_INTERNAL_LINKS',
    checks: ['structure.internalLinks'],
    detect: (facts, config) => {
      const links = facts.raw?.links?.sameOriginCount ?? 0;
      return links < config.scoring.minInternalLinks
        ? { evidence: { sameOriginLinks: links, target: config.scoring.minInternalLinks } }
        : null;
    },
  },
  {
    code: 'SOCIAL_PREVIEW_BROKEN',
    checks: [],
    detect: facts => {
      const social = (facts.bots ?? []).filter(bot => bot.tier === 'social');
      const blockedSocial = social.filter(bot => bot.outcome === 'blocked');
      const og = facts.raw?.og ?? {};
      const missingOg = !og.title && !og.image;
      if (!blockedSocial.length && !missingOg) return null;
      return {
        evidence: { blockedBots: keys(blockedSocial), missingOgTags: missingOg },
        bots: blockedSocial.length ? keys(blockedSocial) : botsInTier(social, 'social'),
      };
    },
  },
];

