import { Router } from 'express';
import { getConfig } from '../../config.js';
import { logger } from '../../util/logger.js';
import * as users from '../../db/queries/users.js';
import {
  verifyPassword, issueSession, clearSession, checkLockout, clientIp, authEnabled,
  parseCookies, SESSION_COOKIE,
} from '../auth.js';
import { ApiError, badRequest, asyncRoute } from '../middleware.js';

export const authRouter = Router();

/**
 * Told to the client before anything else, so the shell knows whether to show a
 * login screen. Deliberately reveals nothing beyond that: not usernames, not
 * how many accounts exist.
 */
authRouter.get('/session', (req, res) => {
  if (!authEnabled()) {
    res.json({ authRequired: false, user: null });
    return;
  }
  const session = users.getSession(parseCookies(req.headers.cookie)[SESSION_COOKIE] ?? '');
  res.json({
    authRequired: true,
    user: session && !session.expired ? { username: session.username } : null,
  });
});

authRouter.post('/login', asyncRoute(async (req, res) => {
  if (!authEnabled()) throw badRequest('AUTH_DISABLED', 'authentication is not enabled');

  const username = String(req.body?.username ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  if (!username || !password) throw badRequest('MISSING_FIELD', 'username and password are required');

  const ip = clientIp(req);
  checkLockout(username, ip);

  const user = users.getUser(username);
  // The comparison runs even when the user does not exist, against a hash that
  // cannot match. Skipping it would make "no such user" measurably faster than
  // "wrong password", which is how a username list gets enumerated.
  const stored = user?.passwordHash ?? 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAA';
  const ok = verifyPassword(password, stored) && !!user;

  if (!ok) {
    users.recordFailure({ username, ip });
    logger.warn({ username, ip }, 'failed login');
    // One message for both causes, for the same reason.
    throw new ApiError(401, 'BAD_CREDENTIALS', 'incorrect username or password');
  }

  users.clearFailures({ username, ip });
  users.recordLogin(username);
  const { csrfToken } = issueSession(req, res, username);
  logger.info({ username, ip }, 'signed in');

  res.json({ user: { username }, csrfToken });
}));

authRouter.post('/logout', (req, res) => {
  clearSession(req, res);
  res.json({ ok: true });
});

/**
 * Changing a password ends every other session for that user, which is the
 * whole point of changing it after a suspected compromise.
 */
authRouter.post('/password', asyncRoute(async (req, res) => {
  if (!authEnabled()) throw badRequest('AUTH_DISABLED', 'authentication is not enabled');
  if (!req.user) throw new ApiError(401, 'NOT_AUTHENTICATED', 'sign in to continue');

  const current = String(req.body?.currentPassword ?? '');
  const next = String(req.body?.newPassword ?? '');
  const minimum = getConfig().auth?.minPasswordLength ?? 12;
  if (next.length < minimum) {
    throw badRequest('WEAK_PASSWORD', `the new password must be at least ${minimum} characters`);
  }

  const user = users.getUser(req.user.username);
  if (!user || !verifyPassword(current, user.passwordHash)) {
    throw new ApiError(401, 'BAD_CREDENTIALS', 'the current password is incorrect');
  }

  const { hashPassword } = await import('../auth.js');
  users.setPassword(user.username, hashPassword(next));
  users.deleteSessionsFor(user.username);
  clearSession(req, res);
  logger.info({ username: user.username }, 'password changed — all sessions ended');

  res.json({ ok: true, signedOut: true });
}));

export default authRouter;
