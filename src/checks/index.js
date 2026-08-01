import { accessChecks } from './access.js';
import { renderChecks } from './render.js';
import { contentChecks } from './content.js';
import { indexChecks } from './indexSignals.js';
import { parityChecks } from './parity.js';
import { structureChecks } from './structure.js';

/**
 * id → pure function `(facts, config) => { ratio, evidence, applicable? }`.
 * `applicable: false` means the input this check needs was never collected
 * (quick mode does not render), so it is excluded from the category total
 * rather than scored as a failure.
 */
export const CHECKS = Object.freeze({
  ...accessChecks,
  ...renderChecks,
  ...contentChecks,
  ...indexChecks,
  ...parityChecks,
  ...structureChecks,
});

export function getCheck(id) {
  return CHECKS[id] ?? null;
}

export function checkIds() {
  return Object.keys(CHECKS);
}
