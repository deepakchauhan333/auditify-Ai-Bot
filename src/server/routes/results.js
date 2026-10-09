import { Router } from 'express';
import { readFile } from 'node:fs/promises';
import { diffWords } from 'diff';
import { scanSummary, urlDetail, problemsReport, issuesReport } from '../../report/payloads.js';
import { buildActionPlan, actionPlanMarkdown } from '../../report/actionPlan.js';
import { buildStructure, buildStructureReports } from '../../report/siteStructure.js';
import { brokenInternalLinks } from '../../db/queries/links.js';
import { listUrlResults, botMatrix, matrixUrlsForBot, blockedResources } from '../../db/queries/analytics.js';
import { getResultRow } from '../../db/queries/results.js';
import { listDomains } from '../../db/queries/urls.js';
import { recentEvents } from '../../db/queries/events.js';
import { getScan } from '../../db/queries/scans.js';
import { columnView, listColumnTabs, ColumnQueryError } from '../../db/queries/columns.js';
import { aiVisibilityReport } from '../../report/aiVisibility.js';
import { getConfig } from '../../config.js';
import { readableText, wordCount } from '../../util/text.js';
import { badRequest, notFoundError, asyncRoute, parsePagination, paginated, requireIntParam } from '../middleware.js';

// mergeParams so `:id` from the parent scans router is visible here.
export const resultsRouter = Router({ mergeParams: true });

const SORTS = new Set(['score', 'url', 'parity', 'ttfb', 'words', 'inlinks', 'depth', 'linkscore']);
const OUTCOMES = new Set(['ok', 'blocked', 'blind', 'divergent', 'error', 'skipped']);

function scanId(req) {
  const id = requireIntParam(req.params.id, 'scan id');
  if (!getScan(id)) throw notFoundError(`no scan ${id}`);
  return id;
}

resultsRouter.get('/summary', (req, res) => {
  res.json(scanSummary(scanId(req)));
});

resultsRouter.get('/urls', (req, res) => {
  const id = scanId(req);
  const pagination = parsePagination(req.query, { defaultLimit: 50, maxLimit: 1000 });

  const sort = req.query.sort ?? 'score';
  if (!SORTS.has(sort)) throw badRequest('INVALID_SORT', `sort must be one of ${[...SORTS].join(', ')}`);
  const outcome = req.query.outcome ?? null;
  if (outcome && !OUTCOMES.has(outcome)) throw badRequest('INVALID_OUTCOME', `outcome must be one of ${[...OUTCOMES].join(', ')}`);

  const { items, total } = listUrlResults({
    scanId: id,
    limit: pagination.limit,
    offset: pagination.offset,
    sort,
    dir: req.query.dir ?? 'asc',
    grade: req.query.grade ?? null,
    code: req.query.code ?? null,
    botKey: req.query.botKey ?? null,
    outcome,
    search: req.query.search ?? null,
  });
  res.json(paginated(items, total, pagination));
});

/** Which AI crawlers can read the site, grouped by training / search / live fetch. */
resultsRouter.get('/ai-visibility', (req, res) => {
  res.json(aiVisibilityReport(scanId(req)));
});

/** Screaming Frog-style column tabs: one field across every crawled URL, filterable. */
resultsRouter.get('/columns', (req, res) => {
  scanId(req);
  res.json({ tabs: listColumnTabs() });
});

resultsRouter.get('/columns/:tab', (req, res) => {
  const id = scanId(req);
  const pagination = parsePagination(req.query, { defaultLimit: 100, maxLimit: 1000 });
  try {
    const view = columnView({
      scanId: id,
      tab: req.params.tab,
      filter: req.query.filter ?? 'all',
      sort: req.query.sort ?? 'url',
      dir: req.query.dir ?? 'asc',
      search: req.query.search || null,
      limit: pagination.limit,
      offset: pagination.offset,
      // The scan's own thresholds, so "too long" means what it meant when it ran.
      scoring: { ...getConfig().scoring, ...(getScan(id).configJson?.scoring ?? {}) },
    });
    res.json({ ...view, ...paginated(view.items, view.total, pagination) });
  } catch (err) {
    if (err instanceof ColumnQueryError) throw badRequest(err.code, err.message);
    throw err;
  }
});

