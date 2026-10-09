import { describe, it, expect } from 'vitest';
import { buildQueryString, buildHash } from '../public/js/hashQuery.js';

const DEFAULTS = { search: '', grade: '', sort: 'score', dir: 'asc', page: 1 };

describe('buildQueryString', () => {
  it('leaves out empty values and values equal to their default', () => {
    expect(buildQueryString({ search: '', grade: '', sort: 'score', dir: 'asc', page: 1 }, DEFAULTS)).toBe('');
  });

  it('keeps values that differ from the default', () => {
    expect(buildQueryString({ search: 'pricing', grade: 'poor', sort: 'ttfb', dir: 'desc', page: 2 }, DEFAULTS))
      .toBe('search=pricing&grade=poor&sort=ttfb&dir=desc&page=2');
  });

  it('encodes characters that would break the hash', () => {
    expect(buildQueryString({ search: 'a&b=c #x' })).toBe('search=a%26b%3Dc+%23x');
  });

  it('compares defaults as strings so a numeric page from the query matches', () => {
    expect(buildQueryString({ page: '1' }, DEFAULTS)).toBe('');
  });
});

describe('buildHash', () => {
  it('omits the question mark when nothing is set', () => {
    expect(buildHash('/scans/5/urls', { search: '' }, DEFAULTS)).toBe('#/scans/5/urls');
  });

  it('round-trips through URLSearchParams', () => {
    const hash = buildHash('/scans/5/issues', { severity: 'critical', search: 'blog/ä' });
    const query = Object.fromEntries(new URLSearchParams(hash.split('?')[1]));
    expect(query).toEqual({ severity: 'critical', search: 'blog/ä' });
  });
});
