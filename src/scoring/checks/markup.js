/**
 * Document-level markup validity: the head, duplicated singleton tags, and
 * constructs that change how a parser reads the page.
 *
 * These matter to a crawler more than they look. A browser silently repairs a
 * broken head; a parser that hits an unexpected element in `<head>` closes it
 * and treats everything after as body, so a canonical or robots tag placed
 * after that point is never seen at all.
 */

const signals = facts => facts.raw?.signals ?? {};

export const MARKUP_CHECKS = [
  {
    code: 'MULTIPLE_TITLE',
    detect: facts => {
      const count = signals(facts).head?.titleCount ?? 0;
      return count > 1 ? { count, title: facts.raw?.title ?? null } : null;
    },
  },
  {
    code: 'MULTIPLE_CANONICAL',
    detect: facts => {
      const count = signals(facts).head?.canonicalCount ?? 0;
      return count > 1 ? { count, first: facts.raw?.canonical ?? null } : null;
    },
  },
  {
    code: 'MULTIPLE_META_DESC',
    detect: facts => {
      const count = signals(facts).head?.descriptionCount ?? 0;
      return count > 1 ? { count } : null;
    },
  },
  {
    code: 'MULTIPLE_VIEWPORT',
    detect: facts => {
      const count = signals(facts).head?.viewportCount ?? 0;
      return count > 1 ? { count } : null;
    },
  },
  {
    code: 'MULTIPLE_ROBOTS_META',
    detect: facts => {
      const count = signals(facts).head?.robotsMetaCount ?? 0;
      return count > 1 ? { count, directives: facts.raw?.metaRobotsList ?? [] } : null;
    },
  },
  {
    code: 'HEAD_CLOSED_EARLY',
    detect: facts => {
      const orphaned = signals(facts).head?.orphanedMeta ?? [];
      return orphaned.length ? { orphaned } : null;
    },
  },
  {
    code: 'META_REFRESH',
    detect: facts => {
      const content = signals(facts).head?.metaRefresh;
      return content ? { content } : null;
    },
  },
  {
    code: 'BASE_HREF_SET',
    detect: facts => {
      const base = signals(facts).head?.baseHref;
      return base ? { baseHref: base } : null;
    },
  },
  {
    code: 'DUPLICATE_IDS',
    detect: facts => {
      const ids = signals(facts).duplicateIds ?? [];
      return ids.length ? { count: ids.length, ids: ids.slice(0, 10) } : null;
    },
  },
  {
    code: 'DEPRECATED_HTML',
    detect: facts => {
      const tags = signals(facts).deprecatedTags ?? [];
      return tags.length ? { tags } : null;
    },
  },
  {
    code: 'INLINE_STYLE_HEAVY',
    detect: (facts, config) => {
      const count = signals(facts).inlineStyles ?? 0;
      return count > config.scoring.maxInlineStyles ? { count, threshold: config.scoring.maxInlineStyles } : null;
    },
  },
  {
    code: 'CONTENT_IN_IFRAME',
    detect: (facts, config) => {
      const iframes = signals(facts).iframes ?? 0;
      if (!iframes) return null;
      // An iframe alongside real content is a video embed. An iframe on a page
      // with almost no text of its own is where the content actually lives, and
      // no crawler attributes iframe content to the containing page.
      const words = facts.raw?.wordCount ?? 0;
      return words < config.scoring.thinContentWords ? { iframes, wordCount: words } : null;
    },
  },
  {
    code: 'NO_FAVICON',
    detect: facts => (signals(facts).head?.hasFavicon ? null : {}),
  },
  {
    code: 'META_KEYWORDS_PRESENT',
    detect: facts => {
      const keywords = signals(facts).metaKeywords;
      return keywords ? { keywords: keywords.slice(0, 200) } : null;
    },
  },
];
