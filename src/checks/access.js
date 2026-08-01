import { FLAGS } from '../engine/botProbe.js';

const OK_STATUSES = new Set([200, 304]);
const BLOCKING_FLAGS = new Set([FLAGS.WAF_BLOCK, FLAGS.RATE_LIMITED, FLAGS.CHALLENGE_PAGE]);

export const accessChecks = {
  'robots.allowed': facts => {
    const verdict = facts.robots?.verdict ?? 'no-robots';
    const allowed = verdict !== 'disallowed';
    return {
      ratio: allowed ? 1 : 0,
      evidence: allowed ? null : { verdict, matchedRule: facts.robots?.matchedRule ?? null, token: 'Googlebot' },
    };
  },

  'http.ok': facts => {
    const status = facts.http?.status ?? null;
    if (status === null) {
      return { ratio: 0, evidence: { error: facts.http?.error ?? 'NO_RESPONSE' } };
    }
    return { ratio: OK_STATUSES.has(status) ? 1 : 0, evidence: { status } };
  },

  'access.noWafBlock': facts => {
    const offenders = (facts.bots ?? []).filter(bot => bot.flags?.some(flag => BLOCKING_FLAGS.has(flag)));
    if (!offenders.length) return { ratio: 1, evidence: null };
    return {
      ratio: 0,
      evidence: {
        blockedBots: offenders.map(b => b.botKey).slice(0, 12),
        statuses: [...new Set(offenders.map(b => b.httpStatus).filter(Boolean))],
      },
    };
  },

  'redirect.sane': facts => {
    if (facts.http?.error === 'REDIRECT_LOOP') return { ratio: 0, evidence: { loop: true } };
    const hops = facts.http?.hops ?? 0;
    const ratio = hops <= 1 ? 1 : hops === 2 ? 0.5 : 0;
    return { ratio, evidence: hops ? { hops, chain: facts.http?.redirectChain ?? [] } : null };
  },

  'tls.valid': (facts, config) => {
    const tls = facts.tls;
    if (!tls || tls.probed === false) return { applicable: false, ratio: 0, evidence: null };
    if (!tls.secure) return { ratio: 0, evidence: { reason: 'PLAINTEXT_HTTP' } };
    if (!tls.authorized) return { ratio: 0, evidence: { reason: tls.error ?? 'UNAUTHORIZED', issuer: tls.issuer } };

    const days = tls.daysToExpiry;
    if (days !== null && days < config.scoring.certExpiryWarnDays) {
      return { ratio: 0, evidence: { reason: 'EXPIRING_SOON', daysToExpiry: Math.round(days), expiresAt: tls.expiresAt } };
    }
    return { ratio: 1, evidence: null };
  },

  'perf.ttfb': (facts, config) => {
    const ttfb = facts.timing?.ttfbMs;
    if (ttfb === null || ttfb === undefined) return { applicable: false, ratio: 0, evidence: null };
    const { fastTtfbMs, slowTtfbMs, verySlowTtfbMs } = config.scoring;
    const ratio = ttfb <= fastTtfbMs ? 1 : ttfb <= slowTtfbMs ? 0.6 : ttfb <= verySlowTtfbMs ? 0.2 : 0;
    return { ratio, evidence: { ttfbMs: ttfb } };
  },
};
