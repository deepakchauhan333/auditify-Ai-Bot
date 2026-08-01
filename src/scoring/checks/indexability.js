/**
 * Canonical, directive and pagination signals — the instructions a page gives a
 * search engine about which URL to keep and what it may do with it.
 *
 * The scored layer already covers the two that decide whether a page can be
 * indexed at all (noindex, canonical pointing off-site). These are the ones that
 * quietly waste the crawl rather than stopping it.
 */

const directives = facts => `${facts.raw?.metaRobots ?? ''} ${facts.index?.xRobotsTag ?? ''}`.toLowerCase();

const signals = facts => facts.raw?.signals ?? {};

export const INDEXABILITY_CHECKS = [
  {
    code: 'CANONICAL_RELATIVE',
    detect: facts => {
      const raw = facts.raw?.canonicalRaw;
      if (!raw) return null;
      return /^https?:\/\//i.test(raw.trim()) ? null : { canonicalRaw: raw, resolved: facts.raw?.canonical ?? null };
    },
  },
  {
    code: 'CANONICAL_MISSING',
    detect: facts => (facts.raw?.canonical ? null : { canonicalState: facts.index?.canonicalState ?? 'missing' }),
  },
  {
    code: 'NOFOLLOW_PAGE',
    detect: facts => {
      const value = directives(facts);
      return /\bnofollow\b/.test(value) ? { directives: value.trim() } : null;
    },
  },
  {
    code: 'AI_SNIPPET_BLOCKED',
    detect: facts => {
      const value = directives(facts);
      const found = ['nosnippet', 'noarchive', 'max-snippet:0', 'noai', 'noimageai']
        .filter(directive => value.includes(directive));
      return found.length ? { directives: found } : null;
    },
  },
  {
    code: 'NOODP_NOYDIR',
    detect: facts => {
      const value = directives(facts);
      const stale = ['noodp', 'noydir'].filter(directive => value.includes(directive));
      return stale.length ? { directives: stale } : null;
    },
  },
  {
    code: 'PAGINATION_CANONICAL_TO_FIRST',
    detect: facts => {
      const head = signals(facts).head ?? {};
      if (!head.next && !head.prev) return null;
      const canonical = facts.raw?.canonical;
      const state = facts.index?.canonicalState;
      // A paginated page that canonicalises away consolidates page 2..n into
      // page 1, so everything only reachable from page 2 onward loses its path.
      return state === 'other' ? { canonical, hasNext: !!head.next, hasPrev: !!head.prev } : null;
    },
  },
  {
    code: 'AMP_WITHOUT_CANONICAL',
    detect: facts => {
      const amp = signals(facts).head?.amphtml;
      if (!amp) return null;
      return facts.raw?.canonical ? null : { amphtml: amp };
    },
  },
  {
    code: 'NOINDEX_IN_SITEMAP',
    detect: facts => {
      if (!facts.index?.inSitemap) return null;
      return facts.index?.noindex ? { canonicalState: facts.index?.canonicalState ?? null } : null;
    },
  },
  {
    code: 'CANONICALISED_IN_SITEMAP',
    detect: facts => {
      if (!facts.index?.inSitemap) return null;
      const state = facts.index?.canonicalState;
      return state === 'other' || state === 'cross-domain'
        ? { canonical: facts.raw?.canonical ?? null, canonicalState: state }
        : null;
    },
  },
  {
    code: 'REDIRECT_IN_SITEMAP',
    detect: facts => {
      if (!facts.index?.inSitemap) return null;
      const hops = facts.http?.hops ?? 0;
      return hops > 0 ? { hops, finalUrl: facts.finalUrl ?? null } : null;
    },
  },
  {
    code: 'HREFLANG_NO_XDEFAULT',
    detect: facts => {
      const entries = facts.raw?.hreflang ?? [];
      if (entries.length < 2) return null;
      const hasDefault = entries.some(entry => entry.lang.toLowerCase() === 'x-default');
      return hasDefault ? null : { count: entries.length, langs: entries.map(entry => entry.lang).slice(0, 12) };
    },
  },
  {
    code: 'HREFLANG_NO_SELF',
    detect: facts => {
      const entries = facts.raw?.hreflang ?? [];
      if (entries.length < 2) return null;
      const self = facts.finalUrl ?? facts.url;
      const hasSelf = entries.some(entry => sameUrl(entry.href, self));
      return hasSelf ? null : { self, count: entries.length };
    },
  },
  {
    code: 'HREFLANG_NOT_CANONICAL',
    detect: facts => {
      const entries = facts.raw?.hreflang ?? [];
      const canonical = facts.raw?.canonical;
      if (entries.length < 2 || !canonical) return null;
      const self = facts.finalUrl ?? facts.url;
      // A page that both declares hreflang alternates and canonicalises to a
      // different URL sends two contradictory instructions; Google follows the
      // canonical and drops the whole alternate cluster.
      return sameUrl(canonical, self) ? null : { canonical, self, alternates: entries.length };
    },
  },
];

function sameUrl(a, b) {
  if (!a || !b) return false;
  try {
    const left = new URL(a);
    const right = new URL(b);
    return left.origin === right.origin
      && left.pathname.replace(/\/$/, '') === right.pathname.replace(/\/$/, '')
      && left.search === right.search;
  } catch {
    return false;
  }
}
