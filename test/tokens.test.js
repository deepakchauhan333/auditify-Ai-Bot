import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { TOKENS, GRADE_COLORS, OUTCOME_ORDER, OUTCOME_COLORS, gradeOf } from '../public/js/tokens.js';
import { gradeFor } from '../src/scoring/scorer.js';

const css = readFileSync(new URL('../public/css/tokens.css', import.meta.url), 'utf8');

function cssVar(name) {
  const match = new RegExp(`--${name}\\s*:\\s*([^;]+);`).exec(css);
  return match ? match[1].trim().toLowerCase() : null;
}

/**
 * Canvas cannot read CSS custom properties, so Chart.js is fed literal hex from
 * tokens.js. If the two drift, charts stop matching the rest of the UI.
 */
const MIRRORED = [
  ['bg0', 'bg-0'], ['bg1', 'bg-1'], ['bg2', 'bg-2'], ['bg3', 'bg-3'], ['bg4', 'bg-4'],
  ['line', 'line'], ['lineStrong', 'line-strong'], ['lineFaint', 'line-faint'],
  ['fg0', 'fg-0'], ['fg1', 'fg-1'], ['fg2', 'fg-2'], ['fg3', 'fg-3'],
  ['ok', 'ok'], ['okDim', 'ok-dim'], ['warn', 'warn'], ['warnHot', 'warn-hot'], ['bad', 'bad'], ['crit', 'crit'],
  ['tierRender', 'tier-render'], ['tierPartial', 'tier-partial'], ['tierRaw', 'tier-raw'],
  ['accent', 'accent'], ['accentDim', 'accent-dim'],
];

describe('token mirroring', () => {
  for (const [jsKey, cssName] of MIRRORED) {
    it(`TOKENS.${jsKey} matches --${cssName}`, () => {
      expect(TOKENS[jsKey].toLowerCase()).toBe(cssVar(cssName));
    });
  }

  it('covers every colour token declared in tokens.css', () => {
    const declared = [...css.matchAll(/--([\w-]+)\s*:\s*(#[0-9a-f]{3,8})\s*;/gi)].map(match => match[1]);
    const mirrored = new Set(MIRRORED.map(([, cssName]) => cssName));
    expect(declared.filter(name => !mirrored.has(name))).toEqual([]);
  });
});

describe('grade mapping', () => {
  it('agrees with the scorer on every band boundary', () => {
    for (const score of [0, 24, 25, 49, 50, 74, 75, 89, 90, 100]) {
      expect(gradeOf(score)).toBe(gradeFor(score));
    }
  });

  it('has a colour for every grade', () => {
    for (const grade of ['excellent', 'good', 'needs-work', 'poor', 'critical']) {
      expect(GRADE_COLORS[grade]).toMatch(/^#[0-9A-F]{6}$/i);
    }
  });
});

describe('matrix segments', () => {
  it('declares the five buckets in the documented order', () => {
    expect(OUTCOME_ORDER).toEqual(['ok', 'divergent', 'blind', 'blocked', 'error']);
  });

  it('has a colour for every bucket', () => {
    for (const outcome of OUTCOME_ORDER) expect(OUTCOME_COLORS[outcome]).toMatch(/^#[0-9A-F]{6}$/i);
  });
});
