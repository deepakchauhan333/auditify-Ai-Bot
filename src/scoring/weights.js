import { readFileSync, writeFileSync } from 'node:fs';
import { resolvePath } from '../config.js';
import { CHECKS } from '../checks/index.js';

const WEIGHTS_FILE = resolvePath('src/scoring/weights.json');
const TOTAL_WEIGHT = 100;

export class WeightsError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WeightsError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Validated on every load. A weights file whose categories do not sum to 100
 * silently rescales every score in the product, so this throws rather than
 * normalising.
 */
export function validateWeights(weights) {
  if (!weights || !Array.isArray(weights.categories) || !weights.categories.length) {
    throw new WeightsError('WEIGHTS_INVALID', 'weights.categories must be a non-empty array');
  }

  const total = weights.categories.reduce((sum, c) => sum + c.weight, 0);
  if (Math.abs(total - TOTAL_WEIGHT) > 1e-9) {
    throw new WeightsError('WEIGHTS_SUM', `category weights must sum to ${TOTAL_WEIGHT}, got ${total}`, { total });
  }

  for (const category of weights.categories) {
    if (!Array.isArray(category.checks) || !category.checks.length) {
      throw new WeightsError('WEIGHTS_INVALID', `category "${category.id}" has no checks`);
    }
    const checkTotal = category.checks.reduce((sum, c) => sum + c.points, 0);
    if (Math.abs(checkTotal - category.weight) > 1e-9) {
      throw new WeightsError(
        'WEIGHTS_CATEGORY_SUM',
        `category "${category.id}" checks sum to ${checkTotal}, expected ${category.weight}`,
        { category: category.id, checkTotal, weight: category.weight },
      );
    }
    for (const check of category.checks) {
      if (!CHECKS[check.id]) {
        throw new WeightsError('WEIGHTS_UNKNOWN_CHECK', `no implementation for check "${check.id}"`, { id: check.id });
      }
      if (!(check.points >= 0)) {
        throw new WeightsError('WEIGHTS_INVALID', `check "${check.id}" has invalid points`, { id: check.id });
      }
    }
  }
  return weights;
}

let cached = null;

export function loadWeights({ reload = false } = {}) {
  if (cached && !reload) return cached;
  const parsed = JSON.parse(readFileSync(WEIGHTS_FILE, 'utf8'));
  cached = Object.freeze(validateWeights(parsed));
  return cached;
}

export function getWeights() {
  return cached ?? loadWeights();
}

/** Only point values are editable — adding or removing a check id is rejected. */
export function saveWeights(next) {
  const current = getWeights();
  validateWeights(next);

  const idsOf = weights => weights.categories.flatMap(c => c.checks.map(check => check.id)).sort();
  const before = idsOf(current).join('|');
  const after = idsOf(next).join('|');
  if (before !== after) {
    throw new WeightsError('WEIGHTS_CHECKS_CHANGED', 'check ids cannot be added or removed, only re-weighted');
  }

  const version = String(Number(current.version) + 1);
  const payload = { ...next, version };
  writeFileSync(WEIGHTS_FILE, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  cached = Object.freeze(payload);
  return cached;
}

export function pointsFor(checkId, weights = getWeights()) {
  for (const category of weights.categories) {
    const found = category.checks.find(c => c.id === checkId);
    if (found) return found.points;
  }
  return 0;
}
