import { getDb } from '../index.js';
import { getConfig } from '../../config.js';

/**
 * Append-only per-scan log. Capped so a 10,000-URL scan cannot grow the table
 * without bound — the oldest debug/info rows are trimmed, warnings and errors
 * are kept.
 */
export function appendEvent(scanId, { level = 'info', stage = null, urlId = null, event = null, message, data = null }) {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO scan_events (scan_id, level, stage, url_id, event, message, data)
       VALUES (@scanId, @level, @stage, @urlId, @event, @message, @data)`,
    )
    .run({
      scanId,
      level,
      stage,
      urlId,
      event,
      message,
      data: data === null ? null : JSON.stringify(data),
    });

  maybeTrim(db, scanId);
  return info.lastInsertRowid;
}

let sinceTrim = 0;

function maybeTrim(db, scanId) {
  // Counting on every insert would dominate the write cost; check periodically.
  if (++sinceTrim < 200) return;
  sinceTrim = 0;
  const cap = getConfig().events.maxPerScan;
  const count = db.prepare('SELECT COUNT(*) AS n FROM scan_events WHERE scan_id = ?').get(scanId).n;
  if (count <= cap) return;
  db.prepare(
    `DELETE FROM scan_events WHERE id IN (
       SELECT id FROM scan_events WHERE scan_id = ? AND level IN ('debug','info')
       ORDER BY id ASC LIMIT ?)`,
  ).run(scanId, count - cap);
}

export function listEvents(scanId, { afterId = 0, limit = 500 } = {}) {
  return getDb()
    .prepare('SELECT * FROM scan_events WHERE scan_id = ? AND id > ? ORDER BY id ASC LIMIT ?')
    .all(scanId, afterId, limit)
    .map(toApiEvent);
}

export function recentEvents(scanId, limit = 200) {
  return getDb()
    .prepare('SELECT * FROM scan_events WHERE scan_id = ? ORDER BY id DESC LIMIT ?')
    .all(scanId, limit)
    .map(toApiEvent)
    .reverse();
}

function toApiEvent(row) {
  return {
    id: row.id,
    ts: row.ts,
    level: row.level,
    stage: row.stage,
    urlId: row.url_id,
    event: row.event,
    message: row.message,
    data: row.data ? JSON.parse(row.data) : null,
  };
}
