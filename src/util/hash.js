import { createHash } from 'node:crypto';

/**
 * Body fingerprint for cloaking detection. Whitespace is normalised first so a
 * reformatted-but-identical response does not read as divergent.
 */
export function bodyHash(text) {
  const normalized = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export function sha256(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

/** Short, filesystem-safe key for artefact paths. */
export function shortHash(value, length = 16) {
  return sha256(value).slice(0, length);
}

/** Percentage difference in length between two bodies, relative to the baseline. */
export function lengthDeltaPct(candidateLength, baselineLength) {
  if (!baselineLength) return candidateLength ? 100 : 0;
  return Math.abs(candidateLength - baselineLength) / baselineLength * 100;
}
