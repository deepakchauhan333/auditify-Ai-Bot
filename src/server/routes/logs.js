import { Router } from 'express';
import { createWriteStream } from 'node:fs';
import { mkdir, stat, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { analyzeLogFile, listAnalyses, getAnalysis, listHits, neverCrawled } from '../../logs/analyzer.js';
import { logFindings } from '../../logs/findings.js';
import { getScan } from '../../db/queries/scans.js';
import { getDb } from '../../db/index.js';
import { getConfig, resolvePath } from '../../config.js';
import { ApiError, badRequest, notFoundError, asyncRoute, parsePagination, paginated, requireIntParam } from '../middleware.js';
import { logger } from '../../util/logger.js';

export const logsRouter = Router();

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const forbidden = (code, message) => new ApiError(403, code, message);

const VERDICTS = new Set(['verified', 'spoofed', 'unverified', 'n/a']);

async function receiveUpload(req) {
  const dir = resolvePath(getConfig().paths.dataDir, 'logs');
  await mkdir(dir, { recursive: true });
  const name = String(req.query.filename ?? 'access.log').replace(/[^\w.\-]/g, '_');
  const target = path.join(dir, `${Date.now()}-${name}`);
  await pipeline(req, createWriteStream(target));
  return target;
}

/**
 * Accepts either a streamed body upload (`Content-Type: application/octet-stream`,
 * `?filename=access.log`) or a JSON body naming a file already on this machine.
 * The second form matters because access logs are routinely gigabytes, and this
 * is a local tool with direct filesystem access.
 */
logsRouter.post(
  '/',
  asyncRoute(async (req, res) => {
    const contentType = String(req.headers['content-type'] ?? '');
    let file;
    let uploaded = false;

    if (contentType.includes('application/json')) {
      // Reading a path is a convenience for the person sitting at this machine.
      // Once the server is reachable from elsewhere it would let any signed-in
      // user read files off the server's disk, so only uploads are accepted then.
      if (!LOOPBACK_HOSTS.has(getConfig().server.host)) {
        throw forbidden('PATH_INPUT_DISABLED', 'upload the log file — reading a server path is only allowed on a local install');
      }
      file = req.body?.path;
      if (!file) throw badRequest('MISSING_FIELD', 'supply { path } or upload the file as the request body');
      try {
        await stat(file);
      } catch (err) {
        logger.warn({ file, err: err.message }, 'log path not readable');
        throw badRequest('FILE_NOT_FOUND', `cannot read ${file}`);
      }
    } else if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/')) {
      // The urlencoded parser has already consumed the body, so this used to
      // create an empty analysis with no error.
      throw badRequest('INVALID_UPLOAD', 'send the log as the raw request body (application/octet-stream)');
    } else {
      file = await receiveUpload(req);
      uploaded = true;
    }

    try {
      const result = await analyzeLogFile(file, { name: req.body?.name ?? req.query.filename ?? null });
      res.status(201).json(result);
    } catch (err) {
      if (uploaded) await unlink(file).catch(() => {});
      logger.error({ file, err: err.message }, 'log analysis failed');
      throw err;
    }
  }),
);

logsRouter.get('/', (req, res) => {
  res.json({ items: listAnalyses() });
});

logsRouter.get('/:id', (req, res) => {
  const analysis = getAnalysis(requireIntParam(req.params.id, 'analysis id'));
  if (!analysis) throw notFoundError('no such log analysis');
  res.json({
    id: analysis.id,
    name: analysis.name,
    sourceFile: analysis.source_file,
    lineCount: analysis.line_count,
    dateFrom: analysis.date_from,
    dateTo: analysis.date_to,
    createdAt: analysis.created_at,
    summary: analysis.summary,
  });
});

/**
 * The plain-language layer: a score, a verdict, and every finding with what it
 * means and what to do. The raw summary above is the numbers; this is what they
 * are telling you.
 */
logsRouter.get('/:id/findings', (req, res) => {
  const id = requireIntParam(req.params.id, 'analysis id');
  if (!getAnalysis(id)) throw notFoundError('no such log analysis');

  const findings = logFindings(id);
  if (!findings) {
    // A log with no recognisable hits is a finding about the file, not the site.
    res.json({
      analysisId: id,
      score: null,
      grade: 'unknown',
      headline: 'Nothing in this file could be read as web traffic.',
      findings: [],
      counts: { critical: 0, high: 0, medium: 0, low: 0 },
      stats: null,
    });
    return;
  }
  res.json(findings);
});

logsRouter.get('/:id/hits', (req, res) => {
  const id = requireIntParam(req.params.id, 'analysis id');
  if (!getAnalysis(id)) throw notFoundError('no such log analysis');

  const verified = req.query.verified ?? null;
  if (verified && !VERDICTS.has(verified)) throw badRequest('INVALID_VERDICT', 'unknown verification verdict');

  const pagination = parsePagination(req.query, { defaultLimit: 100, maxLimit: 1000 });
  const { items, total } = listHits(id, {
    botKey: req.query.botKey ?? null,
    verified,
    status: req.query.status ? Number(req.query.status) : null,
    path: req.query.path ?? null,
    limit: pagination.limit,
    offset: pagination.offset,
  });
  res.json(paginated(items, total, pagination));
});

/** Joins simulated coverage against real crawler behaviour. */
logsRouter.get('/:id/never-crawled', (req, res) => {
  const id = requireIntParam(req.params.id, 'analysis id');
  if (!getAnalysis(id)) throw notFoundError('no such log analysis');

  const scanId = requireIntParam(req.query.scanId, 'scanId');
  if (!getScan(scanId)) throw notFoundError(`no scan ${scanId}`);
  res.json(neverCrawled(id, scanId, { limit: Number(req.query.limit) || 500 }));
});

logsRouter.delete(
  '/:id',
  asyncRoute(async (req, res) => {
    const id = requireIntParam(req.params.id, 'analysis id');
    const db = getDb();
    const row = db.prepare('SELECT source_file FROM log_analysis WHERE id = ?').get(id);
    if (!row) throw notFoundError('no such log analysis');
    db.prepare('DELETE FROM log_analysis WHERE id = ?').run(id);

    // Only our own upload copies are removed. A file the user pointed at by path
    // is theirs, and deleting an analysis must never delete their server log.
    const uploadsDir = resolvePath(getConfig().paths.dataDir, 'logs');
    if (path.dirname(path.resolve(row.source_file)) === uploadsDir) {
      await unlink(row.source_file).catch(err => {
        if (err.code !== 'ENOENT') logger.warn({ file: row.source_file, err: err.message }, 'could not remove uploaded log');
      });
    }
    res.json({ deleted: true, id });
  }),
);

export default logsRouter;
