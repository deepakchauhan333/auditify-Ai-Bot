import { describe, it, expect } from 'vitest';
import { createScope, SKIP_REASONS, ScopeError } from '../src/engine/crawlScope.js';

const base = {
  maxDepth: 3,
  sameOriginOnly: true,
  include: [],
  exclude: [],
  ignoreQueryStrings: false,
  maxUrlLength: 200,
  skipExtensions: ['.jpg', '.zip'],
};
const scopeFor = (overrides = {}, seeds = ['https://www.shop.test/']) => createScope({ ...base, ...overrides }, seeds);

describe('crawl scope', () => {
  it('follows a page on the same origin', () => {
    expect(scopeFor().check('https://www.shop.test/products', 1)).toEqual({ ok: true, reason: null });
  });

  it('stays off other sites and, by default, other subdomains', () => {
    expect(scopeFor().check('https://elsewhere.test/', 1).reason).toBe(SKIP_REASONS.OFF_SITE);
    expect(scopeFor().check('https://blog.shop.test/', 1).reason).toBe(SKIP_REASONS.OFF_SITE);
    expect(scopeFor().check('http://www.shop.test/', 1).reason).toBe(SKIP_REASONS.OFF_SITE);
  });

  it('takes in every subdomain of the same site when asked, but no other domain', () => {
    const scope = scopeFor({ sameOriginOnly: false });
    expect(scope.check('https://blog.shop.test/post', 1).ok).toBe(true);
    expect(scope.check('https://shop.test/', 1).ok).toBe(true);
    expect(scope.check('https://notshop.test/', 1).reason).toBe(SKIP_REASONS.OFF_SITE);
  });

  it('stops at the depth limit', () => {
    expect(scopeFor().check('https://www.shop.test/a', 3).ok).toBe(true);
    expect(scopeFor().check('https://www.shop.test/a', 4).reason).toBe(SKIP_REASONS.DEPTH_LIMIT);
  });

  it('lets exclude win over include', () => {
    const scope = scopeFor({ include: ['/blog/'], exclude: ['/blog/tag/'] });
    expect(scope.check('https://www.shop.test/blog/post', 1).ok).toBe(true);
    expect(scope.check('https://www.shop.test/blog/tag/news', 1).reason).toBe(SKIP_REASONS.EXCLUDED);
    expect(scope.check('https://www.shop.test/about', 1).reason).toBe(SKIP_REASONS.NOT_INCLUDED);
  });

  it('matches patterns case-insensitively', () => {
    expect(scopeFor({ exclude: ['/cart'] }).check('https://www.shop.test/CART', 1).reason).toBe(SKIP_REASONS.EXCLUDED);
  });

  it('can drop every URL with a query string — the usual faceted-navigation trap', () => {
    const scope = scopeFor({ ignoreQueryStrings: true });
    expect(scope.check('https://www.shop.test/shoes?colour=red&size=9', 1).reason).toBe(SKIP_REASONS.QUERY_STRING);
    expect(scope.check('https://www.shop.test/shoes', 1).ok).toBe(true);
  });

  it('skips binary file types and over-long URLs', () => {
    expect(scopeFor().check('https://www.shop.test/photo.JPG', 1).reason).toBe(SKIP_REASONS.FILE_TYPE);
    expect(scopeFor().check(`https://www.shop.test/${'a'.repeat(300)}`, 1).reason).toBe(SKIP_REASONS.URL_TOO_LONG);
    expect(scopeFor().check('https://www.shop.test/guide.pdf', 1).ok).toBe(true);
  });

  it('names the bad pattern instead of failing mid-crawl', () => {
    expect(() => scopeFor({ include: ['([unclosed'] })).toThrow(ScopeError);
    expect(() => scopeFor({ include: ['([unclosed'] })).toThrow(/crawl\.include/);
  });

  it('treats something that is not a URL as off-site', () => {
    expect(scopeFor().check('not a url', 1).reason).toBe(SKIP_REASONS.OFF_SITE);
  });
});
