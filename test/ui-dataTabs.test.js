import { describe, it, expect } from 'vitest';
import {
  resolveDataState, dataPath, columnsExportQuery, statusClass, lengthState, isThin, changedTitle,
  canonicalLabel, parityLabel, blockReasonLabel, directiveTone, emptyMessage, rangeLabel, DATA_DEFAULTS,
} from '../public/js/dataTabs.js';
import { buildHash } from '../public/js/hashQuery.js';

const TABS = [
  { id: 'response-codes', label: 'Response codes', filters: [{ id: 'all' }, { id: 'redirect' }], sorts: ['url', 'status', 'ttfb', 'hops'] },
  { id: 'titles', label: 'Page titles', filters: [{ id: 'all' }, { id: 'missing' }, { id: 'too-long' }], sorts: ['url', 'title', 'length'] },
];

describe('resolveDataState', () => {
  it('opens the response codes tab with defaults when nothing is given', () => {
    expect(resolveDataState(TABS, undefined, {})).toEqual({
      tab: 'response-codes', tabRecognised: true, filter: 'all', sort: 'url', dir: 'asc', search: '', page: 1,
    });
  });

  it('keeps a valid tab, filter, sort, direction, search and page', () => {
    expect(resolveDataState(TABS, 'titles', { filter: 'too-long', sort: 'length', dir: 'desc', search: ' blog ', page: '3' })).toEqual({
      tab: 'titles', tabRecognised: true, filter: 'too-long', sort: 'length', dir: 'desc', search: 'blog', page: 3,
    });
  });

  it('falls back part by part when a stale link names things that no longer exist', () => {
    const state = resolveDataState(TABS, 'bogus', { filter: 'missing', sort: 'length', dir: 'sideways', page: '-2' });
    expect(state.tab).toBe('response-codes');
    expect(state.tabRecognised).toBe(false);
    // "missing" and "length" exist on titles but not on response codes.
    expect(state.filter).toBe('all');
    expect(state.sort).toBe('url');
    expect(state.dir).toBe('asc');
    expect(state.page).toBe(1);
  });

  it('rejects a filter or sort that belongs to a different tab', () => {
    const state = resolveDataState(TABS, 'response-codes', { filter: 'too-long', sort: 'title' });
    expect(state.filter).toBe('all');
    expect(state.sort).toBe('url');
  });

  it('returns null when the server sent no tabs at all', () => {
    expect(resolveDataState([], 'titles', {})).toBeNull();
  });
});

describe('hash and export links', () => {
  it('puts the tab in the path and leaves defaults out of the query', () => {
    const state = { filter: 'all', sort: 'url', dir: 'asc', search: '', page: 1 };
    expect(buildHash(dataPath(5, 'titles'), state, DATA_DEFAULTS)).toBe('#/scans/5/data/titles');
  });

  it('round-trips a non-default view through the hash', () => {
    const hash = buildHash(dataPath(5, 'titles'), { filter: 'missing', sort: 'length', dir: 'desc', search: 'a&b', page: 2 }, DATA_DEFAULTS);
    const query = Object.fromEntries(new URLSearchParams(hash.split('?')[1]));
    expect(resolveDataState(TABS, 'titles', query)).toMatchObject({ filter: 'missing', sort: 'length', dir: 'desc', search: 'a&b', page: 2 });
  });

  it('exports exactly the tab, filter and search on screen, encoded', () => {
    expect(columnsExportQuery({ tab: 'titles', filter: 'too-long', search: 'a&b c' })).toBe('tab=titles&filter=too-long&search=a%26b+c');
    expect(columnsExportQuery({ tab: 'h1', filter: '', search: '' })).toBe('tab=h1&filter=all');
  });
});

describe('statusClass', () => {
  it.each([
    [200, '2xx'], [204, '2xx'], [301, '3xx'], [399, '3xx'], [404, '4xx'], [410, '4xx'], [500, '5xx'], [503, '5xx'],
    [null, 'none'], [undefined, 'none'], [102, 'other'],
  ])('%s → %s', (status, expected) => {
    expect(statusClass(status)).toBe(expected);
  });
});

