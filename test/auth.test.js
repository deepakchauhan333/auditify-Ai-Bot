import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-auth');

const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { getConfig, saveOverrides, mergeConfig } = await import('../src/config.js');
const { createApp } = await import('../src/server/index.js');
const auth = await import('../src/server/auth.js');
const users = await import('../src/db/queries/users.js');

const PASSWORD = 'a-long-enough-test-password';
let app;

/** Signs in and returns an agent that keeps the cookies, plus the CSRF token. */
async function signIn(username = 'tester', password = PASSWORD) {
  const agent = request.agent(app);
  const response = await agent.post('/api/auth/login').send({ username, password });
  return { agent, response, csrf: response.body.csrfToken };
}

beforeAll(() => {
  migrate(getDb());
  saveOverrides(mergeConfig(getConfig(), { auth: { enabled: true, maxLoginAttempts: 3, lockoutMinutes: 15 } }));
  app = createApp();
});

beforeEach(() => {
  const db = getDb();
  db.prepare('DELETE FROM sessions').run();
  db.prepare('DELETE FROM login_failures').run();
  db.prepare('DELETE FROM users').run();
  users.createUser({ username: 'tester', passwordHash: auth.hashPassword(PASSWORD) });
});

afterAll(() => {
  closeDb();
  temp.cleanup();
});

describe('password hashing', () => {
  it('produces a salted scrypt hash that verifies', () => {
    const hash = auth.hashPassword(PASSWORD);
    expect(hash.startsWith('scrypt$32768$8$1$')).toBe(true);
    expect(auth.verifyPassword(PASSWORD, hash)).toBe(true);
  });

  it('salts, so the same password never produces the same hash', () => {
    expect(auth.hashPassword(PASSWORD)).not.toBe(auth.hashPassword(PASSWORD));
  });

  it('rejects a wrong password and a malformed stored hash without throwing', () => {
    const hash = auth.hashPassword(PASSWORD);
    expect(auth.verifyPassword('wrong', hash)).toBe(false);
    expect(auth.verifyPassword(PASSWORD, 'garbage')).toBe(false);
    expect(auth.verifyPassword(PASSWORD, null)).toBe(false);
    expect(auth.verifyPassword(PASSWORD, 'scrypt$1$1$1$notbase64$alsonot')).toBe(false);
  });

  it('never stores the password itself', () => {
    const hash = auth.hashPassword(PASSWORD);
    expect(hash).not.toContain(PASSWORD);
  });
});

describe('signing in', () => {
  it('refuses every API route without a session', async () => {
    for (const path of ['/api/scans', '/api/bots', '/api/settings', '/api/logs']) {
      const response = await request(app).get(path).expect(401);
      expect(response.body.error.code).toBe('NOT_AUTHENTICATED');
    }
  });

  it('refuses the same routes when the path is spelled in another case', async () => {
    for (const path of ['/API/settings', '/Api/bots', '/api/SCANS', '/API/scans/1/export.json']) {
      await request(app).get(path).expect(401);
    }
    await request(app).post('/API/scans').send({ urls: ['https://example.com'], ownershipAck: true }).expect(401);
  });

  it('accepts the right password and returns a CSRF token', async () => {
    const { response } = await signIn();
    expect(response.status).toBe(200);
    expect(response.body.user).toEqual({ username: 'tester' });
    expect(response.body.csrfToken).toHaveLength(43);
  });

  it('sets an HttpOnly, SameSite=Strict session cookie', async () => {
    const { response } = await signIn();
    const session = response.headers['set-cookie'].find(c => c.startsWith('rillex_session='));
    expect(session).toContain('HttpOnly');
    expect(session).toContain('SameSite=Strict');
  });

  it('leaves the CSRF cookie readable, because the page has to echo it back', async () => {
    const { response } = await signIn();
    const csrf = response.headers['set-cookie'].find(c => c.startsWith('rillex_csrf='));
    expect(csrf).not.toContain('HttpOnly');
  });

  it('gives the same answer for a wrong password and a user that does not exist', async () => {
    const wrongPassword = await request(app).post('/api/auth/login').send({ username: 'tester', password: 'nope' });
    const noSuchUser = await request(app).post('/api/auth/login').send({ username: 'ghost', password: 'nope' });

    // Different answers here are how a username list gets enumerated.
    expect(wrongPassword.status).toBe(noSuchUser.status);
    expect(wrongPassword.body.error.code).toBe(noSuchUser.body.error.code);
    expect(wrongPassword.body.error.message).toBe(noSuchUser.body.error.message);
  });

  it('lets a signed-in agent through', async () => {
    const { agent } = await signIn();
    await agent.get('/api/scans').expect(200);
  });

  it('reports the session without one, so the shell knows to show a login box', async () => {
    const response = await request(app).get('/api/auth/session').expect(200);
    expect(response.body).toEqual({ authRequired: true, user: null });
  });

  it('signs out and the session stops working immediately', async () => {
    const { agent, csrf } = await signIn();
    await agent.get('/api/scans').expect(200);
    await agent.post('/api/auth/logout').set('X-Rillex-Csrf', csrf).expect(200);
    await agent.get('/api/scans').expect(401);
  });
});

