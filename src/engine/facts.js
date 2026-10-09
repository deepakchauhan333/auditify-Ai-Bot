import { hasNoindex, canonicalState } from './extract.js';
import { detectSoft404 } from './signatures.js';
import { daysUntil } from './connection.js';
import { hostnameOf } from '../util/url.js';
import { getConfig } from '../config.js';

/**
 * Merges the output of stages 1–6 into the single object the scorer consumes.
 * This shape is the scorer's contract and is persisted as `facts_json`, which is
 * what makes `rescore` possible without re-crawling.
 */
export function buildFacts({
  url,
  rawResult,
  rawFacts,
  renderResult = null,
  renderedFacts = null,
  parity = null,
  robotsResult,
  resources = [],
  botResults = [],
  botsByKey = new Map(),
  sitemap = { available: false, member: false },
  connection = null,
  duplicates = { title: false, h1: false },
  config = getConfig(),
}) {
  const xRobotsTag = rawResult.headers?.['x-robots-tag'] ?? null;
  const finalUrl = rawResult.finalUrl ?? url;

  const bots = botResults.map(result => {
    const profile = botsByKey.get(result.botKey);
    return {
      ...result,
      tier: profile?.tier ?? 'search',
      renderEngine: profile?.renderEngine ?? 'none',
      probeMode: profile?.probeMode ?? 'http',
      name: profile?.name ?? result.botKey,
    };
  });

  const soft404 = detectSoft404({
    status: rawResult.status,
    url: finalUrl,
    title: rawFacts.title,
    h1: rawFacts.h1,
    wordCount: renderedFacts?.wordCount ?? rawFacts.wordCount,
    sameOriginLinkCount: renderedFacts?.contentLinks?.sameOriginCount ?? rawFacts.contentLinks?.sameOriginCount ?? 0,
    canonical: rawFacts.canonical,
    rendered: !!renderedFacts,
    config,
  });

  return {
    url,
    finalUrl,
    host: safeHost(finalUrl),

    robots: {
      verdict: robotsResult?.verdict ?? 'no-robots',
      matchedRule: robotsResult?.rule?.text ?? null,
      exists: robotsResult?.exists ?? false,
    },

    http: {
      status: rawResult.status,
      ok: !!rawResult.ok,
      contentType: rawResult.headers?.['content-type'] ?? null,
      headers: rawResult.headers ?? {},
      setCookies: rawResult.setCookies ?? [],
      redirectChain: rawResult.redirectChain ?? [],
      hops: rawResult.hops ?? 0,
      error: rawResult.error?.code ?? null,
      truncated: !!rawResult.truncated,
    },

    timing: {
      ttfbMs: rawResult.ttfbMs ?? null,
      domReadyMs: renderResult?.timing?.domReadyMs ?? null,
      loadMs: renderResult?.timing?.loadMs ?? null,
      navigationMs: renderResult?.timing?.navigationMs ?? null,
      totalMs: renderResult?.timing?.totalMs ?? rawResult.totalMs ?? null,
    },

    tls: connection
      ? {
        probed: true,
        secure: connection.secure,
        authorized: connection.tlsAuthorized,
        error: connection.tlsError,
        version: connection.tlsVersion,
        issuer: connection.tlsIssuer,
        expiresAt: connection.tlsExpiresAt,
        daysToExpiry: daysUntil(connection.tlsExpiresAt),
      }
      : { probed: false },

    raw: rawFacts,
    rendered: renderedFacts,
    parity,

    resources: { list: resources },

    render: {
      attempted: !!renderResult,
      completed: !!renderResult?.completed,
      fallbackUsed: !!renderResult?.fallbackUsed,
      consoleErrors: renderResult?.consoleErrors ?? 0,
      pageErrors: renderResult?.pageErrors ?? 0,
      errorSamples: renderResult?.errorSamples ?? [],
      timeoutMs: renderResult?.timeoutMs ?? null,
    },

    index: {
      noindex: hasNoindex(rawFacts.metaRobots, xRobotsTag),
      xRobotsTag,
      canonicalState: canonicalState(rawFacts.canonical, finalUrl),
      inSitemap: !!sitemap.member,
      sitemapAvailable: !!sitemap.available,
      soft404,
    },

    bots,
    duplicates,
  };
}

function safeHost(url) {
  try {
    return hostnameOf(url);
  } catch {
    return null;
  }
}

/** Columns for `url_results`, derived from a facts object plus its score. */
export function factsToResultRow(facts, scored, extras = {}) {
  const raw = facts.raw ?? {};
  const rendered = facts.rendered ?? null;
  const resources = facts.resources?.list ?? [];
  const countOf = (type, blockedOnly) =>
    resources.filter(r => r.type === type && (!blockedOnly || r.blocked)).length;

  return {
    score: scored.score,
    raw_score: scored.rawScore,
    grade: scored.grade,
    blocked: Number(scored.blocked),
    block_reason: scored.blockReason,

    http_status: facts.http.status,
    final_url: facts.finalUrl,
    redirect_chain_json: JSON.stringify(facts.http.redirectChain ?? []),
    redirect_hops: facts.http.hops ?? 0,
    content_type: facts.http.contentType,
    response_headers_json: JSON.stringify(facts.http.headers ?? {}),

    ttfb_ms: facts.timing.ttfbMs,
    dom_ready_ms: facts.timing.domReadyMs,
    load_ms: facts.timing.loadMs,
    total_ms: facts.timing.totalMs,

    raw_word_count: raw.wordCount ?? 0,
    rendered_word_count: rendered?.wordCount ?? 0,
    parity_pct: facts.parity?.parityPct ?? 0,
    parity_verdict: facts.parity?.verdict ?? null,
    raw_link_count: raw.links?.sameOriginCount ?? 0,
    rendered_link_count: rendered?.links?.sameOriginCount ?? 0,

    title: raw.title,
    title_rendered: rendered?.title ?? null,
    h1: raw.h1,
    h1_count: raw.h1Count ?? 0,
    meta_description: raw.metaDescription,
    meta_robots: raw.metaRobots,
    x_robots_tag: facts.index.xRobotsTag,
    canonical: raw.canonical,
    canonical_state: facts.index.canonicalState,
    hreflang_json: JSON.stringify(raw.hreflang ?? []),
    jsonld_json: JSON.stringify((raw.jsonld ?? []).map(b => ({ valid: b.valid, types: b.types }))),
    in_sitemap: Number(facts.index.inSitemap),

    css_total: countOf('stylesheet', false),
    css_blocked: countOf('stylesheet', true),
    js_total: countOf('script', false),
    js_blocked: countOf('script', true),
    img_total: raw.images?.total ?? 0,
    img_no_alt: raw.images?.missingAlt ?? 0,

    console_errors: facts.render.consoleErrors ?? 0,
    page_errors: facts.render.pageErrors ?? 0,
    render_fallback: Number(!!facts.render.fallbackUsed),

    body_hash: extras.bodyHash ?? null,
    screenshot_path: extras.screenshotPath ?? null,
    raw_html_path: extras.rawHtmlPath ?? null,
    rendered_html_path: extras.renderedHtmlPath ?? null,
    facts_json: JSON.stringify(facts),
    error: facts.http.error,
  };
}
