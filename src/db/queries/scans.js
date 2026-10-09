import { getDb } from '../index.js';

export function toApiScan(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    targetDomain: row.target_domain,
    mode: row.mode,
    status: row.status,
    botKeys: JSON.parse(row.bot_keys),
    configJson: JSON.parse(row.config_json),
    weightsVersion: row.weights_version,
    urlTotal: row.url_total,
    urlDone: row.url_done,
    urlFailed: row.url_failed,
    avgScore: row.avg_score,
    medianScore: row.median_score,
    summaryJson: row.summary_json ? JSON.parse(row.summary_json) : null,
    error: row.error,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

export function createScan({ name, targetDomain, mode, botKeys, config, weightsVersion }) {
  const info = getDb()
    .prepare(
      `INSERT INTO scans (name, target_domain, mode, bot_keys, config_json, weights_version)
       VALUES (@name, @targetDomain, @mode, @botKeys, @config, @weightsVersion)`,
    )
    .run({
      name,
      targetDomain: targetDomain ?? null,
      mode,
      botKeys: JSON.stringify(botKeys),
      config: JSON.stringify(config),
      weightsVersion,
    });
  return info.lastInsertRowid;
}

export function getScanRow(id) {
  return getDb().prepare('SELECT * FROM scans WHERE id = ?').get(id) ?? null;
}

export function getScan(id) {
  return toApiScan(getScanRow(id));
}

export function listScans({ status = null, limit = 20, offset = 0 } = {}) {
  const rows = getDb()
    .prepare(
      `SELECT * FROM scans
       WHERE (@status IS NULL OR status = @status)
       ORDER BY created_at DESC, id DESC
       LIMIT @limit OFFSET @offset`,
    )
    .all({ status, limit, offset });
  const total = getDb()
    .prepare('SELECT COUNT(*) AS n FROM scans WHERE (@status IS NULL OR status = @status)')
    .get({ status }).n;
  return { items: rows.map(toApiScan), total };
}

export function setScanStatus(id, status, extra = {}) {
  const fields = ['status = @status'];
  if ('startedAt' in extra) fields.push('started_at = @startedAt');
  if ('finishedAt' in extra) fields.push('finished_at = @finishedAt');
  if ('error' in extra) fields.push('error = @error');
  getDb()
    .prepare(`UPDATE scans SET ${fields.join(', ')} WHERE id = @id`)
    .run({ id, status, startedAt: extra.startedAt ?? null, finishedAt: extra.finishedAt ?? null, error: extra.error ?? null });
}

export function setUrlTotal(id, total) {
  getDb().prepare('UPDATE scans SET url_total = ? WHERE id = ?').run(total, id);
}

export function setScanSummary(id, { avgScore, medianScore, summary }) {
  getDb()
    .prepare('UPDATE scans SET avg_score = @avgScore, median_score = @medianScore, summary_json = @summary WHERE id = @id')
    .run({ id, avgScore, medianScore, summary: JSON.stringify(summary) });
}

export function incrementFailed(id) {
  getDb().prepare('UPDATE scans SET url_failed = url_failed + 1 WHERE id = ?').run(id);
}

export function scanProgress(id) {
  return getDb()
    .prepare('SELECT url_total AS total, url_done AS done, url_failed AS failed, status FROM scans WHERE id = ?')
    .get(id);
}

export function deleteScan(id) {
  return getDb().prepare('DELETE FROM scans WHERE id = ?').run(id).changes;
}

export function runningScanIds() {
  return getDb().prepare("SELECT id FROM scans WHERE status IN ('running','paused')").all().map(r => r.id);
}

/**
 * Called at boot, when no scan in this process can be running yet. A row still
 * marked `running` belonged to a process that died mid-crawl; marking it paused
 * puts it on the normal Resume path, and finished URLs are checkpointed so
 * nothing is fetched twice. It is not restarted automatically — a reboot should
 * not silently relaunch thousands of requests at someone's site.
 */
export function markInterruptedScans() {
  const db = getDb();
  const ids = db.prepare("SELECT id FROM scans WHERE status = 'running'").all().map(r => r.id);
  const pause = db.prepare("UPDATE scans SET status = 'paused' WHERE id = ?");
  db.transaction(list => { for (const id of list) pause.run(id); })(ids);
  return ids;
}
