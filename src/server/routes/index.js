import { botsRouter } from './bots.js';
import { scansRouter } from './scans.js';
import { discoverRouter } from './discover.js';
import { settingsRouter } from './settings.js';
import { authRouter } from './auth.js';
import { integrationsRouter } from './integrations.js';
import { libraryRouter } from './library.js';
import { exportRouter } from './export.js';
import { compareRouter } from './compare.js';
import { logsRouter } from './logs.js';

export function mountRoutes(app) {
  app.use('/api/bots', botsRouter);
  app.use('/api/discover', discoverRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/integrations', integrationsRouter);
  app.use('/api/library', libraryRouter);
  app.use('/api/logs', logsRouter);
  app.use('/api/compare', compareRouter);
  // exportRouter shares the /api/scans prefix; mount it first so its concrete
  // export.* paths win over the scans router's generic handlers.
  app.use('/api/scans', exportRouter);
  app.use('/api/scans', scansRouter);
  return app;
}
