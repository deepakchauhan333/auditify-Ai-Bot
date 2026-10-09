import { Router } from 'express';
import { prepareScan, ScanSetupError, estimateDurationMs } from '../../engine/scanSetup.js';
import { startScan, pauseScan, resumeScan, cancelScan, isRunning } from '../../engine/runner.js';
import { removeScanArtifacts } from '../../engine/artifacts.js';
import { finalizeScan } from '../../engine/summary.js';
import { score } from '../../scoring/scorer.js';
import { getWeights } from '../../scoring/weights.js';
import { storedFacts, rewriteScore } from '../../db/queries/results.js';
import * as scanQueries from '../../db/queries/scans.js';
import { enrichScanWithPsi, PsiUnavailableError } from '../../apis/psi.js';
import { getConfig } from '../../config.js';
import { getDb } from '../../db/index.js';
import { logger } from '../../util/logger.js';
import { scanSummary } from '../../report/payloads.js';
import { streamScan } from '../sse.js';
import { resultsRouter } from './results.js';
import { ApiError, badRequest, conflict, notFoundError, asyncRoute, parsePagination, paginated, requireIntParam } from '../middleware.js';

export const scansRouter = Router();

function loadScan(req) {
  const id = requireIntParam(req.params.id, 'scan id');
  const scan = scanQueries.getScan(id);
  if (!scan) throw notFoundError(`no scan ${id}`);
  return scan;
}

scansRouter.post('/', (req, res) => {
  try {
    const result = prepareScan({
      name: req.body?.name,
      urls: req.body?.urls ?? [],
      mode: req.body?.mode ?? 'standard',
      botKeys: req.body?.botKeys ?? null,
      config: req.body?.config ?? {},
      ownershipAck: req.body?.ownershipAck === true,
      source: req.body?.source ?? 'manual',
    });
    res.status(201).json({
      ...result.scan,
      urlTotal: result.urlTotal,
      duplicates: result.duplicates,
      invalid: result.invalid,
      domains: result.domains,
      estimatedDurationMs: estimateDurationMs(result.scan.mode, result.urlTotal),
    });
  } catch (err) {
    if (err instanceof ScanSetupError) throw new ApiError(400, err.code, err.message, err.details);
    throw err;
  }
});

scansRouter.get('/', (req, res) => {
  const pagination = parsePagination(req.query, { defaultLimit: 20 });
  const { items, total } = scanQueries.listScans({
    status: req.query.status ?? null,
    limit: pagination.limit,
    offset: pagination.offset,
  });
  res.json(paginated(items.map(scan => ({ ...scan, running: isRunning(scan.id) })), total, pagination));
});

scansRouter.get('/:id', (req, res) => {
  const scan = loadScan(req);
  res.json({ ...scan, running: isRunning(scan.id) });
});

scansRouter.post('/:id/start', (req, res) => {
  const scan = loadScan(req);
  if (isRunning(scan.id)) throw conflict('SCAN_RUNNING', 'scan is already running');
  if (scan.status === 'completed') throw conflict('SCAN_COMPLETED', 'scan has already finished — create a new one');
  // Starting a cancelled scan would crawl only its leftovers and then report it
  // `completed`, as if the URLs skipped at cancel time had been checked.
  if (scan.status === 'cancelled') throw conflict('SCAN_CANCELLED', 'scan was cancelled — create a new one');

  startScan(scan.id);
  res.status(202).json({ status: 'running', startedAt: new Date().toISOString() });
});

scansRouter.post('/:id/pause', (req, res) => {
  const scan = loadScan(req);
  if (!pauseScan(scan.id)) throw conflict('SCAN_NOT_RUNNING', 'scan is not running');
  res.json({ status: 'paused' });
});

scansRouter.post('/:id/resume', (req, res) => {
  const scan = loadScan(req);
  if (!resumeScan(scan.id)) throw conflict('SCAN_NOT_PAUSED', 'scan is not paused');
  res.json({ status: 'running' });
});

scansRouter.post('/:id/cancel', (req, res) => {
  const scan = loadScan(req);
  if (scan.status === 'completed' || scan.status === 'cancelled') {
    throw conflict('SCAN_FINISHED', `scan is already ${scan.status}`);
  }
  cancelScan(scan.id);
  res.json({ status: 'cancelled' });
});

scansRouter.delete(
  '/:id',
  asyncRoute(async (req, res) => {
    const scan = loadScan(req);
    if (isRunning(scan.id)) throw conflict('SCAN_RUNNING', 'cancel the scan before deleting it');

    // Filesystem artefacts are not covered by ON DELETE CASCADE.
    await removeScanArtifacts(scan.id);
    // No VACUUM here: it is synchronous and rewrites the whole file, which froze
    // every request for 10-15 s on a few-hundred-MB database. SQLite reuses the
    // freed pages; `node src/cli.js vacuum` reclaims the disk space on demand.
    scanQueries.deleteScan(scan.id);
    res.json({ deleted: true, id: scan.id });
  }),
);

/** Recomputes from stored facts with the current weights — possible because the scorer is pure. */
scansRouter.post('/:id/rescore', (req, res) => {
  const scan = loadScan(req);
  if (isRunning(scan.id)) throw conflict('SCAN_RUNNING', 'cannot rescore a running scan');

  const config = getConfig();
  const before = scanSummary(scan.id);
  let updated = 0;
  let failed = 0;

  // One transaction: per-URL commits made rescoring a large scan crawl, and a
  // failure halfway would leave half the scan on the new weights.
  getDb().transaction(rows => {
    for (const row of rows) {
      try {
        rewriteScore({ scanId: scan.id, urlId: row.url_id, scored: score(JSON.parse(row.facts_json), { config }) });
        updated++;
      } catch (err) {
        logger.warn({ scanId: scan.id, urlId: row.url_id, err: err.message }, 'rescore failed for URL');
        failed++;
      }
    }
  })(storedFacts(scan.id));
  finalizeScan(scan.id, { config });
  const after = scanSummary(scan.id);

  res.json({
    updated,
    failed,
    weightsVersion: getWeights().version,
    avgScoreBefore: before?.avgScore ?? null,
    avgScoreAfter: after?.avgScore ?? null,
  });
});

/** Optional Core Web Vitals enrichment. Never affects the score — see docs/WORK.md phase 6. */
scansRouter.post(
  '/:id/psi',
  asyncRoute(async (req, res) => {
    const scan = loadScan(req);
    try {
      res.json(await enrichScanWithPsi(scan.id, { limit: Number(req.body?.limit) || 25 }));
    } catch (err) {
      if (err instanceof PsiUnavailableError) {
        // Switched off is the user's choice, not an outage — say so plainly.
        if (!getConfig().psi.enabled) throw conflict('PSI_DISABLED', 'PageSpeed is turned off — enable it in Settings');
        throw new ApiError(503, err.code, err.message);
      }
      throw err;
    }
  }),
);

scansRouter.get('/:id/stream', (req, res) => {
  const id = requireIntParam(req.params.id, 'scan id');
  if (!scanQueries.getScan(id)) throw notFoundError(`no scan ${id}`);
  streamScan(req, res, id);
});

scansRouter.use('/:id', resultsRouter);

export default scansRouter;
