/**
 * Near-duplicate detection by MinHash sketch and estimated Jaccard similarity.
 *
 * This replaced a 64-bit SimHash, which was measurably wrong at this scale. Two
 * fixture pages of 290 words differing by two words came out 13 bits apart — a
 * near-identical pair reported as unrelated. The cause is structural rather than
 * a coding slip: SimHash sums ±1 per feature, so on a short document the sums
 * sit near zero and a handful of changed shingles flips a dozen bits. It is
 * built for documents an order of magnitude longer than a web page.
 *
 * MinHash estimates Jaccard similarity of the shingle sets directly, which is
 * stable on short text and reports a number a person can act on — "96% of the
 * wording is shared" rather than "13 bits apart".
 */

const SKETCH_SIZE = 64;
const SHINGLE_SIZE = 3;

/** 16 bands of 4 — see `candidatePairs`. */
const BAND_COUNT = 16;
const BAND_SIZE = SKETCH_SIZE / BAND_COUNT;

function words(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/** FNV-1a, then mixed per sketch slot with a distinct odd multiplier. */
function hashShingle(shingle) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < shingle.length; index++) {
    hash = Math.imul(hash ^ shingle.charCodeAt(index), 0x01000193);
  }
  return hash >>> 0;
}

function mix(hash, slot) {
  let value = Math.imul(hash ^ (slot * 0x9e3779b1), 0x85ebca6b);
  value ^= value >>> 13;
  return Math.imul(value, 0xc2b2ae35) >>> 0;
}

/**
 * A 64-slot MinHash sketch as hex, or null when the text is too short for the
 * estimate to mean anything. Short pages produce unstable sketches, and a wrong
 * "these pages are duplicates" is worse than saying nothing.
 */
export function sketch(text, { minWords = 100 } = {}) {
  const tokens = words(text);
  if (tokens.length < Math.max(minWords, SHINGLE_SIZE)) return null;

  const mins = new Array(SKETCH_SIZE).fill(0xffffffff);
  for (let index = 0; index <= tokens.length - SHINGLE_SIZE; index++) {
    const hash = hashShingle(tokens.slice(index, index + SHINGLE_SIZE).join(' '));
    for (let slot = 0; slot < SKETCH_SIZE; slot++) {
      const value = mix(hash, slot);
      if (value < mins[slot]) mins[slot] = value;
    }
  }
  return mins.map(value => value.toString(16).padStart(8, '0')).join('');
}

/** Fraction of sketch slots that agree — an unbiased estimate of Jaccard similarity. */
export function similarity(a, b) {
  if (!a || !b || a.length !== b.length || a.length !== SKETCH_SIZE * 8) return null;
  let matches = 0;
  for (let slot = 0; slot < SKETCH_SIZE; slot++) {
    const offset = slot * 8;
    if (a.slice(offset, offset + 8) === b.slice(offset, offset + 8)) matches++;
  }
  return matches / SKETCH_SIZE;
}

/**
 * Locality-sensitive banding. Comparing every pair is quadratic and a scan can
 * hold 100,000 URLs, so instead each sketch is split into 16 bands of 4 slots
 * and only documents sharing a whole band are compared.
 *
 * Two documents at 90% similarity agree on a given band with probability
 * 0.9^4 ≈ 0.66, so the chance of sharing none of 16 bands is under one in
 * ten thousand — the shortcut costs almost nothing in recall.
 */
export function candidatePairs(items) {
  const bands = new Map();
  for (const item of items) {
    if (!item.sketch) continue;
    for (let band = 0; band < BAND_COUNT; band++) {
      const key = `${band}:${item.sketch.slice(band * BAND_SIZE * 8, (band + 1) * BAND_SIZE * 8)}`;
      if (!bands.has(key)) bands.set(key, []);
      bands.get(key).push(item);
    }
  }

  const pairs = new Set();
  for (const bucket of bands.values()) {
    if (bucket.length < 2 || bucket.length > 200) continue;
    for (let i = 0; i < bucket.length; i++) {
      for (let j = i + 1; j < bucket.length; j++) {
        const [low, high] = bucket[i].id < bucket[j].id ? [bucket[i], bucket[j]] : [bucket[j], bucket[i]];
        pairs.add(`${low.id}:${high.id}`);
      }
    }
  }
  return [...pairs].map(key => key.split(':').map(Number));
}

/**
 * Clusters near-identical documents. Each returned entry maps a document to the
 * lowest-id document it is near-identical to, so a cluster has one stable
 * representative rather than a chain.
 */
export function clusterNearDuplicates(items, { threshold = 0.9, skip = new Set() } = {}) {
  const byId = new Map(items.map(item => [item.id, item]));
  const clusters = new Map();

  for (const [a, b] of candidatePairs(items)) {
    if (skip.has(b)) continue;
    if (clusters.has(b)) continue;
    const score = similarity(byId.get(a)?.sketch, byId.get(b)?.sketch);
    if (score === null || score < threshold) continue;
    // Point at the cluster's existing representative, not at a member of it, so
    // the result is one flat group rather than a chain of pairs.
    clusters.set(b, clusters.get(a) ?? a);
  }
  return clusters;
}

export { SKETCH_SIZE, SHINGLE_SIZE };
