/**
 * Content quality and structured data.
 *
 * Everything here is derived from text the tool already extracted, so none of it
 * costs another request. The readability checks deliberately return nothing on
 * short or non-Latin pages rather than guessing — see `util/readability.js`.
 */

const ENCODED_ENTITY = /&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-f]+);/i;
const signals = facts => facts.raw?.signals ?? {};

/** Types Google documents rich results for, with the properties it requires. */
const REQUIRED_PROPERTIES = {
  article: ['headline'],
  newsarticle: ['headline'],
  blogposting: ['headline'],
  product: ['name'],
  recipe: ['name'],
  event: ['name', 'startDate', 'location'],
  jobposting: ['title', 'datePosted', 'hiringOrganization'],
  faqpage: ['mainEntity'],
  howto: ['name', 'step'],
  breadcrumblist: ['itemListElement'],
  localbusiness: ['name', 'address'],
  organization: ['name'],
  videoobject: ['name', 'thumbnailUrl', 'uploadDate'],
};

const lower = value => String(value ?? '').toLowerCase();

export const CONTENT_CHECKS = [
  {
    code: 'LOW_READABILITY',
    detect: (facts, config) => {
      const stats = facts.raw?.readability ?? facts.rendered?.readability;
      if (!stats || stats.words < config.scoring.minWordsForReadability) return null;
      return stats.flesch < config.scoring.minFleschScore
        ? { flesch: stats.flesch, wordsPerSentence: stats.wordsPerSentence, threshold: config.scoring.minFleschScore }
        : null;
    },
  },
  {
    code: 'LONG_SENTENCES',
    detect: (facts, config) => {
      const stats = facts.raw?.readability ?? facts.rendered?.readability;
      if (!stats) return null;
      return stats.longSentences > config.scoring.maxLongSentences
        ? { longSentences: stats.longSentences, longestSentenceWords: stats.longestSentenceWords }
        : null;
    },
  },
  {
    code: 'PLACEHOLDER_TEXT',
    detect: facts => {
      const found = signals(facts).placeholderText ?? facts.rendered?.signals?.placeholderText;
      return found ? { match: found } : null;
    },
  },
  {
    code: 'NO_H2',
    detect: (facts, config) => {
      const headings = facts.rendered?.headings ?? facts.raw?.headings;
      const words = facts.rendered?.wordCount ?? facts.raw?.wordCount ?? 0;
      if (!headings || words < config.scoring.maxHeadinglessWords) return null;
      return (headings.h2 ?? []).length === 0 ? { wordCount: words } : null;
    },
  },
  {
    code: 'EMPTY_HEADING',
    detect: facts => {
      const levels = signals(facts).emptyHeadings ?? facts.rendered?.signals?.emptyHeadings ?? [];
      return levels.length ? { levels } : null;
    },
  },
  {
    code: 'META_DESC_LENGTH',
    detect: (facts, config) => {
      const description = facts.raw?.metaDescription ?? facts.rendered?.metaDescription;
      if (!description) return null;
      const length = description.length;
      if (length >= config.scoring.descMinChars && length <= config.scoring.descMaxChars) return null;
      return {
        length,
        min: config.scoring.descMinChars,
        max: config.scoring.descMaxChars,
        tooShort: length < config.scoring.descMinChars,
      };
    },
  },
  {
    code: 'ENCODED_ENTITY_IN_SNIPPET',
    detect: facts => {
      // Text that still holds "&amp;" after the parser decoded it was encoded
      // twice by the site, and search results print it literally.
      const fields = { title: facts.raw?.title, metaDescription: facts.raw?.metaDescription };
      const affected = Object.entries(fields).filter(([, value]) => ENCODED_ENTITY.test(value ?? ''));
      return affected.length ? Object.fromEntries(affected) : null;
    },
  },
  {
    code: 'TITLE_MATCHES_H1',
    detect: facts => {
      const title = lower(facts.raw?.title ?? facts.rendered?.title).trim();
      const h1 = lower(facts.raw?.h1 ?? facts.rendered?.h1).trim();
      if (!title || !h1) return null;
      // Identical title and H1 waste the one place a different phrasing can rank
      // for a second query. Only worth saying on pages long enough to matter.
      const words = facts.rendered?.wordCount ?? facts.raw?.wordCount ?? 0;
      return title === h1 && words > 300 ? { title: facts.raw?.title ?? null } : null;
    },
  },
  {
    code: 'SCHEMA_MISSING_REQUIRED',
    detect: facts => {
      const blocks = signals(facts).schema?.blocks ?? facts.rendered?.signals?.schema?.blocks ?? [];
      const missing = [];
      for (const block of blocks) {
        for (const type of block.types) {
          const required = REQUIRED_PROPERTIES[lower(type)];
          if (!required) continue;
          const absent = required.filter(property => !block.properties.includes(property));
          if (absent.length) missing.push({ type, missing: absent });
        }
      }
      return missing.length ? { types: missing.slice(0, 8) } : null;
    },
  },
  {
    code: 'SCHEMA_EMPTY_VALUES',
    detect: facts => {
      const blocks = signals(facts).schema?.blocks ?? [];
      const empty = blocks
        .filter(block => block.emptyProperties.length)
        .map(block => ({ type: block.types[0], properties: block.emptyProperties.slice(0, 6) }));
      return empty.length ? { blocks: empty.slice(0, 8) } : null;
    },
  },
  {
    code: 'SCHEMA_MICRODATA_ONLY',
    detect: facts => {
      const schema = signals(facts).schema;
      if (!schema) return null;
      if (schema.blocks.length) return null;
      const legacy = (schema.microdata ?? 0) + (schema.rdfa ?? 0);
      return legacy > 0 ? { microdata: schema.microdata, rdfa: schema.rdfa } : null;
    },
  },
  {
    code: 'SCHEMA_URL_MISMATCH',
    detect: facts => {
      const canonical = facts.raw?.canonical ?? facts.finalUrl ?? facts.url;
      if (!canonical) return null;
      const blocks = signals(facts).schema?.blocks ?? [];
      const mismatched = blocks
        .filter(block => block.url && !sameUrl(block.url, canonical))
        .map(block => ({ type: block.types[0], url: block.url }));
      return mismatched.length ? { canonical, blocks: mismatched.slice(0, 5) } : null;
    },
  },
  {
    code: 'SCHEMA_DUPLICATE_TYPE',
    detect: facts => {
      const blocks = signals(facts).schema?.blocks ?? [];
      const counts = new Map();
      for (const block of blocks) {
        for (const type of block.types) counts.set(type, (counts.get(type) ?? 0) + 1);
      }
      // Several ListItem or ImageObject entries are normal. Two Article or two
      // Product blocks on one page is a conflict a parser has to guess through.
      const singletons = ['article', 'newsarticle', 'blogposting', 'product', 'recipe', 'faqpage', 'howto', 'organization'];
      const duplicated = [...counts.entries()]
        .filter(([type, count]) => count > 1 && singletons.includes(lower(type)))
        .map(([type, count]) => ({ type, count }));
      return duplicated.length ? { types: duplicated } : null;
    },
  },
  {
    code: 'FAQ_SCHEMA_UNSUPPORTED',
    detect: facts => {
      const blocks = signals(facts).schema?.blocks ?? [];
      const hasFaq = blocks.some(block => block.types.some(type => lower(type) === 'faqpage'));
      if (!hasFaq) return null;
      const text = lower(facts.rendered?.text ?? facts.raw?.text ?? '');
      // FAQPage markup whose questions are not on the page is the classic
      // rich-result manipulation, and it is a manual-action risk.
      return text.includes('?') ? null : { reason: 'no question text found in the visible content' };
    },
  },
];

function sameUrl(a, b) {
  try {
    const left = new URL(a);
    const right = new URL(b);
    return left.origin === right.origin && left.pathname.replace(/\/$/, '') === right.pathname.replace(/\/$/, '');
  } catch {
    return false;
  }
}

export { REQUIRED_PROPERTIES };
