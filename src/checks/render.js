const clamp01 = value => Math.min(1, Math.max(0, value));

/**
 * Third-party blocked resources count at 0.3 weight: the site owner usually
 * cannot fix a CDN's robots.txt, and Googlebot tolerates a missing third-party
 * asset far better than a missing first-party stylesheet.
 */
function reachability(resources, type, config) {
  const matching = (resources?.list ?? []).filter(r => r.type === type);
  const total = matching.length;
  if (total === 0) return { ratio: 1, evidence: null, total, blocked: 0 };

  const blocked = matching.filter(r => r.blocked);
  if (!blocked.length) return { ratio: 1, evidence: null, total, blocked: 0 };

  const weighted = blocked.reduce(
    (sum, r) => sum + (r.isThirdParty ? config.scoring.thirdPartyWeight : 1),
    0,
  );
  return {
    ratio: clamp01(1 - weighted / total),
    total,
    blocked: blocked.length,
    evidence: {
      total,
      blocked: blocked.length,
      firstParty: blocked.filter(r => !r.isThirdParty).length,
      urls: blocked.slice(0, 10).map(r => ({ url: r.url, reason: r.blockReason, rule: r.matchedRule ?? null })),
    },
  };
}

export const renderChecks = {
  'resource.cssReachable': (facts, config) => {
    if (!facts.render?.attempted) return { applicable: false, ratio: 0, evidence: null };
    return reachability(facts.resources, 'stylesheet', config);
  },

  'resource.jsReachable': (facts, config) => {
    if (!facts.render?.attempted) return { applicable: false, ratio: 0, evidence: null };
    return reachability(facts.resources, 'script', config);
  },

  'render.noFatalError': facts => {
    if (!facts.render?.attempted) return { applicable: false, ratio: 0, evidence: null };
    const errors = facts.render.pageErrors ?? 0;
    const ratio = errors === 0 ? 1 : errors <= 2 ? 0.5 : 0;
    return {
      ratio,
      evidence: errors ? { pageErrors: errors, samples: (facts.render.errorSamples ?? []).slice(0, 3) } : null,
    };
  },

  'render.completed': facts => {
    if (!facts.render?.attempted) return { applicable: false, ratio: 0, evidence: null };
    const clean = facts.render.completed && !facts.render.fallbackUsed;
    return {
      ratio: clean ? 1 : 0,
      evidence: clean ? null : { fallbackUsed: !!facts.render.fallbackUsed, completed: !!facts.render.completed },
    };
  },
};
