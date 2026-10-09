import { Router } from 'express';
import { listBots, getBot, updateBot, createBot } from '../../db/queries/bots.js';
import { CONTROL_BOT_KEY } from '../../bots/registry.js';
import { badRequest, conflict, notFoundError, asyncRoute } from '../middleware.js';

const TIERS = new Set(['search', 'ai', 'social', 'control']);
const IMMUTABLE = ['key', 'tier', 'company'];
const RENDER_ENGINES = new Set(['chromium', 'partial', 'none']);
const PROBE_MODES = new Set(['http', 'robots-only']);

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonEmptyText = value => typeof value === 'string' && value.trim() !== '';

/**
 * Type rules for bot fields. Without them `enabled: "nope"` was coerced to true
 * and a bad renderEngine reached SQLite's CHECK constraint as a 500.
 */
const FIELD_RULES = {
  enabled: [v => typeof v === 'boolean', 'true or false'],
  isCore: [v => typeof v === 'boolean', 'true or false'],
  mobile: [v => typeof v === 'boolean', 'true or false'],
  rendersJs: [v => v === null || typeof v === 'boolean', 'true, false or null'],
  uaString: [nonEmptyText, 'a non-empty user-agent string'],
  robotsToken: [nonEmptyText, 'a non-empty robots.txt token'],
  renderEngine: [v => RENDER_ENGINES.has(v), `one of ${[...RENDER_ENGINES].join(', ')}`],
  probeMode: [v => PROBE_MODES.has(v), `one of ${[...PROBE_MODES].join(', ')}`],
  sortOrder: [v => Number.isInteger(v) && v >= 0, 'a whole number of 0 or more'],
  notes: [v => v === null || typeof v === 'string', 'text or null'],
  robotsCompliance: [v => v === null || typeof v === 'string', 'text or null'],
  extraHeaders: [v => isPlainObject(v) && Object.values(v).every(h => typeof h === 'string'), 'an object of header strings'],
};

function validateBotFields(body) {
  if (!isPlainObject(body)) throw badRequest('INVALID_VALUE', 'body must be a JSON object');
  for (const [field, value] of Object.entries(body)) {
    const rule = FIELD_RULES[field];
    if (rule && value !== undefined && !rule[0](value)) {
      throw badRequest('INVALID_VALUE', `${field} must be ${rule[1]}`, { field, received: value });
    }
  }
}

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
  validateBotFields(req.body);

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
  validateBotFields(bot);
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
