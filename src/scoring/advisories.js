/**
 * The advisory layer — findings that are worth a developer's time but that
 * deliberately do **not** move the 0–100 score.
 *
 * The scoring model is fixed at six categories totalling 100 and is compared
 * scan over scan. Folding these in would mean re-weighting every existing check,
 * which silently changes what a score means. Instead they feed the action plan,
 * which is the thing a team actually works from.
 *
 * Each detector is a pure function of the same `facts` the scorer consumes.
 */
import { getConfig } from '../config.js';
import { SECURITY_CHECKS } from './checks/security.js';
import { MARKUP_CHECKS } from './checks/markup.js';
import { INDEXABILITY_CHECKS } from './checks/indexability.js';
import { LINK_MEDIA_CHECKS } from './checks/linksAndMedia.js';
import { CONTENT_CHECKS } from './checks/content.js';

const HEADING_LEVELS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];

/** Mirrors SOCIAL_PREVIEW_BROKEN's "no Open Graph" test, so the two never overlap. */
const hasAnyOpenGraph = og => !!(og.title || og.image);

/** Language tags that are valid per BCP 47 but are almost always a template default. */
const PLACEHOLDER_LANGS = new Set(['en-us-x-default', 'xx', 'zz']);

const ADVISORIES = [
  {
    code: 'MISSING_VIEWPORT',
    detect: facts => (facts.raw?.viewport ? null : {}),
  },
  {
    code: 'MISSING_LANG',
    detect: facts => {
      const lang = facts.raw?.lang;
      if (!lang) return {};
      return PLACEHOLDER_LANGS.has(lang.toLowerCase()) ? { lang } : null;
    },
  },
  {
    code: 'MISSING_CHARSET',
    detect: facts => {
      if (facts.raw?.charset) return null;
      const contentType = facts.http?.contentType ?? '';
      return /charset=/i.test(contentType) ? null : {};
    },
  },
  {
    code: 'HEADING_SKIP',
    detect: facts => {
      const headings = facts.raw?.headings;
      if (!headings) return null;
      const present = HEADING_LEVELS.filter(level => (headings[level] ?? []).length > 0);
      if (present.length < 2) return null;

      const skipped = [];
      for (let i = 0; i < present.length - 1; i++) {
        const from = HEADING_LEVELS.indexOf(present[i]);
        const to = HEADING_LEVELS.indexOf(present[i + 1]);
        if (to - from > 1) skipped.push(`${present[i]} → ${present[i + 1]}`);
      }
      return skipped.length ? { skipped } : null;
    },
  },
  {
    code: 'NO_COMPRESSION',
    detect: facts => {
      const encoding = facts.http?.headers?.['content-encoding'];
      if (encoding) return null;
      const bytes = facts.raw?.htmlBytes ?? 0;
      // Compression only matters once there is something to compress.
      return bytes > 10000 ? { htmlBytes: bytes } : null;
    },
  },
  {
    code: 'HTTP1_ONLY',
    detect: facts => {
      const version = facts.tls?.httpVersion ?? facts.connection?.httpVersion;
      if (!version) return null;
      return version === 'HTTP/2' ? null : { httpVersion: version };
    },
  },
  {
    code: 'NO_CACHE_HEADERS',
    detect: facts => {
      const cacheControl = facts.http?.headers?.['cache-control'];
      if (!cacheControl) return { cacheControl: null };
      return /no-store/i.test(cacheControl) ? { cacheControl } : null;
    },
  },
  {
    code: 'LOW_TEXT_RATIO',
    detect: (facts, config) => {
      const bytes = facts.raw?.htmlBytes ?? 0;
      const textLength = (facts.raw?.text ?? '').length;
      if (bytes < 20000) return null;
      const ratio = textLength / bytes;
      return ratio < config.scoring.minTextRatio
        ? { ratioPct: Number((ratio * 100).toFixed(2)), htmlBytes: bytes, textChars: textLength }
        : null;
    },
  },
  {
    code: 'LARGE_HTML',
    detect: (facts, config) => {
      const bytes = facts.raw?.htmlBytes ?? 0;
      return bytes > config.scoring.largeHtmlBytes ? { htmlBytes: bytes, threshold: config.scoring.largeHtmlBytes } : null;
    },
  },
  {
    code: 'RENDER_BLOCKING_SCRIPTS',
    detect: (facts, config) => {
      const count = facts.raw?.renderBlockingScripts ?? 0;
      return count > config.scoring.maxRenderBlockingScripts ? { count } : null;
    },
  },
  {
    code: 'NO_OG_IMAGE',
    detect: facts => {
      const og = facts.raw?.og ?? {};
      // With no Open Graph tags at all SOCIAL_PREVIEW_BROKEN already reports
      // the page; listing the image and the card on top made one gap three.
      if (og.image || !hasAnyOpenGraph(og)) return null;
      return { hasOgTitle: !!og.title, hasOgDescription: !!og.description };
    },
  },
  {
    code: 'NO_TWITTER_CARD',
    detect: facts => (facts.raw?.twitter?.card || !hasAnyOpenGraph(facts.raw?.og ?? {}) ? null : {}),
  },
  {
    code: 'NO_BREADCRUMB_SCHEMA',
    detect: facts => {
      const types = (facts.raw?.jsonldTypes ?? []).map(type => String(type).toLowerCase());
      if (types.includes('breadcrumblist')) return null;
      // Only meaningful for pages that sit below the root.
      const depth = pathDepth(facts.finalUrl ?? facts.url);
      return depth >= 2 ? { depth, types: facts.raw?.jsonldTypes ?? [] } : null;
    },
  },
  {
    code: 'THIRD_PARTY_HEAVY',
    detect: (facts, config) => {
      const resources = facts.resources?.list ?? [];
      if (!resources.length) return null;
      const thirdParty = resources.filter(resource => resource.isThirdParty);
      return thirdParty.length > config.scoring.maxThirdPartyResources
        ? { thirdParty: thirdParty.length, total: resources.length,
          hosts: [...new Set(thirdParty.map(hostOf).filter(Boolean))].slice(0, 8) }
        : null;
    },
  },
  {
    code: 'SLOW_RENDER',
    detect: (facts, config) => {
      // The page's own navigation, not totalMs: that includes this tool's wait
      // for a free browser page and its settle delay. Facts stored before
      // navigationMs existed fall back to the browser's load event.
      const elapsed = facts.timing?.navigationMs ?? facts.timing?.loadMs;
      if (!facts.render?.attempted || !elapsed) return null;
      return elapsed > config.scoring.slowRenderMs ? { navigationMs: elapsed, threshold: config.scoring.slowRenderMs } : null;
    },
  },
  {
    code: 'URL_HYGIENE',
    detect: (facts, config) => {
      const url = facts.finalUrl ?? facts.url;
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        return null;
      }
      const issues = [];
      if (/[A-Z]/.test(parsed.pathname)) issues.push('uppercase letters in the path');
      if (parsed.pathname.includes('_')) issues.push('underscores instead of hyphens');
      if (url.length > config.scoring.maxUrlLength) issues.push(`longer than ${config.scoring.maxUrlLength} characters`);
      if (parsed.searchParams.size > 3) issues.push(`${parsed.searchParams.size} query parameters`);
      return issues.length ? { issues, url } : null;
    },
  },
];