describe('lockout', () => {
  it('counts a failure recorded a moment ago as inside the window', () => {
    // Regression guard. SQLite writes `2026-08-01 12:52:35` and toISOString()
    // writes `2026-08-01T12:52:35.869Z`; compared as strings the space sorts
    // below the T, so every stored row looked older than any JS cutoff and the
    // lockout silently never fired.
    users.recordFailure({ username: 'tester', ip: '10.0.0.1' });
    expect(users.countFailures({ username: 'tester', ip: '10.0.0.1', withinMinutes: 15 })).toBe(1);
    expect(users.countFailures({ username: 'nobody', ip: '10.0.0.9', withinMinutes: 15 })).toBe(0);
  });

  it('locks after the configured number of failures', async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      await request(app).post('/api/auth/login').send({ username: 'tester', password: 'wrong' }).expect(401);
    }
    const locked = await request(app).post('/api/auth/login').send({ username: 'tester', password: 'wrong' });
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('LOCKED_OUT');
  });

  it('locks out the correct password too, so guessing cannot be confirmed', async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      await request(app).post('/api/auth/login').send({ username: 'tester', password: 'wrong' });
    }
    await request(app).post('/api/auth/login').send({ username: 'tester', password: PASSWORD }).expect(429);
  });

  it('clears the count after a successful sign-in', async () => {
    await request(app).post('/api/auth/login').send({ username: 'tester', password: 'wrong' }).expect(401);
    await signIn();
    expect(users.countFailures({ username: 'tester', ip: '::ffff:127.0.0.1', withinMinutes: 60 })).toBe(0);
  });
});

describe('CSRF', () => {
  it('rejects a state-changing request with no token', async () => {
    const { agent } = await signIn();
    const response = await agent.post('/api/scans').send({ urls: ['https://example.com'], ownershipAck: true });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('CSRF_FAILED');
  });

  it('rejects a token that is not this session\'s', async () => {
    const { agent } = await signIn();
    const response = await agent.post('/api/auth/logout').set('X-Rillex-Csrf', 'a'.repeat(43));
    expect(response.status).toBe(403);
  });

  it('accepts the session\'s own token', async () => {
    const { agent, csrf } = await signIn();
    await agent.post('/api/auth/logout').set('X-Rillex-Csrf', csrf).expect(200);
  });

  it('does not ask for a token on a read', async () => {
    const { agent } = await signIn();
    await agent.get('/api/bots').expect(200);
  });
});

describe('sessions', () => {
  it('refuses an expired session and deletes it', async () => {
    const { agent } = await signIn();
    const [session] = users.listSessions('tester');
    // Expired using SQLite's own clock and format. Writing a JS ISO string here
    // is the very defect this column's handling was fixed for.
    getDb().prepare("UPDATE sessions SET expires_at = datetime('now', '-1 hour') WHERE id = ?")
      .run(session.id);

    const response = await agent.get('/api/scans');
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('SESSION_EXPIRED');
    expect(users.getSession(session.id)).toBeNull();
  });

  it('refuses a session id that was never issued', async () => {
    await request(app).get('/api/scans').set('Cookie', 'rillex_session=made-up').expect(401);
  });

  it('ends every session when the password changes', async () => {
    const first = await signIn();
    const second = await signIn();

    await first.agent.post('/api/auth/password')
      .set('X-Rillex-Csrf', first.csrf)
      .send({ currentPassword: PASSWORD, newPassword: 'another-long-password' })
      .expect(200);

    // A password change after a suspected compromise is worthless if the
    // attacker's existing session survives it.
    await first.agent.get('/api/scans').expect(401);
    await second.agent.get('/api/scans').expect(401);
  });

  it('refuses a password change with the wrong current password', async () => {
    const { agent, csrf } = await signIn();
    const response = await agent.post('/api/auth/password')
      .set('X-Rillex-Csrf', csrf)
      .send({ currentPassword: 'wrong', newPassword: 'another-long-password' });
    expect(response.status).toBe(401);
  });

  it('refuses a new password below the minimum length', async () => {
    const { agent, csrf } = await signIn();
    const response = await agent.post('/api/auth/password')
      .set('X-Rillex-Csrf', csrf)
      .send({ currentPassword: PASSWORD, newPassword: 'short' });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('WEAK_PASSWORD');
  });
});