resultsRouter.get('/urls/:urlId', (req, res) => {
  const id = scanId(req);
  const detail = urlDetail(id, requireIntParam(req.params.urlId, 'url id'));
  if (!detail) throw notFoundError('no result for that URL');
  res.json(detail);
});

/**
 * Word-level diff of raw versus rendered text. Only available when both HTML
 * captures were stored — the flags are off by default because a 1000-URL scan
 * would otherwise write a few hundred megabytes.
 */
resultsRouter.get(
  '/urls/:urlId/diff',
  asyncRoute(async (req, res) => {
    const id = scanId(req);
    const urlId = requireIntParam(req.params.urlId, 'url id');
    const row = getResultRow(urlId);
    if (!row || row.scan_id !== id) throw notFoundError('no result for that URL');
    if (!row.raw_html_path || !row.rendered_html_path) {
      throw badRequest('CAPTURE_DISABLED', 'enable capture.rawHtml and capture.renderedHtml, then rescan this URL');
    }

    const [rawHtml, renderedHtml] = await Promise.all([
      readFile(row.raw_html_path, 'utf8'),
      readFile(row.rendered_html_path, 'utf8'),
    ]);
    const rawText = readableText(rawHtml);
    const renderedText = readableText(renderedHtml);

    const parts = diffWords(rawText, renderedText).map(part => ({
      type: part.added ? 'added' : part.removed ? 'removed' : 'common',
      text: part.value,
      words: wordCount(part.value),
    }));

    res.json({
      raw: { text: rawText, words: wordCount(rawText) },
      rendered: { text: renderedText, words: wordCount(renderedText) },
      // `hunks` is the summary of what changed; `parts` is the full segmented
      // text, which the viewer needs to show the rendered DOM in full with the
      // JS-injected runs tinted rather than showing the added fragments alone.
      hunks: parts.filter(part => part.type !== 'common' && part.words > 0),
      parts,
    });
  }),
);

const ARTIFACTS = {
  screenshot: { column: 'screenshot_path', type: 'image/png' },
  'raw.html': { column: 'raw_html_path', type: 'text/html; charset=utf-8' },
  'rendered.html': { column: 'rendered_html_path', type: 'text/html; charset=utf-8' },
};

resultsRouter.get(
  '/urls/:urlId/:artifact',
  asyncRoute(async (req, res, next) => {
    const artifact = ARTIFACTS[req.params.artifact];
    if (!artifact) return next();

    const id = scanId(req);
    const row = getResultRow(requireIntParam(req.params.urlId, 'url id'));
    if (!row || row.scan_id !== id || !row[artifact.column]) throw notFoundError('artefact not captured for this URL');

    // Served as a download so a captured page can never execute in the app's origin.
    res.setHeader('Content-Type', artifact.type);
    res.setHeader('Content-Disposition', 'attachment');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.send(await readFile(row[artifact.column]));
  }),
);

resultsRouter.get('/matrix', (req, res) => {
  const id = scanId(req);
  const botKey = req.query.botKey ?? null;
  if (!botKey) return res.json({ items: botMatrix(id) });

  const outcome = req.query.outcome ?? null;
  if (outcome && !OUTCOMES.has(outcome)) throw badRequest('INVALID_OUTCOME', 'unknown outcome');
  res.json({
    botKey,
    items: matrixUrlsForBot(id, botKey, { outcome, limit: Number(req.query.limit) || 500 }).map(row => ({
      urlId: row.urlId,
      url: row.url,
      outcome: row.outcome,
      httpStatus: row.http_status,
      robotsVerdict: row.robots_verdict,
      contentBlind: !!row.content_blind,
      flags: JSON.parse(row.flags_json ?? '[]'),
    })),
  });
});

resultsRouter.get('/problems', (req, res) => {
  res.json({ items: problemsReport(scanId(req)) });
});

