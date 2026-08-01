import Database from 'better-sqlite3';
import { mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { getConfig, resolvePath } from '../config.js';
import { logger } from '../util/logger.js';

let handle = null;
let handlePath = null;

/**
 * WAL is mandatory: the orchestrator writes while the HTTP server reads, and
 * without it every dashboard request blocks the crawl.
 */
function applyPragmas(db) {
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('cache_size = -64000');
}

export function openDb(file) {
  const target = file ?? resolvePath(getConfig().paths.dbFile);
  mkdirSync(path.dirname(target), { recursive: true });
  const db = new Database(target);
  applyPragmas(db);
  logger.debug({ file: target }, 'database opened');
  return db;
}

export function getDb() {
  if (!handle) {
    handlePath = resolvePath(getConfig().paths.dbFile);
    handle = openDb(handlePath);
  }
  return handle;
}

export function dbPath() {
  return handlePath ?? resolvePath(getConfig().paths.dbFile);
}

export function dbSizeBytes() {
  try {
    return statSync(dbPath()).size;
  } catch (err) {
    if (err.code !== 'ENOENT') logger.warn({ err: err.message }, 'could not stat database file');
    return 0;
  }
}

export function closeDb() {
  if (!handle) return;
  try {
    handle.close();
  } catch (err) {
    logger.warn({ err: err.message }, 'database close failed');
  }
  handle = null;
}

/** Reclaim pages after a scan delete — SQLite never returns them to the OS otherwise. */
export function vacuum() {
  try {
    getDb().exec('VACUUM');
  } catch (err) {
    logger.warn({ err: err.message }, 'vacuum failed');
  }
}
