import { pathToFileURL } from 'node:url';
import { getDb } from './index.js';
import { STATEMENTS, ADDED_COLUMNS, SCHEMA_VERSION } from './schema.js';
import { loadRegistry } from '../bots/registry.js';
import { APP_VERSION } from '../version.js';
import { logger } from '../util/logger.js';

function columnExists(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column);
}

function tableExists(db, table) {
  return !!db.prepare('SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?').get('table', table);
}

function setMeta(db, key, value) {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

function setMetaIfAbsent(db, key, value) {
  db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run(key, String(value));
}

const BOT_COLUMNS = [
  'key', 'name', 'company', 'tier', 'ua_string', 'robots_token', 'fallback_tokens', 'renders_js',
  'render_engine', 'mobile', 'probe_mode', 'extra_headers', 'robots_compliance', 'verify_method',
  'verify_pattern', 'ip_range_url', 'is_core', 'enabled', 'sort_order', 'notes',
];

function profileToRow(profile) {
  return {
    key: profile.key,
    name: profile.name,
    company: profile.company,
    tier: profile.tier,
    ua_string: profile.uaString,
    robots_token: profile.robotsToken,
    fallback_tokens: JSON.stringify(profile.fallbackTokens ?? []),
    renders_js: profile.rendersJS === null || profile.rendersJS === undefined ? null : Number(profile.rendersJS),
    render_engine: profile.renderEngine,
    mobile: Number(!!profile.mobile),
    probe_mode: profile.probeMode,
    extra_headers: JSON.stringify(profile.extraHeaders ?? {}),
    robots_compliance: profile.robotsCompliance,
    verify_method: profile.verifyMethod ?? null,
    verify_pattern: profile.verifyPattern ?? null,
    ip_range_url: profile.ipRangeUrl ?? null,
    is_core: Number(!!profile.core),
    enabled: Number(profile.enabled !== false),
    sort_order: profile.sortOrder,
    notes: profile.notes ?? null,
  };
}

/**
 * profiles.json is the seed, not the runtime source — Settings edits the table.
 * INSERT OR IGNORE therefore preserves user edits while still seeding bots added
 * in a later release. The UA string is refreshed separately because it carries
 * the substituted {CHROME} version, which changes with config.
 */
export function seedBots(db = getDb()) {
  const profiles = loadRegistry();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO bots (${BOT_COLUMNS.join(', ')})
     VALUES (${BOT_COLUMNS.map(c => '@' + c).join(', ')})`,
  );
  const refreshUa = db.prepare('UPDATE bots SET ua_string = @ua_string WHERE key = @key AND ua_string IS NOT @ua_string');
  const seedAll = db.transaction(rows => {
    let inserted = 0;
    for (const row of rows) {
      inserted += insert.run(row).changes;
      refreshUa.run({ key: row.key, ua_string: row.ua_string });
    }
    return inserted;
  });
  const inserted = seedAll(profiles.map(profileToRow));
  if (inserted) logger.info({ inserted, total: profiles.length }, 'seeded bot registry');
  return inserted;
}

export function migrate(db = getDb()) {
  const apply = db.transaction(() => {
    for (const statement of STATEMENTS) db.exec(statement);
    for (const { table, column, definition } of ADDED_COLUMNS) {
      if (tableExists(db, table) && !columnExists(db, table, column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        logger.info({ table, column }, 'added column');
      }
    }
    setMetaIfAbsent(db, 'created_at', new Date().toISOString());
    setMeta(db, 'schema_version', SCHEMA_VERSION);
    setMeta(db, 'app_version', APP_VERSION);
  });
  apply();
  seedBots(db);
  return db;
}

export function schemaVersion(db = getDb()) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('schema_version');
  return row?.value ?? null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  migrate();
  logger.info({ schemaVersion: SCHEMA_VERSION }, 'migration complete');
}