const SEVERITIES = new Set(['critical', 'high', 'medium', 'low']);
const ISSUE_SORTS = new Set(['severity', 'url', 'code', 'score']);

/** Every finding, one per row. `/problems` is the same data grouped by code. */
resultsRouter.get('/issues', (req, res) => {
  const id = scanId(req);
  const pagination = parsePagination(req.query, { defaultLimit: 500, maxLimit: 2000 });

  const sort = req.query.sort ?? 'severity';
  if (!ISSUE_SORTS.has(sort)) throw badRequest('INVALID_SORT', `sort must be one of ${[...ISSUE_SORTS].join(', ')}`);
  const severity = req.query.severity ?? null;
  if (severity && !SEVERITIES.has(severity)) throw badRequest('INVALID_SEVERITY', `severity must be one of ${[...SEVERITIES].join(', ')}`);

  const report = issuesReport(id, {
    limit: pagination.limit,
    offset: pagination.offset,
    sort,
    dir: req.query.dir ?? 'asc',
    severity,
    code: req.query.code ?? null,
    category: req.query.category ?? null,
    search: req.query.search ?? null,
  });
  res.json({ ...paginated(report.items, report.total, pagination), totals: report.totals });
});

/** The prioritised fix list a team works from. */
resultsRouter.get('/action-plan', (req, res) => {
  const plan = buildActionPlan(scanId(req), { sampleUrls: Number(req.query.sampleUrls) || 5 });
  if (req.query.format === 'markdown') {
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.send(actionPlanMarkdown(plan));
    return;
  }
  res.json(plan);
});

/** One level of the site's folder tree. Drill in by passing a longer path. */
resultsRouter.get('/structure', (req, res) => {
  const structure = buildStructure(scanId(req), {
    path: req.query.path ?? '/',
    pageLimit: Math.min(Number(req.query.pageLimit) || 500, 2000),
  });
  if (!structure) throw notFoundError('no structure for that scan');
  res.json(structure);
});

/** Orphans, deepest pages, duplicate clusters and the depth histogram. */
resultsRouter.get('/structure-reports', (req, res) => {
  res.json(buildStructureReports(scanId(req), { limit: Math.min(Number(req.query.limit) || 200, 2000) }) ?? {
    orphans: [], deepest: [], unreachable: [], mostLinked: [], duplicates: [], depthDistribution: [],
    totals: { urls: 0, orphans: 0, unreachable: 0, duplicateUrls: 0, maxDepth: null },
  });
});

resultsRouter.get('/broken-links', (req, res) => {
  res.json({ items: brokenInternalLinks(scanId(req), { limit: Math.min(Number(req.query.limit) || 500, 2000) }) });
});

resultsRouter.get('/resources', (req, res) => {
  const id = scanId(req);
  res.json({
    items: blockedResources(id, Number(req.query.limit) || 200).map(row => ({
      url: row.resource_url,
      type: row.resource_type,
      isThirdParty: !!row.is_third_party,
      robotsVerdict: row.robots_verdict,
      matchedRule: row.matched_rule,
      status: row.http_status,
      reason: row.block_reason,
    })),
  });
});

resultsRouter.get('/domains', (req, res) => {
  const id = scanId(req);
  res.json({
    items: listDomains(id).map(row => ({
      domain: row.domain,
      robotsExists: !!row.robots_exists,
      robotsStatus: row.robots_status,
      sitemapUrlCount: row.sitemap_url_count,
      sitemaps: JSON.parse(row.sitemap_urls),
      crawlDelays: JSON.parse(row.crawl_delay_json),
      ip: row.ip_address,
      dnsMs: row.dns_ms,
      tlsVersion: row.tls_version,
      tlsIssuer: row.tls_issuer,
      tlsExpiresAt: row.tls_expires_at,
      httpVersion: row.http_version,
    })),
  });
});

resultsRouter.get('/events', (req, res) => {
  res.json({ items: recentEvents(scanId(req), Number(req.query.limit) || 200) });
});

export default resultsRouter;