/**
 * The families live in their own modules — one file per subject area rather than
 * one 900-line list — but they run through the same detector contract, so the
 * report, the action plan and the exports treat every one of them identically.
 */
ADVISORIES.push(
  ...SECURITY_CHECKS,
  ...MARKUP_CHECKS,
  ...INDEXABILITY_CHECKS,
  ...LINK_MEDIA_CHECKS,
  ...CONTENT_CHECKS,
);

function pathDepth(url) {
  try {
    return new URL(url).pathname.split('/').filter(Boolean).length;
  } catch {
    return 0;
  }
}

function hostOf(resource) {
  try {
    return new URL(resource.url).hostname;
  } catch {
    return null;
  }
}

/**
 * Runs every advisory detector. Returns the same shape as scored problems minus
 * `pointsLost`, which is always 0 — these never affect the score.
 */
/**
 * Nothing below the fetch is knowable when the fetch failed.
 *
 * A 403 challenge page genuinely has no canonical, no favicon, no H2 and no
 * security headers — but reporting fifteen advisories about an error page buries
 * the one finding that matters, and every one of them would disappear the moment
 * the block is lifted. The scored layer already records why the page failed.
 */
function fetchSucceeded(facts) {
  const status = facts.http?.status ?? null;
  if (status === null) return false;
  if (status >= 400) return false;
  const contentType = facts.http?.contentType ?? '';
  // A PDF or an image has no head, no headings and no schema to be missing.
  return contentType === '' || /html|xml/i.test(contentType);
}

export function detectAdvisories(facts, { config = getConfig(), definitions } = {}) {
  if (!fetchSucceeded(facts)) return [];
  const found = [];
  for (const advisory of ADVISORIES) {
    const evidence = advisory.detect(facts, config);
    if (!evidence) continue;
    const definition = definitions?.[advisory.code];
    if (!definition) continue;
    found.push({
      code: advisory.code,
      severity: definition.severity,
      category: definition.category,
      pointsLost: 0,
      advisory: true,
      evidence,
      affectedBots: [],
    });
  }
  return found;
}

export const ADVISORY_CODES = ADVISORIES.map(advisory => advisory.code);
