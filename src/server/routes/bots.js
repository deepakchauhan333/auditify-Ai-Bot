import { Router } from 'express';
import { listBots, getBot, updateBot, createBot } from '../../db/queries/bots.js';
import { CONTROL_BOT_KEY } from '../../bots/registry.js';
import { badRequest, conflict, notFoundError, asyncRoute } from '../middleware.js';

const TIERS = new Set(['search', 'ai', 'social', 'control']);
const IMMUTABLE = ['key', 'tier', 'company'];

export const botsRouter = Router();

botsRouter.get('/', (req, res) => {
  const { tier, enabled } = req.query;
  if (tier && !TIERS.has(tier)) throw badRequest('INVALID_TIER', `tier must be one of ${[...TIERS].join(', ')}`);
  const items = listBots({
    tier: tier ?? null,
    enabled: enabled === undefined ? null : enabled === 'true',
  });
  res.json({ items, total: items.length });
});

botsRouter.get('/:key', (req, res) => {
  const bot = getBot(req.params.key);
  if (!bot) throw notFoundError(`no bot "${req.params.key}"`);
  res.json(bot);
});

botsRouter.patch('/:key', (req, res) => {
  const { key } = req.params;
  const existing = getBot(key);
  if (!existing) throw notFoundError(`no bot "${key}"`);

  const attempted = IMMUTABLE.filter(f => f in req.body && req.body[f] !== existing[f]);
  if (attempted.length) {
    throw badRequest('IMMUTABLE_FIELD', `${attempted.join(', ')} cannot be changed`, { fields: attempted });
  }
  // Without a real-browser control there is no cloaking detection at all.
  if (key === CONTROL_BOT_KEY && req.body.enabled === false) {
    throw badRequest('CONTROL_BOT_LOCKED', `${CONTROL_BOT_KEY} cannot be disabled`);
  }
  res.json(updateBot(key, req.body));
});

botsRouter.post('/', (req, res) => {
  const bot = req.body ?? {};
  const missing = ['key', 'name', 'company', 'tier', 'robotsToken'].filter(f => !bot[f]);
  if (missing.length) throw badRequest('MISSING_FIELD', `missing: ${missing.join(', ')}`, { missing });
  if (!TIERS.has(bot.tier)) throw badRequest('INVALID_TIER', `tier must be one of ${[...TIERS].join(', ')}`);
  if (!bot.uaString && bot.probeMode !== 'robots-only') {
    throw badRequest('MISSING_FIELD', 'uaString is required unless probeMode is "robots-only"');
  }
  if (getBot(bot.key)) throw conflict('BOT_EXISTS', `bot "${bot.key}" already exists`);
  res.status(201).json(createBot(bot));
});

export default botsRouter;
