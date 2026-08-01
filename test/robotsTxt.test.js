import { describe, it, expect } from 'vitest';
import { RobotsTxt, parseRobotsTxt, tokenSpecificity, robotsPath } from '../src/engine/robotsTxt.js';

const robots = body => new RobotsTxt({ body, status: 200, url: 'https://ex.com/robots.txt' });

describe('parseRobotsTxt', () => {
  it('groups consecutive user-agent lines together', () => {
    const { groups } = parseRobotsTxt(['User-agent: a', 'User-agent: b', 'Disallow: /x'].join('\n'));
    expect(groups).toHaveLength(1);
    expect(groups[0].tokens).toEqual(['a', 'b']);
    expect(groups[0].rules).toHaveLength(1);
  });

  it('starts a new group when user-agent follows a rule', () => {
    const { groups } = parseRobotsTxt(['User-agent: a', 'Disallow: /x', 'User-agent: b', 'Disallow: /y'].join('\n'));
    expect(groups.map(g => g.tokens)).toEqual([['a'], ['b']]);
  });

  it('ignores malformed lines instead of aborting the parse', () => {
    const result = parseRobotsTxt(
      ['User-agent: *', 'this line has no colon', 'Disallow /also-malformed', 'Disallow: /real'].join('\n'),
    );
    expect(result.malformed).toBe(2);
    expect(result.groups[0].rules).toEqual([
      expect.objectContaining({ type: 'disallow', pattern: '/real' }),
    ]);
  });

  it('strips comments and collects sitemaps globally', () => {
    const result = parseRobotsTxt(
      ['# leading comment', 'Sitemap: https://ex.com/a.xml', 'User-agent: *', 'Disallow: /x # trailing'].join('\n'),
    );
    expect(result.sitemaps).toEqual(['https://ex.com/a.xml']);
    expect(result.groups[0].rules[0].pattern).toBe('/x');
  });

  it('drops rules whose path is neither absolute nor a wildcard', () => {
    const { groups } = parseRobotsTxt(['User-agent: *', 'Disallow: relative', 'Allow: /ok'].join('\n'));
    expect(groups[0].rules.map(r => r.pattern)).toEqual(['/ok']);
  });
});

describe('token matching', () => {
  it('scores exact matches above substring matches', () => {
    expect(tokenSpecificity('Googlebot-Image', 'googlebot-image')).toBeGreaterThan(
      tokenSpecificity('Googlebot', 'googlebot-image'),
    );
  });

  it('returns null when there is no relationship', () => {
    expect(tokenSpecificity('Bingbot', 'GPTBot')).toBeNull();
  });

  it('ranks the wildcard group below every named match', () => {
    expect(tokenSpecificity('*', 'GPTBot')).toBeLessThan(tokenSpecificity('GPTBot', 'GPTBot'));
  });

  it('is case-insensitive', () => {
    expect(robots('User-agent: GPTBOT\nDisallow: /x').isAllowed('https://ex.com/x', 'gptbot')).toBe(false);
  });
});

describe('group selection', () => {
  const body = [
    'User-agent: *',
    'Disallow: /private/',
    '',
    'User-agent: Googlebot',
    'Disallow: /assets/',
    'Allow: /assets/public/',
    '',
    'User-agent: Googlebot-Image',
    'Allow: /assets/',
    'Disallow: /noimg/',
  ].join('\n');
  const r = robots(body);

  it('uses the wildcard group for an unlisted bot', () => {
    expect(r.isAllowed('https://ex.com/private/x', 'GPTBot')).toBe(false);
    expect(r.isAllowed('https://ex.com/public/x', 'GPTBot')).toBe(true);
  });

  it('ignores the wildcard group once a named group matches', () => {
    expect(r.isAllowed('https://ex.com/private/x', 'Googlebot')).toBe(true);
  });

  it('picks the most specific token — longest-token-wins', () => {
    expect(r.isAllowed('https://ex.com/assets/app.css', 'Googlebot')).toBe(false);
    expect(r.isAllowed('https://ex.com/assets/app.png', 'Googlebot-Image')).toBe(true);
    expect(r.isAllowed('https://ex.com/noimg/a.png', 'Googlebot-Image')).toBe(false);
  });

  it('falls back to the generic family group when the specific one is absent', () => {
    const r2 = robots('User-agent: Googlebot\nDisallow: /x/');
    expect(r2.isAllowed('https://ex.com/x/a.png', 'Googlebot-Video')).toBe(false);
  });

  it('matches a shorter token against a longer group token', () => {
    const r2 = robots('User-agent: YandexBot\nDisallow: /y/');
    expect(r2.isAllowed('https://ex.com/y/a', 'Yandex')).toBe(false);
  });

  it('merges duplicate groups for the same token', () => {
    const r2 = robots(['User-agent: GPTBot', 'Disallow: /a/', '', 'User-agent: GPTBot', 'Disallow: /b/'].join('\n'));
    expect(r2.isAllowed('https://ex.com/a/1', 'GPTBot')).toBe(false);
    expect(r2.isAllowed('https://ex.com/b/1', 'GPTBot')).toBe(false);
  });
});

