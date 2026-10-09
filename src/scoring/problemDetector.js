import { readFileSync } from 'node:fs';
import { resolvePath } from '../config.js';
import { DETECTORS } from './problemRules.js';
import { detectAdvisories, ADVISORY_CODES } from './advisories.js';
import { isHtmlDocument, DOCUMENT_PROBLEMS } from './documentType.js';

const read = file => JSON.parse(readFileSync(resolvePath(file), 'utf8'));

/**
 * Three families, one definition shape, so the report, the action plan and the
 * exports treat them identically:
 *
 * - scored problems — move the 0–100 score
 * - advisories — per-URL signals worth fixing that carry no points
 * - site findings — only knowable once the whole site is crawled (orphans,
 *   crawl depth, duplicate clusters); also carry no points
 */
const COPY_FILES = [
  'src/scoring/problems.json',
  'src/scoring/advisories.json',
  'src/scoring/siteFindings.json',
  // One file per check family, mirroring `src/scoring/checks/`. Kept apart from
  // the code so copy can be edited without touching a detector.
  'src/scoring/copy/security.json',
  'src/scoring/copy/markup.json',
  'src/scoring/copy/indexability.json',
  'src/scoring/copy/linksAndMedia.json',
  'src/scoring/copy/content.json',
];

export const PROBLEM_DEFS = Object.freeze(Object.assign({}, ...COPY_FILES.map(read)));

export const SITE_FINDING_CODES = Object.keys(read('src/scoring/siteFindings.json'));

/**
 * Detectors that need bot results — which the advisory layer never sees — but
 * carry no points. AI_CRAWLERS_BLOCKED is one: often a deliberate choice, so it
 * informs without moving the score.
 */
const ADVISORY_DETECTOR_CODES = DETECTORS.filter(detector => detector.advisory).map(detector => detector.code);

/** Codes that never contribute points, whichever family they come from. */
export const ADVISORY_CODE_SET = new Set([...ADVISORY_CODES, ...SITE_FINDING_CODES, ...ADVISORY_DETECTOR_CODES]);
export const SITE_FINDING_CODE_SET = new Set(SITE_FINDING_CODES);

export function detectProblems(facts, { checkResults, config, definitions = PROBLEM_DEFS }) {
  const problems = [];
  const htmlDocument = isHtmlDocument(facts);
  for (const detector of DETECTORS) {
    if (!htmlDocument && !DOCUMENT_PROBLEMS.has(detector.code)) continue;
    const hit = detector.detect(facts, config, checkResults);
    if (!hit) continue;
    const definition = definitions[detector.code];
    if (!definition) continue;

    const pointsLost = detector.checks.reduce((sum, id) => {
      const result = checkResults.get(id);
      if (!result || !result.applicable) return sum;
      return sum + (result.points - result.earned);
    }, 0);

    problems.push({
      code: detector.code,
      severity: definition.severity,
      category: definition.category,
      pointsLost: Math.round(pointsLost * 100) / 100,
      advisory: detector.advisory === true,
      evidence: hit.evidence ?? {},
      affectedBots: hit.bots ?? [],
    });
  }
  return problems;
}

/** Scored problems plus the advisory layer, in one list. */
export function detectAll(facts, { checkResults, config, definitions = PROBLEM_DEFS, advisories = true } = {}) {
  const problems = detectProblems(facts, { checkResults, config, definitions });
  // Every advisory is about HTML markup, headers of a page, or its content.
  if (!advisories || !isHtmlDocument(facts)) return problems;
  return [...problems, ...detectAdvisories(facts, { config, definitions })];
}

export const PROBLEM_CODES = DETECTORS.filter(d => !d.advisory).map(d => d.code);
export { ADVISORY_DETECTOR_CODES };
export { ADVISORY_CODES };
