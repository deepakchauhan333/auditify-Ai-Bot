import { getDb } from '../index.js';

/**
 * Users, sessions and failed-login records.
 *
 * All of it only matters when `auth.enabled` is on, which is only needed when
 * the server is reachable by more than this machine.
 */

export function createUser({ username, passwordHash }) {
  return getDb()
    .prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)')
    .run(username, passwordHash).changes;
}

export function setPassword(username, passwordHash) {
  return getDb()
    .prepare('UPDATE users SET password_hash = ? WHERE username = ?')
    .run(passwordHash, username).changes;
}

/** Deleting the user cascades to their sessions, which signs them out everywhere. */
export function deleteUser(username) {
  return getDb().prepare('DELETE FROM users WHERE username = ?').run(username).changes;
}

export function getUser(username) {
  return getDb()
    .prepare('SELECT username, password_hash AS passwordHash, created_at AS createdAt, last_login_at AS lastLoginAt FROM users WHERE username = ?')
    .get(username) ?? null;
}

/** Never selects password_hash — this feeds the UI and the CLI listing. */
export function listUsers() {
  return getDb()
    .prepare('SELECT username, created_at AS createdAt, last_login_at AS lastLoginAt FROM users ORDER BY username')
    .all();
}

export function countUsers() {
  return getDb().prepare('SELECT COUNT(*) AS n FROM users').get().n;
}

export function recordLogin(username) {
  getDb().prepare("UPDATE users SET last_login_at = datetime('now') WHERE username = ?").run(username);
}

/**
 * Every timestamp in this table is written and compared by SQLite, never by
 * JavaScript.
 *
 * Mixing the two is silently broken. `datetime('now')` yields
 * `2026-08-01 12:52:35` and `toISOString()` yields `2026-08-01T12:52:35.869Z`;
 * compared as strings, the space sorts below the `T`, so *every* row looks older
 * than any JS-generated cutoff. That defect made the login lockout never fire
 * and left expired sessions un-swept. Parsing the space form back in JS is no
 * better — `new Date('2026-08-01 12:52:35')` is read as local time while SQLite
 * meant UTC.
 */
export function createSession({ id, username, csrfToken, expiresInHours, ip }) {
  const db = getDb();
  const write = db.transaction(() => {
    // Opportunistic sweep: expired rows are worthless and this is the only
    // moment the table is guaranteed to be touched.
    db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run();
    db.prepare(
      `INSERT INTO sessions (id, username, csrf_token, expires_at, ip)
       VALUES (?, ?, ?, datetime('now', ?), ?)`,
    ).run(id, username, csrfToken, `+${Number(expiresInHours)} hours`, ip ?? null);
  });
  write();
  return id;
}

/** `expired` is decided by SQLite so the caller never parses a timestamp. */
export function getSession(id) {
  if (!id) return null;
  return getDb()
    .prepare(
      `SELECT id, username, csrf_token AS csrfToken, expires_at AS expiresAt,
              created_at AS createdAt, last_seen_at AS lastSeenAt, ip,
              (expires_at < datetime('now')) AS expired
       FROM sessions WHERE id = ?`,
    )
    .get(id) ?? null;
}

export function touchSession(id) {
  getDb().prepare("UPDATE sessions SET last_seen_at = datetime('now') WHERE id = ?").run(id);
}

export function deleteSession(id) {
  return getDb().prepare('DELETE FROM sessions WHERE id = ?').run(id).changes;
}

/** Used when a password changes — every existing session for that user dies. */
export function deleteSessionsFor(username) {
  return getDb().prepare('DELETE FROM sessions WHERE username = ?').run(username).changes;
}

export function listSessions(username) {
  return getDb()
    .prepare(
      `SELECT id, username, created_at AS createdAt, last_seen_at AS lastSeenAt, expires_at AS expiresAt, ip
       FROM sessions WHERE (@username IS NULL OR username = @username) ORDER BY last_seen_at DESC`,
    )
    .all({ username: username ?? null });
}

export function recordFailure({ username, ip }) {
  getDb().prepare('INSERT INTO login_failures (username, ip) VALUES (?, ?)').run(username ?? null, ip ?? null);
}

/**
 * The higher of the two counts. Per-IP alone lets a botnet spread attempts
 * across addresses; per-username alone lets one address work through a list.
 */
export function countFailures({ username, ip, withinMinutes = 15 }) {
  const db = getDb();
  const cutoff = `-${Number(withinMinutes)} minutes`;
  const byUser = db
    .prepare("SELECT COUNT(*) AS n FROM login_failures WHERE username = ? AND at > datetime('now', ?)")
    .get(username ?? null, cutoff).n;
  const byIp = db
    .prepare("SELECT COUNT(*) AS n FROM login_failures WHERE ip = ? AND at > datetime('now', ?)")
    .get(ip ?? null, cutoff).n;
  return Math.max(byUser, byIp);
}

export function clearFailures({ username, ip }) {
  getDb().prepare('DELETE FROM login_failures WHERE username = ? OR ip = ?').run(username ?? null, ip ?? null);
}

/** Housekeeping, called at boot. */
export function purgeExpired() {
  const db = getDb();
  const sessions = db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run().changes;
  const failures = db.prepare("DELETE FROM login_failures WHERE at < datetime('now', '-1 day')").run().changes;
  return { sessions, failures };
}
