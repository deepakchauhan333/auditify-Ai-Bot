const clamp01 = value => Math.min(1, Math.max(0, value));

export const contentChecks = {
  /**
   * Deliberately reads raw HTML, not the rendered DOM: for the entire AI-bot
   * tier the raw HTML *is* the page.
   */
  'content.rawPresent': (facts, config) => {
    const words = facts.raw?.wordCount ?? 0;
    const threshold = config.scoring.thinContentWords;
    return {
      ratio: clamp01(words / threshold),
      evidence: words < threshold ? { rawWords: words, threshold } : null,
    };
  },

  'content.parity': (facts, config) => {
    const parity = facts.parity;
    if (!parity) return { applicable: false, ratio: 0, evidence: null };
    const ratio = clamp01(parity.parityPct / config.scoring.parityPassPct);
    return {
      ratio,
      evidence: ratio < 1
        ? { parityPct: parity.parityPct, verdict: parity.verdict, rawWords: parity.wordRaw, renderedWords: parity.wordRendered }
        : null,
    };
  },

  'content.h1Present': facts => {
    const count = facts.raw?.h1Count ?? 0;
    const text = facts.raw?.h1 ?? '';
    const exactlyOne = count === 1 && text.trim().length > 0;
    return { ratio: exactlyOne ? 1 : 0, evidence: exactlyOne ? null : { h1Count: count } };
  },

  'content.mainInRaw': (facts, config) => {
    const parity = facts.parity;
    if (!parity || parity.mainInRawChecked === 0) return { applicable: false, ratio: 0, evidence: null };
    const present = parity.mainInRawRatio >= config.scoring.mainInRawThreshold;
    return {
      ratio: present ? 1 : 0,
      evidence: present
        ? null
        : { foundInRaw: parity.mainInRawFound, checked: parity.mainInRawChecked, ratio: parity.mainInRawRatio },
    };
  },
};
