const clamp01 = value => Math.min(1, Math.max(0, value));

const LANG_TAG_RE = /^[a-z]{2,3}(-[a-z]{4})?(-([a-z]{2}|\d{3}))?$/i;

export function isValidLanguageTag(tag) {
  if (!tag) return false;
  if (tag.toLowerCase() === 'x-default') return true;
  if (!LANG_TAG_RE.test(tag)) return false;
  try {
    new Intl.Locale(tag);
    return true;
  } catch {
    return false;
  }
}

export const structureChecks = {
  'meta.title': (facts, config) => {
    const title = facts.raw?.title;
    if (!title) return { ratio: 0, evidence: { reason: 'MISSING' } };
    const length = title.length;
    const { titleMinChars, titleMaxChars } = config.scoring;
    const goodLength = length >= titleMinChars && length <= titleMaxChars;
    const unique = !facts.duplicates?.title;
    const ratio = 0.6 + (goodLength && unique ? 0.4 : 0);
    return {
      ratio,
      evidence: ratio === 1 ? null : { length, goodLength, duplicated: !unique },
    };
  },

  'meta.description': (facts, config) => {
    const description = facts.raw?.metaDescription;
    if (!description) return { ratio: 0, evidence: { reason: 'MISSING' } };
    const length = description.length;
    const { descMinChars, descMaxChars } = config.scoring;
    const goodLength = length >= descMinChars && length <= descMaxChars;
    return { ratio: goodLength ? 1 : 0.6, evidence: goodLength ? null : { length } };
  },

  'structure.jsonld': facts => {
    const blocks = facts.raw?.jsonld ?? [];
    if (!blocks.length) return { ratio: 0, evidence: { reason: 'MISSING' } };
    const allGood = blocks.every(block => block.valid && block.hasType);
    return {
      ratio: allGood ? 1 : 0.5,
      evidence: allGood
        ? null
        : { blocks: blocks.length, invalid: blocks.filter(b => !b.valid).length, withoutType: blocks.filter(b => b.valid && !b.hasType).length },
    };
  },

  'structure.internalLinks': (facts, config) => {
    const links = facts.raw?.links?.sameOriginCount ?? 0;
    const target = config.scoring.minInternalLinks;
    return { ratio: clamp01(links / target), evidence: links < target ? { sameOriginLinks: links, target } : null };
  },

  'structure.imgAlt': facts => {
    const total = facts.raw?.images?.total ?? 0;
    if (total === 0) return { ratio: 1, evidence: null };
    const missing = facts.raw?.images?.missingAlt ?? 0;
    return {
      ratio: clamp01((total - missing) / total),
      evidence: missing ? { total, missingAlt: missing } : null,
    };
  },

  /**
   * Full reciprocity needs the whole scanned set, so a self-reference is used as
   * the per-URL proxy: Google requires every alternate set to include the page
   * itself, and its absence is the most common real-world failure.
   */
  'structure.hreflang': facts => {
    const entries = facts.raw?.hreflang ?? [];
    if (!entries.length) return { ratio: 1, evidence: null };

    // Only language-code validity is scored. A missing self-reference is the
    // HREFLANG_NO_SELF advisory's job; scoring it here as well reported one
    // fault twice, once under the wrong name ("invalid hreflang"), and with an
    // exact string compare that disagreed with the advisory's normalised one.
    const invalid = entries.filter(entry => !isValidLanguageTag(entry.lang));
    if (invalid.length) return { ratio: 0, evidence: { invalidCodes: invalid.map(e => e.lang).slice(0, 8) } };
    return { ratio: 1, evidence: null };
  },
};
