import { getDb } from '../index.js';

/** DB row → API shape. The bots table is the runtime source of truth, not profiles.json. */
export function toApiBot(row) {
  return {
    key: row.key,
    name: row.name,
    company: row.company,
    tier: row.tier,
    uaString: row.ua_string,
    robotsToken: row.robots_token,
    fallbackTokens: JSON.parse(row.fallback_tokens),
    rendersJs: row.renders_js === null ? null : !!row.renders_js,
    renderEngine: row.render_engine,
    mobile: !!row.mobile,
    probeMode: row.probe_mode,
    extraHeaders: JSON.parse(row.extra_headers),
    robotsCompliance: row.robots_compliance,
    verifyMethod: row.verify_method,
    verifyPattern: row.verify_pattern,
    ipRangeUrl: row.ip_range_url,
    isCore: !!row.is_core,
    enabled: !!row.enabled,
    sortOrder: row.sort_order,
    notes: row.notes,
  };
}

export function listBotRows({ tier = null, enabled = null } = {}) {
  return getDb()
    .prepare(
      `SELECT * FROM bots
       WHERE (@tier IS NULL OR tier = @tier)
         AND (@enabled IS NULL OR enabled = @enabled)
       ORDER BY sort_order, key`,
    )
    .all({ tier, enabled: enabled === null ? null : Number(enabled) });
}

export function listBots(filter) {
  return listBotRows(filter).map(toApiBot);
}

export function getBotRow(key) {
  return getDb().prepare('SELECT * FROM bots WHERE key = ?').get(key) ?? null;
}

export function getBot(key) {
  const row = getBotRow(key);
  return row ? toApiBot(row) : null;
}

export function botsByKeys(keys) {
  if (!keys.length) return [];
  const placeholders = keys.map(() => '?').join(',');
  return getDb()
    .prepare(`SELECT * FROM bots WHERE key IN (${placeholders}) ORDER BY sort_order, key`)
    .all(...keys)
    .map(toApiBot);
}

const PATCHABLE = {
  enabled: v => Number(!!v),
  uaString: v => v,
  robotsToken: v => v,
  rendersJs: v => (v === null ? null : Number(!!v)),
  renderEngine: v => v,
  isCore: v => Number(!!v),
  sortOrder: v => Number(v),
  notes: v => v,
  robotsCompliance: v => v,
  mobile: v => Number(!!v),
  extraHeaders: v => JSON.stringify(v ?? {}),
};

const COLUMN_OF = {
  enabled: 'enabled',
  uaString: 'ua_string',
  robotsToken: 'robots_token',
  rendersJs: 'renders_js',
  renderEngine: 'render_engine',
  isCore: 'is_core',
  sortOrder: 'sort_order',
  notes: 'notes',
  robotsCompliance: 'robots_compliance',
  mobile: 'mobile',
  extraHeaders: 'extra_headers',
};

export function updateBot(key, patch) {
  const fields = Object.keys(patch).filter(k => k in PATCHABLE);
  if (!fields.length) return getBot(key);
  const assignments = fields.map(f => `${COLUMN_OF[f]} = @${f}`).join(', ');
  const params = Object.fromEntries(fields.map(f => [f, PATCHABLE[f](patch[f])]));
  getDb().prepare(`UPDATE bots SET ${assignments} WHERE key = @key`).run({ ...params, key });
  return getBot(key);
}

export function createBot(bot) {
  getDb()
    .prepare(
      `INSERT INTO bots (key, name, company, tier, ua_string, robots_token, fallback_tokens, renders_js,
                         render_engine, mobile, probe_mode, extra_headers, robots_compliance,
                         verify_method, verify_pattern, ip_range_url, is_core, enabled, sort_order, notes)
       VALUES (@key, @name, @company, @tier, @uaString, @robotsToken, @fallbackTokens, @rendersJs,
               @renderEngine, @mobile, @probeMode, @extraHeaders, @robotsCompliance,
               @verifyMethod, @verifyPattern, @ipRangeUrl, @isCore, @enabled, @sortOrder, @notes)`,
    )
    .run({
      key: bot.key,
      name: bot.name,
      company: bot.company,
      tier: bot.tier,
      uaString: bot.uaString ?? null,
      robotsToken: bot.robotsToken,
      fallbackTokens: JSON.stringify(bot.fallbackTokens ?? []),
      rendersJs: bot.rendersJs === null || bot.rendersJs === undefined ? null : Number(!!bot.rendersJs),
      renderEngine: bot.renderEngine ?? 'none',
      mobile: Number(!!bot.mobile),
      probeMode: bot.probeMode ?? 'http',
      extraHeaders: JSON.stringify(bot.extraHeaders ?? {}),
      robotsCompliance: bot.robotsCompliance ?? 'none',
      verifyMethod: bot.verifyMethod ?? null,
      verifyPattern: bot.verifyPattern ?? null,
      ipRangeUrl: bot.ipRangeUrl ?? null,
      isCore: Number(!!bot.isCore),
      enabled: Number(bot.enabled !== false),
      sortOrder: Number(bot.sortOrder ?? 500),
      notes: bot.notes ?? null,
    });
  return getBot(bot.key);
}
