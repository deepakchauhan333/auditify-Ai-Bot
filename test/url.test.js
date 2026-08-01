import { describe, it, expect } from 'vitest';
import {
  normalize, tryNormalize, registrableDomain, isSameOrigin, isThirdParty,
  parseUrlList, validateUrlList, robotsUrlFor, InvalidUrlError,
} from '../src/util/url.js';

/** The normalisation table. Rules: DATA-MODEL.md §2 `urls`. */
const CASES = [
  ['https://example.com/', 'https://example.com/', 'already canonical'],
  ['example.com', 'https://example.com/', 'bare host gets https and a root path'],
  ['example.com/a', 'https://example.com/a', 'missing scheme'],
  ['HTTP://EXAMPLE.COM/A', 'http://example.com/A', 'scheme and host lowercase, path preserved'],
  ['https://EXAMPLE.com/Path', 'https://example.com/Path', 'host lowercase only'],
  ['https://example.com:443/a', 'https://example.com/a', 'default https port stripped'],
  ['http://example.com:80/a', 'http://example.com/a', 'default http port stripped'],
  ['https://example.com:8443/a', 'https://example.com:8443/a', 'non-default port kept'],
  ['https://example.com/a#section', 'https://example.com/a', 'fragment stripped'],
  ['https://example.com/a#', 'https://example.com/a', 'empty fragment stripped'],
  ['https://example.com/a/', 'https://example.com/a/', 'trailing slash preserved'],
  ['https://example.com/a', 'https://example.com/a', 'absent trailing slash preserved'],
  ['https://example.com', 'https://example.com/', 'root path added'],
  ['https://example.com/a?b=2&a=1', 'https://example.com/a?a=1&b=2', 'query params sorted'],
  ['https://example.com/a?utm_source=x', 'https://example.com/a', 'utm_ prefix removed'],
  ['https://example.com/a?utm_campaign=x&utm_medium=y', 'https://example.com/a', 'all utm_ removed'],
  ['https://example.com/a?gclid=x', 'https://example.com/a', 'gclid removed'],
  ['https://example.com/a?fbclid=x', 'https://example.com/a', 'fbclid removed'],
  ['https://example.com/a?msclkid=x', 'https://example.com/a', 'msclkid removed'],
  ['https://example.com/a?ttclid=x&igshid=y', 'https://example.com/a', 'other click ids removed'],
  ['https://example.com/a?id=7&utm_source=x', 'https://example.com/a?id=7', 'real params survive'],
  ['https://example.com/a?', 'https://example.com/a', 'empty query removed'],
  ['https://example.com/a?b=', 'https://example.com/a?b=', 'empty value kept'],
  ['  https://example.com/a  ', 'https://example.com/a', 'surrounding whitespace trimmed'],
  ['https://user:pass@example.com/a', 'https://example.com/a', 'credentials stripped'],
  ['https://example.com/a%20b', 'https://example.com/a%20b', 'percent-encoding preserved'],
  ['https://example.com/über', 'https://example.com/%C3%BCber', 'unicode path percent-encoded'],
  ['https://ü.example.com/a', 'https://xn--tda.example.com/a', 'IDN host punycoded'],
  ['https://example.com//double//slash', 'https://example.com//double//slash', 'repeated slashes preserved'],
  ['https://example.com/a?B=1&a=2', 'https://example.com/a?B=1&a=2', 'param sort is case-sensitive and stable'],
  ['https://example.com/A?x=Y', 'https://example.com/A?x=Y', 'path and value case preserved'],
  ['http://localhost:3000/a', 'http://localhost:3000/a', 'localhost allowed'],
  ['https://127.0.0.1:8899/ssr', 'https://127.0.0.1:8899/ssr', 'ip host allowed'],
];

describe('normalize', () => {
  for (const [input, expected, reason] of CASES) {
    it(`${reason}: ${input}`, () => {
      expect(normalize(input)).toBe(expected);
    });
  }

  it('is idempotent', () => {
    for (const [input] of CASES) {
      expect(normalize(normalize(input))).toBe(normalize(input));
    }
  });
});

describe('invalid input', () => {
  const bad = [
    ['not a url', 'contains whitespace'],
    ['', 'empty'],
    ['   ', 'empty'],
    ['ftp://example.com/a', 'unsupported scheme "ftp"'],
    ['javascript:alert(1)', 'unsupported scheme "javascript"'],
    ['mailto:a@b.com', 'unsupported scheme "mailto"'],
    ['http://', 'no scheme or host'],
  ];

  for (const [input, reason] of bad) {
    it(`rejects ${JSON.stringify(input)}`, () => {
      expect(() => normalize(input)).toThrow(InvalidUrlError);
      expect(tryNormalize(input)).toEqual({ ok: false, reason });
    });
  }
});

describe('registrableDomain', () => {
  const cases = [
    ['https://example.com/a', 'example.com'],
    ['https://www.example.com/a', 'example.com'],
    ['https://shop.eu.example.com/a', 'example.com'],
    ['https://example.co.uk/a', 'example.co.uk'],
    ['https://shop.example.co.uk/a', 'example.co.uk'],
    ['https://example.com.au/a', 'example.com.au'],
    ['https://a.b.example.co.in/a', 'example.co.in'],
    ['http://localhost:3000/a', 'localhost'],
    ['http://127.0.0.1:8899/a', '127.0.0.1'],
  ];
  for (const [input, expected] of cases) {
    it(`${input} → ${expected}`, () => expect(registrableDomain(input)).toBe(expected));
  }
});

describe('origin comparison', () => {
  it('treats a different scheme as a different origin', () => {
    expect(isSameOrigin('https://example.com/a', 'http://example.com/b')).toBe(false);
  });

  it('treats a subdomain as a different origin but the same registrable domain', () => {
    expect(isSameOrigin('https://a.example.com/x', 'https://example.com/x')).toBe(false);
    expect(isThirdParty('https://a.example.com/x', 'https://example.com/x')).toBe(false);
  });

  it('treats a CDN as third party', () => {
    expect(isThirdParty('https://cdn.jsdelivr.net/x.js', 'https://example.com/')).toBe(true);
  });
});

describe('list handling', () => {
  it('parses a mixed paste with comments, a header and CSV columns', () => {
    const list = parseUrlList('URL,notes\n# a comment\nhttps://example.com/a,first\n\n  https://example.com/b  \n');
    expect(list).toEqual(['https://example.com/a', 'https://example.com/b']);
  });

  it('deduplicates on the normalised form and reports what was typed', () => {
    const result = validateUrlList([
      'example.com/a?utm_source=x',
      'https://example.com/a',
      'https://example.com/b',
      'not a url',
    ]);
    expect(result.valid).toHaveLength(2);
    expect(result.duplicates).toBe(1);
    expect(result.invalid).toEqual([{ input: 'not a url', reason: 'contains whitespace' }]);
    expect(result.valid[0].input).toBe('example.com/a?utm_source=x');
    expect(result.valid[0].normalized).toBe('https://example.com/a');
    expect(result.domains).toEqual(['example.com']);
  });

  it('handles 1000 lines quickly', () => {
    const lines = Array.from({ length: 1000 }, (_, i) => `https://example.com/page-${i}`);
    const started = performance.now();
    const result = validateUrlList(lines);
    expect(result.valid).toHaveLength(1000);
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('robotsUrlFor', () => {
  it('is per origin, including the port', () => {
    expect(robotsUrlFor('https://example.com/deep/page?x=1')).toBe('https://example.com/robots.txt');
    expect(robotsUrlFor('http://127.0.0.1:8899/a')).toBe('http://127.0.0.1:8899/robots.txt');
  });
});