describe('rule precedence', () => {
  it('lets a longer Allow override a shorter Disallow', () => {
    const r = robots('User-agent: *\nDisallow: /assets/\nAllow: /assets/public/');
    expect(r.isAllowed('https://ex.com/assets/public/a.css', '*')).toBe(true);
    expect(r.isAllowed('https://ex.com/assets/private/a.css', '*')).toBe(false);
  });

  it('lets a longer Disallow override a shorter Allow', () => {
    const r = robots('User-agent: *\nAllow: /a/\nDisallow: /a/secret/');
    expect(r.isAllowed('https://ex.com/a/secret/x', '*')).toBe(false);
    expect(r.isAllowed('https://ex.com/a/x', '*')).toBe(true);
  });

  it('prefers Allow when patterns are the same length', () => {
    const r = robots('User-agent: *\nDisallow: /page\nAllow: /page');
    expect(r.isAllowed('https://ex.com/page', '*')).toBe(true);
  });

  it('treats an empty Disallow as allow-all', () => {
    const r = robots('User-agent: *\nDisallow:');
    expect(r.isAllowed('https://ex.com/anything', '*')).toBe(true);
  });

  it('supports * wildcards inside a pattern', () => {
    const r = robots('User-agent: *\nDisallow: /*/private/');
    expect(r.isAllowed('https://ex.com/en/private/x', '*')).toBe(false);
    expect(r.isAllowed('https://ex.com/en/public/x', '*')).toBe(true);
  });

  it('supports the $ end anchor', () => {
    const r = robots('User-agent: *\nDisallow: /*.css$');
    expect(r.isAllowed('https://ex.com/a/b.css', '*')).toBe(false);
    expect(r.isAllowed('https://ex.com/a/b.css?v=1', '*')).toBe(true);
  });

  it('matches against the query string as well as the path', () => {
    const r = robots('User-agent: *\nDisallow: /*?print=');
    expect(r.isAllowed('https://ex.com/a?print=1', '*')).toBe(false);
    expect(r.isAllowed('https://ex.com/a', '*')).toBe(true);
  });

  it('reports the rule that produced the verdict', () => {
    const r = robots('User-agent: *\nDisallow: /assets/');
    const rule = r.matchedRule('https://ex.com/assets/app.css', '*');
    expect(rule).toMatchObject({ type: 'disallow', pattern: '/assets/', line: 2, text: 'Disallow: /assets/' });
  });
});

describe('missing robots.txt', () => {
  it('allows everything and reports the no-robots verdict', () => {
    const r = RobotsTxt.missing({ status: 404, url: 'https://ex.com/robots.txt' });
    expect(r.isAllowed('https://ex.com/anything', 'GPTBot')).toBe(true);
    expect(r.verdict('https://ex.com/anything', 'GPTBot')).toBe('no-robots');
    expect(r.sitemaps).toEqual([]);
  });

  it('treats an empty body as allow-all', () => {
    expect(robots('').isAllowed('https://ex.com/x', 'GPTBot')).toBe(true);
  });
});

describe('crawl-delay', () => {
  const r = robots(['User-agent: YandexBot', 'Crawl-delay: 5', 'Disallow: /y/', '', 'User-agent: *', 'Crawl-delay: 2'].join('\n'));

  it('reads the delay from the selected group', () => {
    expect(r.crawlDelay('YandexBot')).toBe(5);
  });

  it('falls back to the wildcard group', () => {
    expect(r.crawlDelay('GPTBot')).toBe(2);
  });

  it('returns null when no delay is declared', () => {
    expect(robots('User-agent: *\nDisallow: /x').crawlDelay('GPTBot')).toBeNull();
  });
});

describe('robotsPath', () => {
  it('includes the query string and excludes the fragment', () => {
    expect(robotsPath('https://ex.com/a/b?c=1#frag')).toBe('/a/b?c=1');
  });
});
