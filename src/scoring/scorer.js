import { CHECKS } from '../checks/index.js';
import { getWeights } from './weights.js';
import { detectAll, PROBLEM_DEFS } from './problemDetector.js';
import { getConfig } from '../config.js';
import { isHtmlDocument, DOCUMENT_CHECKS } from './documentType.js';

export const GRADE_BANDS = Object.freeze([
  { min: 90, grade: 'excellent' },
  { min: 75, grade: 'good' },
  { min: 50, grade: 'needs-work' },
  { min: 25, grade: 'poor' },
  { min: 0, grade: 'critical' },
]);

export const HARD_FAIL_CAP = 20;

const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3 };

const clamp01 = value => Math.min(1, Math.max(0, value));
const round2 = value => Math.round(value * 100) / 100;
const round4 = value => Math.round(value * 10000) / 10000;

export function gradeFor(score) {
  return GRADE_BANDS.find(band => score >= band.min).grade;
}

function runCategory(category, facts, config, checkResults) {
  const checks = [];
  let earned = 0;
  let max = 0;
  const htmlDocument = isHtmlDocument(facts);

  for (const { id, points } of category.checks) {
    const fn = CHECKS[id];
    if (!fn) throw new Error(`weights.json references unknown check "${id}"`);

    const result = htmlDocument || DOCUMENT_CHECKS.has(id) ? fn(facts, config) ?? {} : { applicable: false };
    // A check whose input was never collected (quick mode does not render) is
    // excluded from the denominator rather than scored as a failure — otherwise
    // a quick scan would report every page as broken.
    const applicable = result.applicable !== false;
    const ratio = applicable ? clamp01(result.ratio ?? 0) : 0;
    const gained = applicable ? round2(ratio * points) : 0;

    const entry = {
      id,
      points,
      earned: gained,
      ratio: applicable ? round4(ratio) : null,
      applicable,
      pass: applicable ? ratio >= 1 : null,
      evidence: result.evidence ?? null,
    };
    checks.push(entry);
    checkResults.set(id, entry);

    if (applicable) {
      earned += gained;
      max += points;
    }
  }

  return { id: category.id, label: category.label, weight: category.weight, earned: round2(earned), max, checks };
}

/**
 * Pure. `score(facts)` must return byte-identical output for identical input —
 * no Date.now(), no Math.random(), no environment reads — because that is what
 * makes a score change mean the *site* changed, and what lets rescore work
 * without re-crawling.
 */
export function score(facts, {
  weights = getWeights(), config = getConfig(), definitions = PROBLEM_DEFS, advisories = true,
} = {}) {
  const checkResults = new Map();
  const categories = weights.categories.map(category => runCategory(category, facts, config, checkResults));

  const earned = round2(categories.reduce((sum, c) => sum + c.earned, 0));
  const max = categories.reduce((sum, c) => sum + c.max, 0);
  const rawScore = max > 0 ? Math.round((earned / max) * 100) : 0;

  const { blocked, blockReason } = hardFail(facts, checkResults);
  const finalScore = blocked ? Math.min(rawScore, HARD_FAIL_CAP) : rawScore;

  // Scored problems first, then advisories — within each, worst first. Advisories
  // carry 0 points by definition, so sorting on points alone would scatter them.
  const problems = detectAll(facts, { checkResults, config, definitions, advisories }).sort(
    (a, b) => Number(a.advisory) - Number(b.advisory)
      || SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]
      || b.pointsLost - a.pointsLost
      || a.code.localeCompare(b.code),
  );

  return {
    score: finalScore,
    rawScore,
    grade: blocked ? 'critical' : gradeFor(finalScore),
    blocked,
    blockReason,
    earned,
    max,
    weightsVersion: weights.version,
    categories,
    problems,
  };
}

/**
 * Some failures make every other point meaningless. A page with a perfect 95 on
 * everything else but a noindex tag will never be indexed, and reporting 95
 * would be actively misleading — so the score is capped and rawScore is kept so
 * the user can still see "this would score 88 without the noindex".
 */
export function hardFail(facts, checkResults) {
  const failed = id => checkResults.get(id)?.applicable && checkResults.get(id).ratio === 0;

  if (failed('robots.allowed')) return { blocked: true, blockReason: 'ROBOTS_DISALLOW' };
  if (failed('index.noNoindex')) return { blocked: true, blockReason: 'NOINDEX' };

  if (failed('http.ok')) {
    const status = facts.http?.status ?? null;
    if (status !== null && status >= 400) return { blocked: true, blockReason: 'HTTP_ERROR' };
    // No status at all — DNS failure, redirect loop, timeout, refused connection.
    // Without this a hostname that does not resolve scored in the fifties and
    // read as "needs-work", because the checks it fails are only worth half the
    // total. There is nothing at the URL; nothing else about it matters.
    if (status === null) {
      return { blocked: true, blockReason: facts.http?.error ?? 'FETCH_FAILED' };
    }
  }
  return { blocked: false, blockReason: null };
}

/** Flattens a score result into the `url_results` column shape. */
export function scoreToRow(result) {
  return {
    score: result.score,
    raw_score: result.rawScore,
    grade: result.grade,
    blocked: Number(result.blocked),
    block_reason: result.blockReason,
  };
}
