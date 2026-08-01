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

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

const startedAt = Date.now();

export function createApp() {
  const config = getConfig();
  const app = express();

  app.disable('x-powered-by');
  app.set('etag', false);
  app.use(express.json({ limit: '8mb' }));
  app.use(express.urlencoded({ extended: false, limit: '8mb' }));

  app.get('/api/health', (req, res) => {
    res.json({
      ok: true,
      version: APP_VERSION,
      schemaVersion: schemaVersion(),
      uptimeMs: Date.now() - startedAt,
      browser: browserStatus(),
      db: { path: config.paths.dbFile, sizeBytes: dbSizeBytes() },
    });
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

export function startServer() {
  const config = getConfig();
  const { host, port } = config.server;

  // The server has no auth layer. Binding anything but loopback would expose an
  // unauthenticated crawler trigger to the network.
  if (!LOOPBACK.has(host)) {
    throw new Error(`server.host must be a loopback address, got "${host}"`);
  }

  migrate(getDb());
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
  startServer().catch(() => process.exit(1));
}