describe('what an unauthenticated caller can see', () => {
  it('answers health, because a load balancer needs it', async () => {
    const response = await request(app).get('/api/health').expect(200);
    expect(response.body.ok).toBe(true);
  });

  it('withholds the database path from health until signed in', async () => {
    const anonymous = await request(app).get('/api/health').expect(200);
    expect(anonymous.body.db).toBeUndefined();
    expect(JSON.stringify(anonymous.body)).not.toContain('.db');

    const { agent } = await signIn();
    const signedIn = await agent.get('/api/health').expect(200);
    expect(signedIn.body.db.path).toBeTruthy();
  });

  it('serves the shell, which is empty until an API call succeeds', async () => {
    await request(app).get('/').expect(200);
  });
});

describe('the startup interlock', () => {
  it('refuses a non-loopback host when auth is off', async () => {
    const { startServer } = await import('../src/server/index.js');
    saveOverrides(mergeConfig(getConfig(), { auth: { enabled: false }, server: { host: '0.0.0.0' } }));

    await expect(startServer()).rejects.toThrow(/auth\.enabled is false/);
    saveOverrides(mergeConfig(getConfig(), { auth: { enabled: true }, server: { host: '127.0.0.1' } }));
  });

  it('refuses a non-loopback host when auth is on but nobody can sign in', async () => {
    const { startServer } = await import('../src/server/index.js');
    getDb().prepare('DELETE FROM users').run();
    saveOverrides(mergeConfig(getConfig(), { auth: { enabled: true }, server: { host: '0.0.0.0' } }));

    await expect(startServer()).rejects.toThrow(/no users exist/);
    saveOverrides(mergeConfig(getConfig(), { server: { host: '127.0.0.1' } }));
  });
});

describe('bootstrapping the first account from the environment', () => {
  const setEnv = (user, password) => {
    if (user === null) delete process.env.RILLEX_ADMIN_USER;
    else process.env.RILLEX_ADMIN_USER = user;
    if (password === null) delete process.env.RILLEX_ADMIN_PASSWORD;
    else process.env.RILLEX_ADMIN_PASSWORD = password;
  };

  afterEach(() => setEnv(null, null));

  it('does nothing when the variables are absent', () => {
    setEnv(null, null);
    expect(auth.bootstrapUserFromEnv(getConfig())).toBeNull();
  });

  it('creates the account a container deployment cannot create by hand', () => {
    getDb().prepare('DELETE FROM users').run();
    setEnv('Owner', 'a-long-enough-bootstrap-password');

    expect(auth.bootstrapUserFromEnv(getConfig())).toBe('owner');
    expect(users.getUser('owner')).toBeTruthy();
  });

  it('never overwrites an account that already exists', () => {
    const before = users.getUser('tester').passwordHash;
    setEnv('tester', 'a-completely-different-password');

    // Leaving the variable set must not silently reset a password that has
    // since been changed.
    expect(auth.bootstrapUserFromEnv(getConfig())).toBeNull();
    expect(users.getUser('tester').passwordHash).toBe(before);
  });

  it('refuses a password below the minimum rather than creating a weak account', () => {
    getDb().prepare('DELETE FROM users').run();
    setEnv('owner', 'short');

    expect(auth.bootstrapUserFromEnv(getConfig())).toBeNull();
    expect(users.countUsers()).toBe(0);
  });
});

describe('the port a container host assigns', () => {
  it('reads PORT, which is what Railway, Render and Fly set', async () => {
    // Without this the app listens on 7788, the platform health-checks the port
    // it assigned, and the deploy fails with nothing in the logs to explain it.
    const { loadConfig } = await import('../src/config.js');
    process.env.PORT = '4321';
    try {
      expect(loadConfig({ reload: true }).server.port).toBe(4321);
    } finally {
      delete process.env.PORT;
      loadConfig({ reload: true });
    }
  });
});
