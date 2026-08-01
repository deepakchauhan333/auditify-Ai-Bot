import { FLAGS } from '../engine/botProbe.js';

const probed = bots => (bots ?? []).filter(bot => bot.outcome !== 'skipped');

export const parityChecks = {
  'parity.searchBots': facts => {
    const searchBots = probed(facts.bots).filter(bot => bot.tier === 'search');
    if (!searchBots.length) return { applicable: false, ratio: 0, evidence: null };
    const matching = searchBots.filter(bot => bot.matchesBaseline && bot.robotsVerdict !== 'disallowed');
    const failing = searchBots.filter(bot => !matching.includes(bot));
    return {
      ratio: matching.length / searchBots.length,
      evidence: failing.length
        ? { total: searchBots.length, failing: failing.map(b => ({ botKey: b.botKey, outcome: b.outcome, status: b.httpStatus })) }
        : null,
    };
  },

  /**
   * Access and comprehension combined. A site that lets AI bots in but serves
   * them an empty shell scores the same as one that blocks them, because the
   * outcome is identical: nothing to cite.
   */
  'parity.aiBots': facts => {
    const aiBots = probed(facts.bots).filter(bot => bot.tier === 'ai');
    if (!aiBots.length) return { applicable: false, ratio: 0, evidence: null };

    const ok = aiBots.filter(bot => {
      if (bot.robotsVerdict === 'disallowed') return false;
      if (bot.contentBlind) return false;
      // robots-only profiles make no request, so their robots verdict is the whole story.
      if (bot.probeMode === 'robots-only') return true;
      return bot.httpStatus === 200;
    });

    const failing = aiBots.filter(bot => !ok.includes(bot));
    return {
      ratio: ok.length / aiBots.length,
      evidence: failing.length
        ? {
          total: aiBots.length,
          okCount: ok.length,
          blocked: failing.filter(b => b.robotsVerdict === 'disallowed').map(b => b.botKey),
          blind: failing.filter(b => b.contentBlind).map(b => b.botKey),
          errored: failing.filter(b => b.outcome === 'error').map(b => b.botKey),
        }
        : null,
    };
  },

  'parity.noCloaking': facts => {
    const cloaking = probed(facts.bots).filter(bot => bot.flags?.includes(FLAGS.CLOAKING_SUSPECT));
    if (!cloaking.length) return { ratio: 1, evidence: null };
    return {
      ratio: 0,
      evidence: {
        bots: cloaking.map(b => ({ botKey: b.botKey, lengthDeltaPct: b.lengthDeltaPct })),
      },
    };
  },
};
