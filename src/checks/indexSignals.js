const CANONICAL_RATIOS = {
  self: 1,
  other: 0.6,
  'cross-domain': 0.2,
  missing: 0.5,
  malformed: 0,
};

export const indexChecks = {
  'index.noNoindex': facts => {
    const noindex = !!facts.index?.noindex;
    return {
      ratio: noindex ? 0 : 1,
      evidence: noindex
        ? { metaRobots: facts.raw?.metaRobots ?? null, xRobotsTag: facts.index?.xRobotsTag ?? null }
        : null,
    };
  },

  'index.canonicalValid': facts => {
    const state = facts.index?.canonicalState ?? 'missing';
    const ratio = CANONICAL_RATIOS[state] ?? 0;
    return {
      ratio,
      evidence: ratio === 1 ? null : { canonicalState: state, canonical: facts.raw?.canonical ?? null },
    };
  },

  'index.inSitemap': facts => {
    const inSitemap = !!facts.index?.inSitemap;
    return {
      ratio: inSitemap ? 1 : 0,
      evidence: inSitemap ? null : { sitemapAvailable: !!facts.index?.sitemapAvailable },
    };
  },

  'index.notSoft404': facts => {
    const soft = facts.index?.soft404;
    const isSoft = !!soft?.isSoft404;
    return { ratio: isSoft ? 0 : 1, evidence: isSoft ? { reasons: soft.reasons } : null };
  },
};
