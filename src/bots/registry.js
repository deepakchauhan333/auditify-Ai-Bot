import { readFileSync } from 'node:fs';
import { getConfig, resolvePath } from '../config.js';

const TIERS = new Set(['search', 'ai', 'social', 'control']);
const ENGINES = new Set(['chromium', 'partial', 'none']);
const PROBE_MODES = new Set(['http', 'robots-only']);
const COMPLIANCE = new Set(['documented', 'variable', 'none']);

/** sortOrder bands per BOTS.md §6.2 — keeps tier grouping stable in every list. */
const SORT_BANDS = {
  search: [10, 199],
  ai: [200, 399],
  social: [400, 499],
  control: [900, 999],
};

export const CONTROL_BOT_KEY = 'chrome-baseline';
const PROFILES_FILE = resolvePath('src/bots/profiles.json');

export class RegistryError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'RegistryError';
    this.code = 'REGISTRY_INVALID';
    this.details = details;
  }
}

function fail(key, message) {
  throw new RegistryError(`bot profile "${key}": ${message}`, { key });
}

/**
 * A malformed registry must fail loudly at startup. Silently skipping a bot
 * would produce a scan that quietly under-reports coverage.
 */
export function validateProfile(profile, seenKeys) {
  const key = profile?.key;
  if (!key || typeof key !== 'string') throw new RegistryError('bot profile is missing a key');
  if (seenKeys.has(key)) fail(key, 'duplicate key');
  seenKeys.add(key);

  if (!profile.name) fail(key, 'name is required');
  if (!profile.company) fail(key, 'company is required');
  if (!TIERS.has(profile.tier)) fail(key, `tier must be one of ${[...TIERS].join(', ')}`);
  if (!profile.robotsToken) fail(key, 'robotsToken must be non-empty');
  if (!ENGINES.has(profile.renderEngine)) fail(key, `renderEngine must be one of ${[...ENGINES].join(', ')}`);
  if (!PROBE_MODES.has(profile.probeMode)) fail(key, `probeMode must be one of ${[...PROBE_MODES].join(', ')}`);
  if (!COMPLIANCE.has(profile.robotsCompliance)) fail(key, 'robotsCompliance must be documented, variable or none');
  if (profile.probeMode === 'http' && !profile.uaString) fail(key, 'uaString is required unless probeMode is robots-only');
  if (profile.probeMode === 'robots-only' && profile.uaString) fail(key, 'robots-only profiles must not carry a uaString');
  if (!Array.isArray(profile.fallbackTokens)) fail(key, 'fallbackTokens must be an array');

  const [min, max] = SORT_BANDS[profile.tier];
  if (!Number.isInteger(profile.sortOrder) || profile.sortOrder < min || profile.sortOrder > max) {
    fail(key, `sortOrder must be an integer in the ${profile.tier} band ${min}–${max}`);
  }
  return profile;
}

/**
 * Google and Microsoft document their Chrome version as a rolling wildcard, so
 * profiles.json stores the literal {CHROME} token and it is substituted here.
 */
function applyUaTokens(uaString, config) {
  if (!uaString) return null;
  let ua = uaString.replaceAll('{CHROME}', config.bots.chromeVersion);
  const suffixes = [];
  if (config.safety.transparentUa) suffixes.push(config.safety.transparentUaSuffix);
  if (config.safety.customUaSuffix) suffixes.push(config.safety.customUaSuffix);
  return suffixes.length ? `${ua} ${suffixes.filter(Boolean).join(' ')}` : ua;
}

let cached = null;

export function loadRegistry({ reload = false, config = getConfig() } = {}) {
  if (cached && !reload) return cached;
  let raw;
  try {
    raw = JSON.parse(readFileSync(PROFILES_FILE, 'utf8'));
  } catch (err) {
    throw new RegistryError(`could not read profiles.json: ${err.message}`);
  }
  if (!Array.isArray(raw) || raw.length === 0) throw new RegistryError('profiles.json must be a non-empty array');

  const seen = new Set();
  const profiles = raw.map(profile => {
    validateProfile(profile, seen);
    return Object.freeze({ ...profile, uaString: applyUaTokens(profile.uaString, config) });
  });

  const control = profiles.find(p => p.key === CONTROL_BOT_KEY);
  if (!control) throw new RegistryError(`${CONTROL_BOT_KEY} is missing — cloaking detection depends on it`);
  if (!control.enabled) throw new RegistryError(`${CONTROL_BOT_KEY} cannot be disabled`);

  profiles.sort((a, b) => a.sortOrder - b.sortOrder);
  cached = Object.freeze(profiles);
  return cached;
}

export function getProfile(key) {
  return loadRegistry().find(p => p.key === key) ?? null;
}

export function coreBotKeys() {
  return loadRegistry().filter(p => p.core && p.enabled).map(p => p.key);
}

export function tierCounts() {
  const counts = { search: 0, ai: 0, social: 0, control: 0 };
  for (const p of loadRegistry()) counts[p.tier]++;
  return counts;
}
