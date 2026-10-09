import { normalizeWhitespace } from '../util/text.js';

/**
 * Bot-mitigation interstitials. A crawler that receives one of these indexes the
 * challenge page instead of the content, and the site owner sees a 200 in their
 * own logs — which is why this needs body inspection, not just a status check.
 */
const CHALLENGE_SIGNATURES = [
  { vendor: 'cloudflare', pattern: /just a moment\.\.\./i },
  { vendor: 'cloudflare', pattern: /checking your browser before accessing/i },
  { vendor: 'cloudflare', pattern: /attention required!\s*\|\s*cloudflare/i },
  { vendor: 'cloudflare', pattern: /cdn-cgi\/challenge-platform/i },
  { vendor: 'cloudflare-turnstile', pattern: /challenges\.cloudflare\.com\/turnstile/i },
  { vendor: 'hcaptcha', pattern: /hcaptcha\.com\/(1\/api\.js|captcha)/i },
  { vendor: 'recaptcha', pattern: /www\.google\.com\/recaptcha\/api\.js/i },
  { vendor: 'akamai', pattern: /reference\s*#\d+\.[\da-f]+\.\d+\.[\da-f]+/i },
  { vendor: 'imperva', pattern: /_incapsula_resource|incident id:/i },
  { vendor: 'perimeterx', pattern: /px-captcha|perimeterx/i },
  { vendor: 'ddos-guard', pattern: /ddos-guard/i },
  { vendor: 'sucuri', pattern: /sucuri website firewall/i },
];

const CHALLENGE_HEADERS = ['cf-mitigated', 'x-datadome', 'x-px-block'];

const NOT_FOUND_PHRASES = [
  /\bnot found\b/i,
  /\b404\b/,
  /page (doesn'?t|does not) exist/i,
  /page (you|you're) (are )?looking for (could not|couldn'?t) be found/i,
  /this page is no longer available/i,
];

export function detectChallenge({ body = '', headers = {}, status = null } = {}) {
  for (const header of CHALLENGE_HEADERS) {
    if (headers[header]) return { isChallenge: true, vendor: header, evidence: `${header}: ${headers[header]}` };
  }
  // Interstitials are small; scanning the whole body of a 5 MB page wastes time.
  const head = String(body).slice(0, 20000);
  for (const { vendor, pattern } of CHALLENGE_SIGNATURES) {
    const match = pattern.exec(head);
    if (match) return { isChallenge: true, vendor, evidence: normalizeWhitespace(match[0]).slice(0, 120), status };
  }
  return { isChallenge: false, vendor: null, evidence: null };
}

/**
 * Soft 404: a 200 response that is really a not-found page. Requires at least
 * two independent signals — any single one of them fires on legitimate pages.
 */
export function detectSoft404({
  status, url, title, h1, wordCount, sameOriginLinkCount, canonical, rendered = true, config,
}) {
  if (status !== 200) return { isSoft404: false, reasons: [] };

  const reasons = [];
  const heading = `${title ?? ''} ${h1 ?? ''}`;
  if (NOT_FOUND_PHRASES.some(pattern => pattern.test(heading))) reasons.push('NOT_FOUND_PHRASE');
  // The word-count signal is defined against the *rendered* page. Applying it to
  // raw HTML in quick mode would report every client-rendered page as a soft 404.
  if (rendered && wordCount < config.scoring.softNotFoundWords) reasons.push('VERY_LOW_WORD_COUNT');
  if (sameOriginLinkCount === 0) reasons.push('NO_INTERNAL_LINKS');

  if (canonical) {
    try {
      const canonicalUrl = new URL(canonical);
      const pageUrl = new URL(url);
      const canonicalIsRoot = canonicalUrl.pathname === '/' && !canonicalUrl.search;
      const pageIsDeep = pageUrl.pathname.split('/').filter(Boolean).length >= 1;
      if (canonicalIsRoot && pageIsDeep) reasons.push('CANONICAL_TO_HOMEPAGE');
    } catch {
      // A malformed canonical is reported by index.canonicalValid, not here.
    }
  }

  // Structural signals only corroborate. A real article whose links all sit in
  // the nav and whose canonical points at the homepage tripped two of them and
  // was reported as "not found", which is how 11 of 30 normal fixture pages got
  // flagged. Google's own soft-404 call is about the content, so one content
  // signal is required.
  const contentSignal = reasons.includes('NOT_FOUND_PHRASE') || reasons.includes('VERY_LOW_WORD_COUNT');
  return { isSoft404: contentSignal && reasons.length >= 2, reasons };
}

/** Status codes that mean the bot was refused rather than served. */
export function classifyStatus(status) {
  if (status === null || status === undefined) return 'no-response';
  if (status === 429) return 'rate-limited';
  if (status === 401 || status === 403) return 'waf-block';
  if (status >= 400) return 'http-error';
  if (status >= 300) return 'redirect';
  return 'ok';
}
