import { Router } from 'express';
import {
  getConfig, getDefaults, getFileConfig, saveOverrides, mergeConfig, validateSettings, validatePatch, ConfigError,
} from '../../config.js';
import { getWeights, saveWeights, WeightsError } from '../../scoring/weights.js';
import { activeScanIds } from '../../engine/runner.js';
import { ApiError, conflict } from '../middleware.js';

export const settingsRouter = Router();

/** Engine changes mid-scan would give one scan two different behaviours. */
function guardRunningScans(patch) {
  if (!patch?.engine) return;
  if (activeScanIds().length) throw conflict('SCAN_RUNNING', 'engine settings cannot change while a scan is running');
}

/**
 * The bot token is a bearer credential — anyone holding it can post as the bot
 * and read everything sent to it. It never leaves the machine through this
 * endpoint, and it must not end up in a screenshot of the Settings screen.
 * `/api/integrations/telegram` reports whether one is set.
 */
function withoutSecrets(config) {
  if (!config.telegram?.botToken) return config;
  return { ...config, telegram: { ...config.telegram, botToken: '<set>' } };
}

settingsRouter.get('/', (req, res) => {
  res.json({ config: withoutSecrets(getConfig()), defaults: getDefaults() });
});

settingsRouter.put('/', (req, res) => {
  const patch = req.body ?? {};
  try {
    // Telegram is a locked section here: a client that read '<set>' back must
    // not be able to write it in as the real token.
    validatePatch(patch);
    guardRunningScans(patch);
    const candidate = mergeConfig(getFileConfig(), patch);
    validateSettings(candidate);
    res.json({ config: withoutSecrets(saveOverrides(candidate)) });
  } catch (err) {
    if (err instanceof ConfigError) throw new ApiError(400, err.code, err.message, err.details);
    throw err;
  }
});

settingsRouter.get('/weights', (req, res) => {
  res.json(getWeights());
});

settingsRouter.put('/weights', (req, res) => {
  try {
    // Existing scans keep their stored weights_version and are not rescored;
    // POST /api/scans/:id/rescore applies new weights to a specific scan.
    res.json(saveWeights(req.body ?? {}));
  } catch (err) {
    if (err instanceof WeightsError) throw new ApiError(400, err.code, err.message, err.details);
    throw err;
  }
});

export default settingsRouter;
