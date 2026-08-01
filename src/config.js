import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { logger } from './util/logger.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const DEFAULTS_FILE = path.join(ROOT, 'config.default.json');

/**
 * Redirectable so a test can never write to the developer's real config.json.
 * It happened: an API test that saved settings persisted its temp database path
 * and a fake bot token into the working copy, and the app then pointed at a
 * database that had already been deleted.
 */
const OVERRIDES_FILE = process.env.RILLEX_CONFIG_FILE
  ? path.resolve(process.env.RILLEX_CONFIG_FILE)
  : path.join(ROOT, 'config.json');

const CHROME_VERSION_RE = /^\d+\.\d+\.\d+\.\d+$/;

/** Numeric guardrails enforced at the config layer, per CLAUDE.md crawling ethics. */
export const LIMITS = {
  'engine.perDomainRps': { min: 1, max: 50, code: 'UNSAFE_RATE' },
  'engine.renderConcurrency': { min: 1, max: 16, code: 'UNSAFE_CONCURRENCY' },
  'engine.fetchConcurrency': { min: 1, max: 64, code: 'UNSAFE_CONCURRENCY' },
  'engine.botProbeConcurrency': { min: 1, max: 16, code: 'UNSAFE_CONCURRENCY' },
  'engine.retries': { min: 0, max: 5, code: 'INVALID_VALUE' },
  'engine.maxRedirects': { min: 0, max: 20, code: 'INVALID_VALUE' },
  'server.port': { min: 1, max: 65535, code: 'INVALID_VALUE' },
};

export class ConfigError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ConfigError';
    this.code = code;
    this.details = details;
  }
}

const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Deep-merge `override` onto `base`. Arrays and scalars replace wholesale. */
export function mergeConfig(base, override) {
  if (!isPlainObject(override)) return structuredClone(base);
  const out = structuredClone(base);
  for (const [key, value] of Object.entries(override)) {
    out[key] = isPlainObject(value) && isPlainObject(out[key]) ? mergeConfig(out[key], value) : structuredClone(value);
  }
  return out;
}

function getPath(obj, dotted) {
  return dotted.split('.').reduce((acc, k) => (acc == null ? acc : acc[k]), obj);
}

function setPath(obj, dotted, value) {
  const keys = dotted.split('.');
  const last = keys.pop();
  const target = keys.reduce((acc, k) => (acc[k] ??= {}), obj);
  target[last] = value;
}

/**
 * Clamp out-of-range values rather than throwing: a hand-edited config.json with
 * `perDomainRps: 500` must still boot, but it must never actually crawl at 500.
 * The API layer rejects the same values outright — see validateSettings().
 */
export function clampConfig(config) {
  const warnings = [];
  for (const [dotted, rule] of Object.entries(LIMITS)) {
    const value = getPath(config, dotted);
    if (typeof value !== 'number' || Number.isNaN(value)) continue;
    const clamped = Math.min(rule.max, Math.max(rule.min, Math.round(value)));
    if (clamped !== value) {
      warnings.push({ key: dotted, from: value, to: clamped });
      setPath(config, dotted, clamped);
    }
  }
  if (!CHROME_VERSION_RE.test(config.bots?.chromeVersion ?? '')) {
    warnings.push({ key: 'bots.chromeVersion', from: config.bots?.chromeVersion, to: '140.0.0.0' });
    setPath(config, 'bots.chromeVersion', '140.0.0.0');
  }
  return { config, warnings };
}

