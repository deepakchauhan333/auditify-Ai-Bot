import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { getConfig } from '../config.js';
import { logger } from '../util/logger.js';
import * as users from '../db/queries/users.js';
import { ApiError } from './middleware.js';

/**
 * Authentication for a deployment that is reachable by more than this machine.
 *
 * The tool binds loopback by default and needs none of this. It exists because
 * a public deployment turns the scanner into something anyone who finds the URL
 * can aim: a deep scan of 1,000 URLs is roughly 38,000 requests at one host,
 * sent from the server's IP address and attributed to whoever owns it.
 *
 * No new dependency. scrypt, timing-safe comparison and CSPRNG bytes are all in
 * `node:crypto`, and sessions live in SQLite so a restart does not sign
 * everyone out.
 */

/**
 * OWASP's floor for scrypt — roughly 100ms per hash on a modern CPU.
 *
 * `maxmem` has to be raised explicitly: these parameters need 128 · N · r bytes,
 * which is exactly Node's 32 MB default, and scrypt refuses at the boundary.
 */
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 };

const SESSION_COOKIE = 'rillex_session';
const CSRF_COOKIE = 'rillex_csrf';
const CSRF_HEADER = 'x-rillex-csrf';

/** Methods that change something and therefore need the CSRF token. */
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Reachable without a session — everything else requires one. */
const PUBLIC_PATHS = new Set(['/api/auth/login', '/api/auth/session', '/api/health']);

export function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, SCRYPT.keylen, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

/**
 * Always does the full comparison. Returning early on a malformed hash, or
 * comparing with `===`, leaks timing information about the stored value.
 */
export function verifyPassword(password, stored) {
  const parts = String(stored ?? '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const [, N, r, p, salt, expected] = parts;
  try {
    const derived = scryptSync(password, Buffer.from(salt, 'base64'), SCRYPT.keylen, {
      N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem,
    });
    const expectedBuffer = Buffer.from(expected, 'base64');
    if (derived.length !== expectedBuffer.length) return false;
    return timingSafeEqual(derived, expectedBuffer);
  } catch (err) {
    logger.warn({ err: err.message }, 'password verification failed');
    return false;
  }
}

/** 256 bits from the CSPRNG. Session ids are bearer credentials. */
const newToken = () => randomBytes(32).toString('base64url');

function parseCookies(header) {
  const jar = {};
  for (const pair of String(header ?? '').split(';')) {
    const index = pair.indexOf('=');
    if (index < 1) continue;
    jar[pair.slice(0, index).trim()] = decodeURIComponent(pair.slice(index + 1).trim());
  }
  return jar;
}

/**
 * `Secure` is set only when the request arrived over TLS. Setting it
 * unconditionally would make login silently impossible on a plain-HTTP
 * deployment — the browser accepts the Set-Cookie and never sends it back.
 */
function cookieOptions(req, maxAgeMs) {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: req.secure || req.get('x-forwarded-proto') === 'https',
    path: '/',
    maxAge: maxAgeMs,
  };
}

export function issueSession(req, res, username) {
  const config = getConfig();
  const hours = config.auth?.sessionHours ?? 12;
  const maxAge = hours * 3600 * 1000;

  const sessionId = newToken();
  const csrfToken = newToken();
  users.createSession({ id: sessionId, username, csrfToken, expiresInHours: hours, ip: clientIp(req) });

  res.cookie(SESSION_COOKIE, sessionId, cookieOptions(req, maxAge));
  // Readable by JavaScript on purpose: the front-end has to echo it back in a
  // header, which is what proves the request came from our own page rather than
  // from a form on someone else's.
  res.cookie(CSRF_COOKIE, csrfToken, { ...cookieOptions(req, maxAge), httpOnly: false });
  return { sessionId, csrfToken };
}

export function clearSession(req, res) {
  const sessionId = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (sessionId) users.deleteSession(sessionId);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.clearCookie(CSRF_COOKIE, { path: '/' });
}

export function clientIp(req) {
  // Only trust the proxy header when a proxy is actually configured; otherwise
  // a client can set it freely and defeat per-IP rate limiting.
  if (getConfig().auth?.trustProxy) {
    const forwarded = req.get('x-forwarded-for');
    if (forwarded) return forwarded.split(',')[0].trim();
  }
  return req.ip ?? req.socket?.remoteAddress ?? 'unknown';
}

