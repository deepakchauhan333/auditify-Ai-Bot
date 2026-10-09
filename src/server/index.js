import express from 'express';
import { pathToFileURL } from 'node:url';
import { getConfig, resolvePath } from '../config.js';
import { getDb, dbPath, dbSizeBytes } from '../db/index.js';
import { migrate, schemaVersion } from '../db/migrate.js';
import { APP_VERSION } from '../version.js';
import { logger } from '../util/logger.js';
import { browserStatus } from '../engine/browserPool.js';
import { mountRoutes } from './routes/index.js';
import { notFound, errorHandler } from './middleware.js';
import { requireAuth, authEnabled, bootstrapUserFromEnv } from './auth.js';
import { countUsers, purgeExpired } from '../db/queries/users.js';
import { markInterruptedScans } from '../db/queries/scans.js';
import { appendEvent } from '../db/queries/events.js';

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

const startedAt = Date.now();

export function createApp() {
  const config = getConfig();
  const app = express();

  app.disable('x-powered-by');
  app.set('etag', false);
  app.use(express.json({ limit: '8mb' }));
  app.use(express.urlencoded({ extended: false, limit: '8mb' }));
  // Behind a reverse proxy, req.ip and req.secure are only meaningful once
  // Express is told to read the forwarded headers.
  if (config.auth?.trustProxy) app.set('trust proxy', 1);

  // Before every route, including /api/health, which reveals a database path.
  app.use(requireAuth);

  app.get('/api/health', (req, res) => {
    const body = {
      ok: true,
      version: APP_VERSION,
      schemaVersion: schemaVersion(),
      uptimeMs: Date.now() - startedAt,
    };
    // The database path and browser state are operational detail. On a public
    // deployment health has to stay reachable for a load balancer, so it answers
    // without a session — which means it must also say less.
    if (!authEnabled() || req.user) {
      body.browser = browserStatus();
      body.db = { path: config.paths.dbFile, sizeBytes: dbSizeBytes() };
    }
    res.json(body);
  });

  mountRoutes(app);

  // No build step means "edit the file, refresh the page" has to work. Cached
  // ES modules would silently serve stale code, so static assets are never cached.
  app.use(express.static(resolvePath('public'), {
    index: 'index.html',
    extensions: ['html'],
    etag: false,
    lastModified: false,
    setHeaders: res => res.setHeader('Cache-Control', 'no-store'),
  }));

  // Hash routing means every non-API path is the shell; anything under /api that
  // reached here is a genuine 404.
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/') || req.method !== 'GET') return next();
    res.sendFile(resolvePath('public/index.html'));
  });

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

function recoverInterruptedScans() {
  for (const scanId of markInterruptedScans()) {
    appendEvent(scanId, {
      level: 'warn',
      event: 'scan:paused',
      message: 'scan was interrupted when the server stopped — resume it to continue',
    });
    logger.warn({ scanId }, 'scan was interrupted by a restart — marked paused');
  }
}

/**
 * Async even where it throws immediately. A mix of synchronous throw and
 * rejected promise means `startServer().catch(...)` misses the synchronous case
 * and the process dies on an uncaught exception instead of exiting cleanly.
 */
export async function startServer() {
  const config = getConfig();
  const { host, port } = config.server;

  migrate(getDb());
  purgeExpired();
  bootstrapUserFromEnv(config);
  recoverInterruptedScans();

  /**
   * The interlock. Binding beyond loopback publishes a crawler trigger: a deep
   * scan of 1,000 URLs is around 38,000 requests at one host, sent from this
   * server's IP and attributed to whoever owns it. Refusing to start is the only
   * response that cannot be ignored — a warning in a log gets missed.
   */
  if (!LOOPBACK.has(host)) {
    if (!authEnabled()) {
      throw new Error([
        `server.host is "${host}", which is reachable beyond this machine, but auth.enabled is false.`,
        'Enable authentication and create a user first:',
        '  node src/cli.js user add <username>',
        'Or set server.host back to 127.0.0.1.',
      ].join('\n'));
    }
    if (countUsers() === 0) {
      throw new Error([
        'Authentication is enabled but no users exist, so nobody could sign in',
        'and the server would be an open door.',
        '  node src/cli.js user add <username>',
      ].join('\n'));
    }
    logger.warn(
      { host, users: countUsers() },
      'binding beyond loopback — anyone who reaches this URL and signs in can make this server crawl any site',
    );
  }
  const app = createApp();

  return new Promise((resolve, reject) => {
    let listening = false;

    const server = app.listen(port, host, () => {
      listening = true;
      logger.info({ url: `http://${host}:${port}`, db: dbPath() }, 'rillex bot vision ready');
      resolve(server);
    });

    server.on('error', err => {
      // Only a failure *before* the socket is listening is a startup failure.
      // Windows can deliver a late bind error on the second address of a
      // dual-stack listen after the first has already succeeded — reporting that
      // as "port already in use" tells the user the server did not start while
      // it is sitting there happily serving requests.
      if (listening) {
        logger.warn({ err: err.message, code: err.code }, 'server error after startup — still listening');
        return;
      }
      if (err.code === 'EADDRINUSE') {
        logger.error(
          { port },
          `port ${port} is already in use — another copy is probably still running. `
          + 'Stop it, or set server.port in config.json',
        );
      } else {
        logger.error({ err: err.message }, 'server failed to start');
      }
      reject(err);
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Listen failures are logged where they happen; a refused config (the
  // loopback interlock, a missing user) throws before that and would otherwise
  // exit with nothing on screen to say why.
  startServer().catch(err => {
    if (err?.syscall !== 'listen') logger.error({ err: err?.message, code: err?.code }, 'server refused to start');
    process.exit(1);
  });
}
