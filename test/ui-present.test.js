import { describe, it, expect } from 'vitest';
import {
  fitBadgeCount, humanizeKey, formatEvidenceValue, evidenceEntries, controlState, TERMINAL_STATUSES,
} from '../public/js/present.js';

describe('fitBadgeCount', () => {
  it('shows nothing for no problems', () => {
    expect(fitBadgeCount([], 30)).toBe(0);
  });

  it('always shows the first badge, even when it alone overflows', () => {
    expect(fitBadgeCount(['A_VERY_LONG_PROBLEM_CODE_INDEED'], 10)).toBe(1);
    expect(fitBadgeCount(['A_VERY_LONG_PROBLEM_CODE_INDEED', 'X'], 10)).toBe(1);
  });

  it('fits whole badges and leaves room for the +n marker', () => {
    // 15+3 = 18, then 12+3 = 15 → 33, plus a 4-char "+n" reserve = 37 > 34.
    expect(fitBadgeCount(['JS_ONLY_CONTENT', 'THIN_CONTENT', 'SOFT_404'], 34)).toBe(1);
    // Without anything after it, the second badge needs no reserve.
    expect(fitBadgeCount(['JS_ONLY_CONTENT', 'THIN_CONTENT'], 34)).toBe(2);
  });

  it('respects the max', () => {
    expect(fitBadgeCount(['A', 'B', 'C', 'D', 'E'], 1000, 3)).toBe(3);
  });

  it('shows everything when the budget is unlimited', () => {
    expect(fitBadgeCount(['A', 'B', 'C'], Infinity)).toBe(3);
  });
});

describe('humanizeKey', () => {
  it.each([
    ['blockedStylesheetCount', 'Blocked stylesheet count'],
    ['x_robots_tag', 'X robots tag'],
    ['rawWords', 'Raw words'],
    ['ttfbMs', 'TTFB ms'],
    ['canonicalUrl', 'Canonical URL'],
    ['h1', 'H1'],
    ['status', 'Status'],
    ['', ''],
  ])('%s → %s', (input, expected) => {
    expect(humanizeKey(input)).toBe(expected);
  });
});

describe('formatEvidenceValue', () => {
  it('formats primitives', () => {
    expect(formatEvidenceValue(null)).toBe('—');
    expect(formatEvidenceValue('')).toBe('—');
    expect(formatEvidenceValue(true)).toBe('yes');
    expect(formatEvidenceValue(false)).toBe('no');
    expect(formatEvidenceValue(12345)).toBe('12,345');
    expect(formatEvidenceValue(0.123456)).toBe('0.12');
    expect(formatEvidenceValue('text')).toBe('text');
  });

  it('joins arrays and truncates long ones', () => {
    expect(formatEvidenceValue([])).toBe('none');
    expect(formatEvidenceValue(['a', 'b'])).toBe('a, b');
    const many = Array.from({ length: 10 }, (_, index) => String(index));
    expect(formatEvidenceValue(many)).toBe('0, 1, 2, 3, 4, 5, 6, 7 and 2 more');
  });

  it('renders nested objects as readable pairs, never JSON', () => {
    const text = formatEvidenceValue({ rawWords: 3, renderedWords: 120 });
    expect(text).toBe('raw words: 3 · rendered words: 120');
    expect(text).not.toContain('{');
  });

  it('keeps hostile strings verbatim for textContent rendering', () => {
    expect(formatEvidenceValue('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>');
  });
});

describe('evidenceEntries', () => {
  it('labels each key in order', () => {
    expect(evidenceEntries({ httpStatus: 404, finalUrl: 'https://a.test/' })).toEqual([
      ['HTTP status', '404'],
      ['Final URL', 'https://a.test/'],
    ]);
  });

  it('handles empty and scalar evidence', () => {
    expect(evidenceEntries(null)).toEqual([]);
    expect(evidenceEntries({})).toEqual([]);
    expect(evidenceEntries('just text')).toEqual([['Value', 'just text']]);
  });
});

describe('controlState', () => {
  it('enables only what the status allows', () => {
    expect(controlState('running')).toEqual({ pause: true, resume: false, cancel: true, showEta: true });
    expect(controlState('paused')).toEqual({ pause: false, resume: true, cancel: true, showEta: false });
  });

  it('disables every control once a scan is over', () => {
    for (const status of TERMINAL_STATUSES) {
      expect(controlState(status)).toEqual({ pause: false, resume: false, cancel: false, showEta: false });
    }
  });
});
