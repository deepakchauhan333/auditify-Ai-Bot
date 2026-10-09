import {
  botMatrix, topProblems, scoreDistribution, scanStats, worstUrls, duplicateTitles, duplicateH1s,
  duplicateMetaDescriptions,
} from '../db/queries/analytics.js';
import { storedFacts, rewriteScore } from '../db/queries/results.js';
import { setScanSummary, getScan } from '../db/queries/scans.js';
import { score } from '../scoring/scorer.js';
import { buildSiteGraph } from './siteGraph.js';
import { applySiteFindings } from './siteFindings.js';
import { getConfig } from '../config.js';
import { logger } from '../util/logger.js';

/**
 * Cross-URL second pass. Duplicate titles and H1s can only be known once every
 * URL is done, so the affected pages are re-scored from their stored facts —
 * no re-crawling, because the scorer is pure and the facts are persisted.
 */
export function applyCrossUrlPass(scanId, { config = getConfig() } = {}) {
  const titleGroups = duplicateTitles(scanId);
  const h1Groups = duplicateH1s(scanId);
  const descriptionGroups = duplicateMetaDescriptions(scanId);
  const empty = { rescored: 0, duplicateTitles: 0, duplicateH1s: 0, duplicateMetaDescriptions: 0 };
  if (!titleGroups.length && !h1Groups.length && !descriptionGroups.length) return empty;

  const affected = new Map();
  const collect = (groups, key, countKey) => {
    for (const group of groups) {
      for (const id of String(group.ids).split(',').map(Number)) {
        const entry = affected.get(id) ?? {
          title: false, h1: false, metaDescription: false, titleCount: 0, h1Count: 0, metaDescriptionCount: 0,
        };
        entry[key] = true;
        entry[countKey] = group.n;
        affected.set(id, entry);
      }
    }
  };
  collect(titleGroups, 'title', 'titleCount');
  collect(h1Groups, 'h1', 'h1Count');
  collect(descriptionGroups, 'metaDescription', 'metaDescriptionCount');

  const factRows = new Map(storedFacts(scanId).map(row => [row.url_id, row.facts_json]));
  let rescored = 0;

  for (const [urlId, duplicates] of affected) {
    const raw = factRows.get(urlId);
    if (!raw) continue;
    try {
      const facts = JSON.parse(raw);
      facts.duplicates = duplicates;
      rewriteScore({ scanId, urlId, scored: score(facts, { config }) });
      rescored++;
    } catch (err) {
      logger.warn({ urlId, err: err.message }, 'cross-URL rescore failed');
    }
  }

  logger.info(
    { scanId, rescored, titles: titleGroups.length, h1s: h1Groups.length, descriptions: descriptionGroups.length },
    'cross-URL pass complete',
  );
  return {
    rescored,
    duplicateTitles: titleGroups.length,
    duplicateH1s: h1Groups.length,
    duplicateMetaDescriptions: descriptionGroups.length,
  };
}

/** Scan-level rollup per SCORING.md §7, stored on the scans row. */
export function buildSummary(scanId, { config = getConfig(), timing = null } = {}) {
  const stats = scanStats(scanId, config);
  const matrix = botMatrix(scanId);

  // The dashboard's stacked bars depend on this holding for every row.
  for (const row of matrix) {
    const sum = row.ok + row.blocked + row.blind + row.divergent + row.error;
    if (sum !== row.probedCount) {
      logger.error({ scanId, botKey: row.botKey, sum, probedCount: row.probedCount }, 'bot matrix invariant violated');
    }
  }

  return {
    avgScore: stats.avgScore,
    medianScore: stats.medianScore,
    distribution: scoreDistribution(scanId),
    blockedCount: stats.blockedCount,
    aiBlindCount: stats.aiBlindCount,
    cloakingCount: stats.cloakingCount,
    topProblems: topProblems(scanId),
    botMatrix: matrix,
    worstUrls: worstUrls(scanId, 20),
    timing,
  };
}

export function finalizeScan(scanId, { config = getConfig(), timing = null, crawl = null } = {}) {
  // Order matters: the graph resolves link targets and computes depth, which the
  // site-wide findings then read. The cross-URL pass goes before the findings
  // because rewriteScore replaces a URL's whole problem list — run after, it
  // silently deleted the orphan and broken-link findings of every page that
  // shared a title, H1 or description with another.
  const graph = buildSiteGraph(scanId);
  const crossUrl = applyCrossUrlPass(scanId, { config });
  const siteFindings = applySiteFindings(scanId, { config });

  // A rescore finalizes again without a crawl in hand; the frontier counts from
  // the crawl itself must survive it.
  const crawlStats = crawl ?? getScan(scanId)?.summaryJson?.crawl ?? null;
  const summary = buildSummary(scanId, { config, timing });
  setScanSummary(scanId, {
    avgScore: summary.avgScore,
    medianScore: summary.medianScore,
    summary: { ...summary, crossUrl, graph, siteFindings, crawl: crawlStats },
  });
  return { ...summary, graph, siteFindings, crawl: crawlStats };
}

/** `ok + blocked + blind + divergent + error === probedCount`, per bot. */
export function assertMatrixInvariant(matrix) {
  const violations = matrix.filter(
    row => row.ok + row.blocked + row.blind + row.divergent + row.error !== row.probedCount,
  );
  return { valid: violations.length === 0, violations };
}
