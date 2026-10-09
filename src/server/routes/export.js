import { Router } from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { urlCsvRows, botCsvRows, issueCsvRows, csvRow } from '../../report/csv.js';
import { buildJsonReport, ndjsonReport } from '../../report/json.js';
import { buildHtmlReport } from '../../report/html.js';
import { buildPdfReport } from '../../report/pdf.js';
import { buildActionPlan, actionPlanMarkdown, actionPlanRows, ACTION_PLAN_COLUMNS } from '../../report/actionPlan.js';
import { getScan } from '../../db/queries/scans.js';
import { columnCsvRows, internalLinkCsvRows, externalLinkCsvRows, redirectCsvRows } from '../../report/bulkExports.js';
import { ColumnQueryError } from '../../db/queries/columns.js';
import { getConfig } from '../../config.js';
import { ApiError, badRequest, notFoundError, asyncRoute, requireIntParam } from '../middleware.js';
import { logger } from '../../util/logger.js';

function* taskCsvRows(plan) {
  yield csvRow(ACTION_PLAN_COLUMNS);
  for (const row of actionPlanRows(plan)) yield csvRow(row);
}

export const exportRouter = Router();

function scanOr404(req) {
  const id = requireIntParam(req.params.id, 'scan id');
  const scan = getScan(id);
  if (!scan) throw notFoundError(`no scan ${id}`);
  return scan;
}

function filename(scan, extension) {
  const slug = String(scan.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  return `rillex-${slug || scan.id}-${scan.id}.${extension}`;
}

/** Generators are streamed — building a 10,000-row export in memory is how this OOMs. */
async function streamGenerator(res, generator, { contentType, download }) {
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${download}"`);
  try {
    await pipeline(Readable.from(generator), res);
  } catch (err) {
    logger.warn({ err: err.message }, 'export stream ended early');
  }
}

exportRouter.get(
  '/:id/export.csv',
  asyncRoute(async (req, res) => {
    const scan = scanOr404(req);
    await streamGenerator(res, urlCsvRows(scan.id), {
      contentType: 'text/csv; charset=utf-8',
      download: filename(scan, 'csv'),
    });
  }),
);

/** The column tab on screen — same tab, filter and search — as a spreadsheet. */
exportRouter.get(
  '/:id/export.columns.csv',
  asyncRoute(async (req, res) => {
    const scan = scanOr404(req);
    const tab = String(req.query.tab ?? '');
    const filter = String(req.query.filter ?? 'all');
    let rows;
    try {
      const body = columnCsvRows({
        scanId: scan.id,
        tab,
        filter,
        search: req.query.search || null,
        scoring: { ...getConfig().scoring, ...(scan.configJson?.scoring ?? {}) },
      });
      // Generators are lazy; pull the header now so a bad tab is a 400, not a broken download.
      const header = body.next();
      rows = (function* withHeader() { yield header.value; yield* body; }());
    } catch (err) {
      if (err instanceof ColumnQueryError) throw badRequest(err.code, err.message);
      throw err;
    }
    await streamGenerator(res, rows, { contentType: 'text/csv; charset=utf-8', download: filename(scan, `${tab}-${filter}.csv`) });
  }),
);

for (const [name, rows] of [
  ['links', internalLinkCsvRows],
  ['external-links', externalLinkCsvRows],
  ['redirects', redirectCsvRows],
]) {
  exportRouter.get(
    `/:id/export.${name}.csv`,
    asyncRoute(async (req, res) => {
      const scan = scanOr404(req);
      await streamGenerator(res, rows(scan.id), { contentType: 'text/csv; charset=utf-8', download: filename(scan, `${name}.csv`) });
    }),
  );
}

exportRouter.get(
  '/:id/export.bots.csv',
  asyncRoute(async (req, res) => {
    const scan = scanOr404(req);
    await streamGenerator(res, botCsvRows(scan.id), {
      contentType: 'text/csv; charset=utf-8',
      download: filename(scan, 'bots.csv'),
    });
  }),
);

/**
 * One row per finding — the line-by-line list, not the per-code summary.
 *
 * It honours the same filters as `GET /issues`, so downloading from a filtered
 * screen hands over the list that was on screen rather than the whole scan.
 */
exportRouter.get(
  '/:id/export.issues.csv',
  asyncRoute(async (req, res) => {
    const scan = scanOr404(req);
    const filters = {
      severity: req.query.severity ?? null,
      code: req.query.code ?? null,
      category: req.query.category ?? null,
      search: req.query.search ?? null,
    };
    await streamGenerator(res, issueCsvRows(scan.id, filters), {
      contentType: 'text/csv; charset=utf-8',
      download: filename(scan, filters.severity ? `${filters.severity}.issues.csv` : 'issues.csv'),
    });
  }),
);

exportRouter.get(
  '/:id/export.json',
  asyncRoute(async (req, res) => {
    const scan = scanOr404(req);
    if (req.query.ndjson === '1') {
      await streamGenerator(res, ndjsonReport(scan.id), {
        contentType: 'application/x-ndjson; charset=utf-8',
        download: filename(scan, 'ndjson'),
      });
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename(scan, 'json')}"`);
    res.send(JSON.stringify(buildJsonReport(scan.id), null, 2));
  }),
);

/** One row per task — a spreadsheet a team can assign, prioritise and tick off. */
exportRouter.get(
  '/:id/export.tasks.csv',
  asyncRoute(async (req, res) => {
    const scan = scanOr404(req);
    const plan = buildActionPlan(scan.id);
    await streamGenerator(res, taskCsvRows(plan), {
      contentType: 'text/csv; charset=utf-8',
      download: filename(scan, 'tasks.csv'),
    });
  }),
);

exportRouter.get(
  '/:id/export.md',
  asyncRoute(async (req, res) => {
    const scan = scanOr404(req);
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename(scan, 'md')}"`);
    res.send(actionPlanMarkdown(buildActionPlan(scan.id)));
  }),
);

/** Printed from the standalone HTML report, so the PDF cannot drift from it. */
exportRouter.get(
  '/:id/export.pdf',
  asyncRoute(async (req, res) => {
    const scan = scanOr404(req);
    const pdf = await buildPdfReport(scan.id, { landscape: req.query.landscape === '1' });
    if (!pdf) throw new ApiError(500, 'PDF_FAILED', 'the report could not be rendered to PDF');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename(scan, 'pdf')}"`);
    res.send(pdf);
  }),
);

exportRouter.get('/:id/export.html', (req, res) => {
  const scan = scanOr404(req);
  const html = buildHtmlReport(scan.id);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename(scan, 'html')}"`);
  res.send(html);
});

export default exportRouter;