describe('lengthState', () => {
  const limits = { min: 15, max: 65 };

  it('mirrors the server filters at their exact boundaries', () => {
    expect(lengthState(65, limits)).toBe('ok');
    expect(lengthState(66, limits)).toBe('over');
    expect(lengthState(15, limits)).toBe('ok');
    expect(lengthState(14, limits)).toBe('under');
  });

  it('calls an empty value missing, never too short', () => {
    expect(lengthState(0, limits)).toBe('missing');
    expect(lengthState(null, limits)).toBe('missing');
  });

  it('flags nothing when the limits are unknown', () => {
    expect(lengthState(500, {})).toBe('ok');
  });
});

describe('isThin', () => {
  it('uses the larger of the two counts', () => {
    expect(isThin(10, 400, 250)).toBe(false);
    expect(isThin(10, 249, 250)).toBe(true);
    expect(isThin(250, 0, 250)).toBe(false);
  });

  it('is false when either count is unknown, as SQLite max() returns NULL', () => {
    expect(isThin(null, 10, 250)).toBe(false);
    expect(isThin(10, undefined, 250)).toBe(false);
  });
});

describe('changedTitle', () => {
  it('returns the rendered title only when JavaScript changed it', () => {
    expect(changedTitle('A', 'A')).toBeNull();
    expect(changedTitle('A', null)).toBeNull();
    expect(changedTitle('A', 'B')).toBe('B');
    expect(changedTitle(null, 'B')).toBe('B');
    expect(changedTitle(null, '')).toBeNull();
  });
});

describe('labels', () => {
  it('reads every canonical state in plain words', () => {
    for (const state of ['self', 'other', 'cross-domain', 'missing', 'malformed']) {
      expect(canonicalLabel(state).label).not.toBe(state);
      expect(canonicalLabel(state).help).toBeTruthy();
    }
    expect(canonicalLabel(null).label).toBe('Not checked');
  });

  it('describes parity verdicts and the not-rendered case', () => {
    expect(parityLabel('csr-only').tone).toBe('bad');
    expect(parityLabel(null).label).toBe('Not rendered');
  });

  it('turns block reason codes into words', () => {
    expect(blockReasonLabel('ROBOTS_DISALLOW')).toBe('Blocked by robots.txt');
    expect(blockReasonLabel('SOMETHING_NEW')).toBe('something new');
    expect(blockReasonLabel(null)).toBeNull();
  });

  it('tones directives that stop indexing harder than ones that limit it', () => {
    expect(directiveTone('noindex, follow')).toBe('bad');
    expect(directiveTone('NONE')).toBe('bad');
    expect(directiveTone('index, nofollow')).toBe('warn');
    expect(directiveTone('index, follow, max-snippet:-1')).toBeNull();
    expect(directiveTone(null)).toBeNull();
  });
});

describe('emptyMessage', () => {
  it('says plainly what an empty filter means', () => {
    expect(emptyMessage({ tab: 'titles', filter: 'missing' })).toBe('No pages with a missing title.');
    expect(emptyMessage({ tab: 'response-codes', filter: 'client-error' })).toBe('No pages returned a 4xx error.');
  });

  it('quotes the scan’s own limits', () => {
    expect(emptyMessage({ tab: 'titles', filter: 'too-long', limits: { titleMaxChars: 65 } })).toBe('No titles over 65 characters.');
    expect(emptyMessage({ tab: 'content', filter: 'thin', limits: { thinContentWords: 250 } })).toBe('No thin pages (under 250 words).');
  });

  it('blames the search, not the filter, when one is active', () => {
    expect(emptyMessage({ tab: 'titles', filter: 'missing', search: 'blog' })).toBe('No pages in this view match “blog”.');
  });

  it('falls back to the server’s label for a filter it does not know', () => {
    expect(emptyMessage({ tab: 'titles', filter: 'emoji', filterLabel: 'Has emoji' })).toBe('No pages match “Has emoji”.');
  });
});

describe('rangeLabel', () => {
  it('shows the rows on this page out of the total', () => {
    expect(rangeLabel({ page: 1, limit: 1000, total: 1892, shown: 1000 })).toBe('1–1,000 of 1,892');
    expect(rangeLabel({ page: 2, limit: 1000, total: 1892, shown: 892 })).toBe('1,001–1,892 of 1,892');
  });

  it('handles empty results', () => {
    expect(rangeLabel({ page: 1, limit: 1000, total: 0, shown: 0 })).toBe('0');
    expect(rangeLabel({ page: 9, limit: 1000, total: 5, shown: 0 })).toBe('0 of 5');
  });
});
