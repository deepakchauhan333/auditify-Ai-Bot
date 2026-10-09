import { getScan } from '../db/queries/scans.js';
import { getUrlRow } from '../db/queries/urls.js';
import {
  getResultRow, getCategories, getBotResults, getProblemRows, getUrlResources,
} from '../db/queries/results.js';
import {
  botMatrix, topProblems, scoreDistribution, scanStats, worstUrls, problemSampleUrls,
  listIssues, issueTotals,
} from '../db/queries/analytics.js';
import { PROBLEM_DEFS, ADVISORY_CODE_SET } from '../scoring/problemDetector.js';
import { psiForUrl } from '../apis/psi.js';
import { getGraph, inlinksFor, outlinksFor } from '../db/queries/links.js';
import { existsSync } from 'node:fs';

const json = (value, fallback) => {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
};

/** The written copy for a problem code, identical wherever a finding is shown. */
export function problemCopy(code) {
  const definition = PROBLEM_DEFS[code] ?? {};
  return {
    title: definition.title ?? code,
    why: definition.why ?? '',
    cause: definition.cause ?? null,
    fix: definition.fix ?? '',
    how: definition.how ?? [],
    verify: definition.verify ?? null,
    impact: definition.impact ?? null,
    effort: definition.effort ?? null,
    searchUrl: definition.searchQuery
      ? `https://www.google.com/search?q=${encodeURIComponent(definition.searchQuery)}`
      : null,
  };
}

/**
 * The evidence blob as one readable line.
 *
 * A finding without its measurement is an assertion — "thin content" means
 * nothing next to "words: 84". A pretty-printed JSON block is unreadable in a
 * spreadsheet cell or a list row, so nested values collapse to their JSON and
 * long ones are cut.
 */
const EVIDENCE_LIST_ITEMS = 3;
const humanKey = key => key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();

/**
 * Reads like a sentence fragment, not JSON: the issues table and its CSV are
 * read by people who will never parse `[{"botKey":"gptbot",…}]`.
 */
function evidenceValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value)) {
    if (!value.length) return 'none';
    const more = value.length > EVIDENCE_LIST_ITEMS ? ` +${value.length - EVIDENCE_LIST_ITEMS} more` : '';
    return value.slice(0, EVIDENCE_LIST_ITEMS).map(evidenceValue).join(', ') + more;
  }
  if (typeof value === 'object') {
    return Object.entries(value).map(([key, inner]) => `${humanKey(key)} ${evidenceValue(inner)}`).join(', ');
  }
  return String(value);
}