/**
 * Per-IP and per-username lockout. Counting both matters: per-IP alone lets a
 * botnet spread attempts across addresses, and per-username alone lets one
 * address work through a user list.
 */
export function checkLockout(username, ip) {
  const config = getConfig().auth ?? {};
  const max = config.maxLoginAttempts ?? 10;
  const attempts = users.countFailures({ username, ip, withinMinutes: config.lockoutMinutes ?? 15 });
  if (attempts >= max) {
    logger.warn({ username, ip, attempts }, 'login locked out');
    throw new ApiError(429, 'LOCKED_OUT', `too many failed attempts — try again in ${config.lockoutMinutes ?? 15} minutes`);
  }
}

export function authEnabled(config = getConfig()) {
  return !!config.auth?.enabled;
}

/**
 * Creates the first account from the environment, if one is described there.
 *
 * A container host is not a machine you can easily open a shell on, so
 * `user add` is not a realistic way to bootstrap Railway or Render. Without
 * this, a fresh deployment starts, refuses to serve because no account exists,
 * and there is no obvious way in. Same pattern Grafana and friends use.
 *
 * Never overwrites an existing account, so leaving the variable set does not
 * silently reset a password that has since been changed.
 */
export function bootstrapUserFromEnv(config = getConfig()) {
  const username = process.env.RILLEX_ADMIN_USER?.trim().toLowerCase();
  const password = process.env.RILLEX_ADMIN_PASSWORD;
  if (!username || !password) return null;

  if (users.getUser(username)) {
    logger.debug({ username }, 'bootstrap account already exists, leaving it alone');
    return null;
  }

  const minimum = config.auth?.minPasswordLength ?? 12;
  if (password.length < minimum) {
    logger.error({ username, minimum }, 'RILLEX_ADMIN_PASSWORD is too short — no account created');
    return null;
  }

  users.createUser({ username, passwordHash: hashPassword(password) });
  logger.warn(
    { username },
    'created the first account from the environment — change the password and remove '
    + 'RILLEX_ADMIN_PASSWORD, which is readable by anyone who can see the deployment config',
  );
  return username;
}

/**
 * Rejects a request that has no valid session, and enforces the CSRF token on
 * anything that changes state.
 */
export function requireAuth(req, res, next) {
  if (!authEnabled()) return next();

  // Express matches routes case-insensitively, so `/API/settings` reaches the
  // settings router. The gate has to compare the same way or it waves those
  // requests through unauthenticated.
  const path = req.path.toLowerCase();

  // Public paths still resolve the session when one is present. /api/health has
  // to answer a load balancer without credentials, but it should say more to
  // someone who is signed in, and it cannot do that if req.user is never set.
  if (PUBLIC_PATHS.has(path)) {
    const session = users.getSession(parseCookies(req.headers.cookie)[SESSION_COOKIE] ?? '');
    if (session && !session.expired) req.user = { username: session.username };
    return next();
  }
  // Everything outside /api is the static shell, which reveals nothing on its
  // own — the screens are empty until an API call succeeds.
  if (!path.startsWith('/api/')) return next();

  const jar = parseCookies(req.headers.cookie);
  const session = users.getSession(jar[SESSION_COOKIE] ?? '');

  if (!session) {
    return next(new ApiError(401, 'NOT_AUTHENTICATED', 'sign in to continue'));
  }
  if (session.expired) {
    users.deleteSession(session.id);
    return next(new ApiError(401, 'SESSION_EXPIRED', 'your session has expired'));
  }

  if (UNSAFE_METHODS.has(req.method)) {
    const presented = req.get(CSRF_HEADER);
    // Compared against the session's stored token, not against the cookie: a
    // cookie-versus-header check alone is satisfied by anyone who can set a
    // cookie on the domain.
    if (!presented || !safeEqual(presented, session.csrfToken)) {
      logger.warn({ path: req.path, ip: clientIp(req) }, 'request rejected — CSRF token missing or wrong');
      return next(new ApiError(403, 'CSRF_FAILED', 'missing or invalid CSRF token'));
    }
  }

  users.touchSession(session.id);
  req.user = { username: session.username };
  return next();
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export { SESSION_COOKIE, CSRF_COOKIE, CSRF_HEADER, PUBLIC_PATHS, parseCookies };
