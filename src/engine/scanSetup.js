import { parseUrlList, validateUrlList, registrableDomain } from '../util/url.js';
import { listBots } from '../db/queries/bots.js';
import { createScan, setUrlTotal, getScan } from '../db/queries/scans.js';
import { insertUrls, countUrls, primaryDomain } from '../db/queries/urls.js';
import { CONTROL_BOT_KEY } from '../bots/registry.js';
import { getWeights } from '../scoring/weights.js';
import {
  getConfig, mergeConfig, clampConfig, validatePatch, validateSettings, ConfigError, SCAN_OVERRIDE_SECTIONS,
} from '../config.js';
import { logger } from '../util/logger.js';

export const MODES = new Set(['quick', 'standard', 'deep']);

export class ScanSetupError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ScanSetupError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Resolves the bot set for a scan. `chrome-baseline` is force-added and cannot
 * be removed — without a real-browser control there is no cloaking detection and
 * no divergence analysis.
 */
export function resolveBotKeys({ mode, botKeys }) {
  const enabled = listBots({ enabled: true });
  const byKey = new Map(enabled.map(bot => [bot.key, bot]));

  /**
   * An explicit selection wins in every mode.
   *
   * Deep mode used to overrule it and probe all 38, and quick mode used to
   * overrule it and probe only the core six — so the bot picker silently did
   * nothing in two of the three modes. Selecting fifteen search bots and then
   * getting a report full of GPTBot and ClaudeBot findings is the tool ignoring
   * an instruction, not a nuance worth defending.
   *
   * Mode still decides the default when nothing was chosen.
   */
  let selected;
  if (botKeys?.length) {
    selected = botKeys.filter(key => byKey.has(key));
  } else if (mode === 'quick') {
    selected = enabled.filter(bot => bot.isCore).map(bot => bot.key);
  } else {
    selected = enabled.map(bot => bot.key);
  }

  const set = new Set(selected);
  set.add(CONTROL_BOT_KEY);
  return enabled.filter(bot => set.has(bot.key)).map(bot => bot.key);
}

export function defaultScanName(entries) {
  const domain = primaryDomain(entries) ?? 'scan';
  return `${domain} ${new Date().toISOString().slice(0, 10)}`;
}

/**
 * Creates a scan in `created` state. Does not start it — that is a separate,
 * explicit action so a mis-pasted URL list never fires 38,000 requests.
 */
export function prepareScan({
  name = null,
  urls = [],
  mode = 'standard',
  botKeys = null,
  config: overrides = {},
  ownershipAck = false,
  source = 'manual',
} = {}) {
  if (!MODES.has(mode)) throw new ScanSetupError('INVALID_MODE', `mode must be one of ${[...MODES].join(', ')}`);

  try {
    validatePatch(overrides ?? {}, { allowedSections: SCAN_OVERRIDE_SECTIONS });
    validateSettings(overrides ?? {});
  } catch (err) {
    if (err instanceof ConfigError) throw new ScanSetupError(err.code, err.message, err.details);
    throw err;
  }
  // Clamped as well as validated: the guardrails apply to what the scan
  // actually runs with, not just to what a well-behaved client sends.
  const { config: merged } = clampConfig(mergeConfig(getConfig(), overrides ?? {}));

  // The ownership acknowledgement is a server-side check, not just a UI checkbox.
  if (merged.safety.requireOwnershipAck && ownershipAck !== true) {
    throw new ScanSetupError('OWNERSHIP_ACK_REQUIRED', 'you must confirm you own this site or have permission to crawl it');
  }

  // Accepts the pasted text as well as an array, so the browser can hand over
  // what the user typed instead of a 10,000-entry list it round-tripped first.
  if (typeof urls !== 'string' && !(Array.isArray(urls) && urls.every(entry => typeof entry === 'string'))) {
    throw new ScanSetupError('INVALID_VALUE', 'urls must be text or a list of URL strings');
  }
  if (name !== null && typeof name !== 'string') throw new ScanSetupError('INVALID_VALUE', 'name must be text');
  const validation = validateUrlList(typeof urls === 'string' ? parseUrlList(urls) : urls);
  if (!validation.valid.length) {
    throw new ScanSetupError('NO_VALID_URLS', 'no valid URLs were supplied', { invalid: validation.invalid.slice(0, 20) });
  }
  const limit = merged.engine.maxUrlsPerScan;
  if (validation.valid.length > limit) {
    throw new ScanSetupError('URL_LIMIT', `at most ${limit} URLs per scan`, { received: validation.valid.length, limit });
  }

  const resolvedBots = resolveBotKeys({ mode, botKeys });
  const scanId = createScan({
    name: name || defaultScanName(validation.valid),
    targetDomain: primaryDomain(validation.valid),
    mode,
    botKeys: resolvedBots,
    // Frozen at creation so a mid-scan settings change cannot alter a running scan.
    config: merged,
    weightsVersion: getWeights().version,
  });

  insertUrls(scanId, validation.valid, source);
  const total = countUrls(scanId);
  setUrlTotal(scanId, total);

  logger.info(
    { scanId, urls: total, duplicates: validation.duplicates, invalid: validation.invalid.length, bots: resolvedBots.length, mode },
    'scan created',
  );

  return {
    scan: getScan(scanId),
    urlTotal: total,
    duplicates: validation.duplicates,
    invalid: validation.invalid,
    domains: [...new Set(validation.valid.map(entry => registrableDomain(entry.normalized)))],
  };
}

/** Rough duration estimate for the New Scan mode cards, from the documented rates. */
export function estimateDurationMs(mode, urlCount) {
  const perUrlMs = { quick: 240, standard: 1200, deep: 2820 };
  return Math.round(urlCount * (perUrlMs[mode] ?? perUrlMs.standard));
}