export function evidenceLine(evidence, { max = 160 } = {}) {
  const entries = Object.entries(evidence ?? {}).filter(([, value]) => value !== null && value !== undefined && value !== '');
  if (!entries.length) return '';
  const parts = entries.map(([key, value]) => {
    const text = evidenceValue(value);
    return `${humanKey(key)}: ${text.length > 60 ? `${text.slice(0, 59)}…` : text}`;
  });
  const line = parts.join(' · ');
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export function urlDetail(scanId, urlId) {
  const urlRow = getUrlRow(urlId);
  const result = getResultRow(urlId);
  if (!urlRow || !result || urlRow.scan_id !== scanId) return null;

  const resources = getUrlResources(urlId);
  const blockedList = resources
    .filter(r => r.blocked)
    .map(r => ({
      url: r.resource_url,
      type: r.resource_type,
      reason: r.block_reason,
      matchedRule: r.matched_rule,
      isThirdParty: !!r.is_third_party,
      status: r.http_status,
    }));

  const facts = json(result.facts_json, null);

  return {
    urlId,
    url: urlRow.url,
    normalizedUrl: urlRow.normalized_url,
    finalUrl: result.final_url,
    score: result.score,
    rawScore: result.raw_score,
    grade: result.grade,
    blocked: !!result.blocked,
    blockReason: result.block_reason,
    state: urlRow.state,

    categories: getCategories(result.id).map(row => ({
      id: row.category,
      label: row.category,
      earned: row.earned,
      max: row.max,
      checks: json(row.checks_json, []),
    })),

    http: {
      status: result.http_status,
      contentType: result.content_type,
      redirectChain: json(result.redirect_chain_json, []),
      hops: result.redirect_hops,
      headers: json(result.response_headers_json, {}),
      error: result.error,
    },

    timing: {
      ttfbMs: result.ttfb_ms,
      domReadyMs: result.dom_ready_ms,
      loadMs: result.load_ms,
      totalMs: result.total_ms,
    },

    parity: {
      rawWords: result.raw_word_count,
      renderedWords: result.rendered_word_count,
      parityPct: result.parity_pct,
      verdict: result.parity_verdict,
      rawLinks: result.raw_link_count,
      renderedLinks: result.rendered_link_count,
      titleMatch: facts?.parity?.titleMatch ?? null,
      h1Match: facts?.parity?.h1Match ?? null,
    },

    meta: {
      title: result.title,
      titleRendered: result.title_rendered,
      h1: result.h1,
      h1Count: result.h1_count,
      metaDescription: result.meta_description,
      metaRobots: result.meta_robots,
      xRobotsTag: result.x_robots_tag,
      canonical: result.canonical,
      canonicalState: result.canonical_state,
      inSitemap: !!result.in_sitemap,
      hreflang: json(result.hreflang_json, []),
      jsonld: json(result.jsonld_json, []),
    },

    resources: {
      cssTotal: result.css_total,
      cssBlocked: result.css_blocked,
      jsTotal: result.js_total,
      jsBlocked: result.js_blocked,
      imgTotal: result.img_total,
      imgNoAlt: result.img_no_alt,
      blockedList,
    },

    render: {
      consoleErrors: result.console_errors,
      pageErrors: result.page_errors,
      fallbackUsed: !!result.render_fallback,
      errorSamples: facts?.render?.errorSamples ?? [],
    },

    bots: getBotResults(urlId).map(row => ({
      botKey: row.bot_key,
      name: row.name,
      tier: row.tier,
      renderEngine: row.render_engine,
      probeMode: row.probe_mode,
      robotsVerdict: row.robots_verdict,
      matchedRule: row.matched_rule,
      httpStatus: row.http_status,
      outcome: row.outcome,
      contentBlind: !!row.content_blind,
      matchesBaseline: !!row.matches_baseline,
      lengthDeltaPct: row.length_delta_pct,
      elapsedMs: row.elapsed_ms,
      flags: json(row.flags_json, []),
      error: row.error,
    })),

    problems: getProblemRows(urlId).map(row => ({
      code: row.code,
      severity: row.severity,
      category: row.category,
      pointsLost: row.points_lost,
      advisory: ADVISORY_CODE_SET.has(row.code),
      // null when the finding was not re-verifiable with a plain request.
      verifyVerdict: row.verify_verdict ?? null,
      verification: json(row.verify_json, null),
      ...problemCopy(row.code),
      evidence: json(row.evidence_json, {}),
      affectedBots: json(row.affected_bots_json, []),
    })),

    psi: psiForUrl(urlId),
    graph: getGraph(urlId),
    inlinks: inlinksFor(urlId, { limit: 50 }),
    outlinks: outlinksFor(urlId, { limit: 100 }),

    artifacts: {
      screenshotUrl: result.screenshot_path ? `/api/scans/${scanId}/urls/${urlId}/screenshot` : null,
      rawHtmlUrl: result.raw_html_path ? `/api/scans/${scanId}/urls/${urlId}/raw.html` : null,
      renderedHtmlUrl: result.rendered_html_path ? `/api/scans/${scanId}/urls/${urlId}/rendered.html` : null,
    },

    diff: {
      available: !!(result.raw_html_path && result.rendered_html_path
        && existsSync(result.raw_html_path) && existsSync(result.rendered_html_path)),
      url: `/api/scans/${scanId}/urls/${urlId}/diff`,
    },
  };
}

export function scanSummary(scanId) {
  const scan = getScan(scanId);
  if (!scan) return null;
  const stats = scanStats(scanId);

  return {
    scanId,
    name: scan.name,
    mode: scan.mode,
    status: scan.status,
    weightsVersion: scan.weightsVersion,
    avgScore: stats.avgScore,
    medianScore: stats.medianScore,
    distribution: scoreDistribution(scanId),
    blockedCount: stats.blockedCount,
    aiBlindCount: stats.aiBlindCount,
    cloakingCount: stats.cloakingCount,
    urlTotal: scan.urlTotal,
    urlDone: scan.urlDone,
    urlFailed: scan.urlFailed,
    topProblems: topProblems(scanId).map(row => ({
      code: row.code,
      severity: row.severity,
      count: row.count,
      urls: row.urlCount,
    })),
    botMatrix: botMatrix(scanId),
    worstUrls: worstUrls(scanId, 20),
    timing: {
      startedAt: scan.startedAt,
      finishedAt: scan.finishedAt,
      durationMs:
        scan.startedAt && scan.finishedAt ? Date.parse(scan.finishedAt) - Date.parse(scan.startedAt) : null,
    },
    // Link-following counts: how many URLs were found, and how many were left
    // out by reason (robots.txt, depth, exclude rules…). Null for a list scan.
    crawl: scan.summaryJson?.crawl ?? null,
  };
}

export function problemsReport(scanId) {
  return topProblems(scanId).map(row => ({
    code: row.code,
    severity: row.severity,
    category: PROBLEM_DEFS[row.code]?.category ?? 'access',
    advisory: ADVISORY_CODE_SET.has(row.code),
    ...problemCopy(row.code),
    count: row.count,
    urlCount: row.urlCount,
    sampleUrls: problemSampleUrls(scanId, row.code, 5),
  }));
}

/**
 * The flat, line-by-line finding list: one entry per URL × problem, filterable
 * and exportable. This is the view a developer works down and a client is sent,
 * as opposed to `problemsReport`, which answers what is wrong site-wide.
 */
export function issuesReport(scanId, options = {}) {
  const { items, total } = listIssues({ scanId, ...options });
  return {
    total,
    totals: issueTotals(scanId),
    items: items.map(row => {
      const copy = problemCopy(row.code);
      return {
        id: row.id,
        urlId: row.url_id,
        url: row.url,
        code: row.code,
        severity: row.severity,
        category: row.category,
        advisory: ADVISORY_CODE_SET.has(row.code),
        pointsLost: row.points_lost,
        verifyVerdict: row.verify_verdict ?? null,
        score: row.score,
        grade: row.grade,
        blocked: !!row.blocked,
        httpStatus: row.http_status,
        title: copy.title,
        why: copy.why,
        fix: copy.fix,
        how: copy.how,
        searchUrl: copy.searchUrl,
        affectedBots: json(row.affected_bots_json, []),
        evidence: evidenceLine(json(row.evidence_json, {})),
      };
    }),
  };
}
