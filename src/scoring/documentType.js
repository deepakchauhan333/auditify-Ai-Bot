/**
 * A URL list or a sitemap routinely contains PDFs, feeds and JSON endpoints.
 * Scoring those as web pages reported every one of them as broken — no title,
 * no H1, thin content, even a soft 404 — so for a non-HTML response only the
 * checks that mean something for any file are applied.
 */
const HTML_TYPE = /\b(text\/html|application\/xhtml\+xml)\b/i;

/** Unknown content type counts as HTML: a missing header is common on real pages. */
export function isHtmlDocument(facts) {
  const contentType = facts.http?.contentType;
  return !contentType || HTML_TYPE.test(contentType);
}

/** Checks that apply to any fetched file: can it be reached, and may it be indexed. */
export const DOCUMENT_CHECKS = new Set([
  'robots.allowed', 'http.ok', 'access.noWafBlock', 'redirect.sane', 'tls.valid', 'perf.ttfb',
  'index.noNoindex', 'index.inSitemap',
]);

/** Problems that keep their meaning for a non-HTML file. */
export const DOCUMENT_PROBLEMS = new Set([
  'ROBOTS_DISALLOW', 'AI_CRAWLERS_BLOCKED', 'NOINDEX', 'HTTP_ERROR', 'DNS_FAIL', 'TLS_ERROR', 'REDIRECT_LOOP',
  'FETCH_FAILED', 'WAF_BLOCK_AI', 'WAF_BLOCK_SEARCH', 'CHALLENGE_PAGE', 'RATE_LIMITED', 'REDIRECT_CHAIN',
  'SLOW_TTFB', 'NOT_IN_SITEMAP', 'NO_SITEMAP',
]);
