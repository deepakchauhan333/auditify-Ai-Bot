import { Router } from 'express';
import { getDb } from '../../db/index.js';
import { getScan } from '../../db/queries/scans.js';
import { botMatrix, topProblems } from '../../db/queries/analytics.js';
import { registrableDomain } from '../../util/url.js';
import { badRequest, notFoundError } from '../middleware.js';

export const compareRouter = Router();

function urlScores(scanId) {
  return new Map(
    getDb()
      .prepare(
        `SELECT u.normalized_url AS url, r.score, r.grade, r.blocked,
                (SELECT group_concat(p.code) FROM problems p WHERE p.url_id = u.id) AS codes
         FROM urls u JOIN url_results r ON r.url_id = u.id WHERE u.scan_id = ?`,
      )
      .all(scanId)
      .map(row => [row.url, row]),
  );
}

function problemCounts(scanId) {
  return new Map(topProblems(scanId).map(row => [row.code, row]));
}

compareRouter.post('/', (req, res) => {
  const idA = Number(req.body?.scanA);
  const idB = Number(req.body?.scanB);
  if (!Number.isInteger(idA) || !Number.isInteger(idB)) throw badRequest('INVALID_ID', 'scanA and scanB are required');

  const scanA = getScan(idA);
  const scanB = getScan(idB);
  if (!scanA || !scanB) throw notFoundError('one of the scans does not exist');
  if (scanA.targetDomain && scanB.targetDomain
      && registrableDomain(scanA.targetDomain) !== registrableDomain(scanB.targetDomain)) {
    throw badRequest('SCAN_MISMATCH', 'the two scans target different sites');
  }

  // URLs are matched on normalized_url, so a changed tracking parameter does not
  // read as a removed page.
  const a = urlScores(idA);
  const b = urlScores(idB);

  let improved = 0;
  let regressed = 0;
  let unchanged = 0;
  const added = [];
  const removed = [];
  const topRegressions = [];

  for (const [url, rowB] of b) {
    const rowA = a.get(url);
    if (!rowA) {
      added.push(url);
      continue;
    }
    const delta = rowB.score - rowA.score;
    if (delta > 0) improved++;
    else if (delta < 0) {
      regressed++;
      const before = new Set(String(rowA.codes ?? '').split(',').filter(Boolean));
      topRegressions.push({
        url,
        scoreBefore: rowA.score,
        scoreAfter: rowB.score,
        delta,
        newProblems: String(rowB.codes ?? '').split(',').filter(code => code && !before.has(code)),
      });
    } else unchanged++;
  }
  for (const url of a.keys()) {
    if (!b.has(url)) removed.push(url);
  }

  const problemsA = problemCounts(idA);
  const problemsB = problemCounts(idB);
  const problemDelta = [...new Set([...problemsA.keys(), ...problemsB.keys()])]
    .map(code => {
      const before = problemsA.get(code)?.urlCount ?? 0;
      const after = problemsB.get(code)?.urlCount ?? 0;
      return { code, severity: (problemsB.get(code) ?? problemsA.get(code)).severity, before, after, delta: after - before };
    })
    .filter(entry => entry.delta !== 0)
    .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));

  const matrixA = new Map(botMatrix(idA).map(row => [row.botKey, row]));
  const botDelta = botMatrix(idB)
    .map(row => {
      const before = matrixA.get(row.botKey);
      if (!before) return null;
      return { botKey: row.botKey, name: row.name, okBefore: before.ok, okAfter: row.ok, delta: row.ok - before.ok };
    })
    .filter(entry => entry && entry.delta !== 0)
    .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));

  res.json({
    scanA: { id: scanA.id, name: scanA.name, mode: scanA.mode, avgScore: scanA.avgScore, finishedAt: scanA.finishedAt },
    scanB: { id: scanB.id, name: scanB.name, mode: scanB.mode, avgScore: scanB.avgScore, finishedAt: scanB.finishedAt },
    // Quick mode does not render, so its scores are not comparable with a
    // standard or deep scan of the same site: "14 improved" with no change made.
    modeMismatch: scanA.mode !== scanB.mode,
    avgScoreDelta:
      scanA.avgScore === null || scanB.avgScore === null ? null : Number((scanB.avgScore - scanA.avgScore).toFixed(2)),
    urls: { improved, regressed, unchanged, added: added.length, removed: removed.length },
    problemDelta,
    botDelta,
    topRegressions: topRegressions.sort((x, y) => x.delta - y.delta).slice(0, 20),
  });
});

export default compareRouter;