/** Throws ConfigError on any value the API must refuse to persist. */
export function validateSettings(candidate) {
  for (const [dotted, rule] of Object.entries(LIMITS)) {
    const value = getPath(candidate, dotted);
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new ConfigError('INVALID_VALUE', `${dotted} must be a number`, { key: dotted });
    }
    if (value < rule.min || value > rule.max) {
      throw new ConfigError(rule.code, `${dotted} must be between ${rule.min} and ${rule.max}`, {
        key: dotted, min: rule.min, max: rule.max, received: value,
      });
    }
  }
  const chrome = getPath(candidate, 'bots.chromeVersion');
  if (chrome !== undefined && !CHROME_VERSION_RE.test(chrome)) {
    throw new ConfigError('INVALID_VALUE', 'bots.chromeVersion must match \\d+.\\d+.\\d+.\\d+', {
      key: 'bots.chromeVersion', received: chrome,
    });
  }
  return true;
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new ConfigError('CONFIG_PARSE_FAILED', `${path.basename(file)} is not valid JSON: ${err.message}`);
  }
}

let cached = null;

export function loadConfig({ reload = false } = {}) {
  if (cached && !reload) return cached;
  const defaults = readJson(DEFAULTS_FILE);
  if (!defaults) throw new ConfigError('CONFIG_MISSING', 'config.default.json not found');
  const overrides = readJson(OVERRIDES_FILE) ?? {};
  const { config, warnings } = clampConfig(mergeConfig(defaults, overrides));
  // Lets the test suite and one-off runs point at a throwaway database without
  // touching the user's config.json.
  if (process.env.RILLEX_DB_FILE) config.paths.dbFile = process.env.RILLEX_DB_FILE;

  /**
   * Container platforms configure through the environment, not through a file
   * baked into the image. These are the settings a deployment has to change.
   *
   * `RILLEX_AUTH` cannot weaken anything on its own: a non-loopback host with
   * auth off still refuses to start — see `startServer`.
   */
  if (process.env.RILLEX_HOST) config.server.host = process.env.RILLEX_HOST;
  // `PORT` is the convention every container host uses — Railway, Render, Fly
  // and Heroku all assign one and route to it. Without this the app listens on
  // 7788, the platform health-checks a different port, and the deploy fails with
  // nothing in the logs to explain why.
  const port = process.env.RILLEX_PORT ?? process.env.PORT;
  if (port) config.server.port = Number(port);
  if (process.env.RILLEX_AUTH) config.auth.enabled = process.env.RILLEX_AUTH !== 'false';
  if (process.env.RILLEX_TRUST_PROXY) config.auth.trustProxy = process.env.RILLEX_TRUST_PROXY !== 'false';
  if (process.env.RILLEX_TELEGRAM_TOKEN) config.telegram.botToken = process.env.RILLEX_TELEGRAM_TOKEN;
  if (process.env.RILLEX_TELEGRAM_CHAT) config.telegram.chatId = process.env.RILLEX_TELEGRAM_CHAT;
  for (const w of warnings) {
    logger.warn(w, 'config value out of range, clamped');
  }
  if (config.logging?.level && !process.env.RILLEX_LOG_LEVEL) logger.setLevel(config.logging.level);
  cached = Object.freeze(config);
  return cached;
}

export function getConfig() {
  return cached ?? loadConfig();
}

export function getDefaults() {
  return readJson(DEFAULTS_FILE);
}

/** Persist only the difference from the shipped defaults, so upgrades keep working. */
export function saveOverrides(nextConfig) {
  validateSettings(nextConfig);
  const diff = diffConfig(getDefaults(), nextConfig);
  writeFileSync(OVERRIDES_FILE, JSON.stringify(diff, null, 2) + '\n', 'utf8');
  return loadConfig({ reload: true });
}

export function diffConfig(base, next) {
  const out = {};
  for (const [key, value] of Object.entries(next ?? {})) {
    const baseValue = base?.[key];
    if (isPlainObject(value) && isPlainObject(baseValue)) {
      const nested = diffConfig(baseValue, value);
      if (Object.keys(nested).length) out[key] = nested;
    } else if (JSON.stringify(value) !== JSON.stringify(baseValue)) {
      out[key] = value;
    }
  }
  return out;
}

export function hasOverrides() {
  return existsSync(OVERRIDES_FILE);
}

/** Resolve a config-relative path (`data/rillex.db`) against the project root. */
export function resolvePath(...segments) {
  return path.resolve(ROOT, ...segments);
}

export default getConfig;
