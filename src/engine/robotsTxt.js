/**
 * robots.txt parser and matcher. Pure — no I/O, no cache, fully unit-testable.
 *
 * Written by hand rather than delegated to `robots-parser` because that library
 * selects groups by case-insensitive *exact* token equality: `Googlebot-Image`
 * does not fall back to a `Googlebot` group, and the token `Yandex` misses a
 * `User-agent: YandexBot` group. BOTS.md §6.5 requires case-insensitive
 * substring matching and §6.6 requires longest-token-wins. Getting this wrong
 * means confidently telling someone their page is blocked when it is not.
 */

const DIRECTIVE_ALLOW = 'allow';
const DIRECTIVE_DISALLOW = 'disallow';

const WILDCARD = '*';

/** Specificity floor for a wildcard group — always loses to any named match. */
const SPECIFICITY_WILDCARD = -1;
const SPECIFICITY_EXACT_BASE = 1000;

const regexCache = new Map();

function patternToRegex(pattern) {
  const cached = regexCache.get(pattern);
  if (cached) return cached;

  let body = pattern;
  const anchored = body.endsWith('$');
  if (anchored) body = body.slice(0, -1);

  const source = body
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  const regex = new RegExp(`^${source}${anchored ? '$' : ''}`);
  regexCache.set(pattern, regex);
  return regex;
}

/**
 * Group tokens are matched both ways round: `googlebot-image` matches a
 * `googlebot` group (fallback to the generic family), and a `yandex` token
 * matches a `yandexbot` group. Exact equality outranks both.
 */
export function tokenSpecificity(groupToken, botToken) {
  const group = groupToken.toLowerCase();
  const bot = botToken.toLowerCase();
  if (group === WILDCARD) return bot === WILDCARD ? SPECIFICITY_EXACT_BASE + 1 : SPECIFICITY_WILDCARD;
  if (bot === WILDCARD) return null;
  if (group === bot) return SPECIFICITY_EXACT_BASE + group.length;
  if (bot.includes(group)) return group.length;
  if (group.includes(bot)) return bot.length - 1;
  return null;
}

export function parseRobotsTxt(body) {
  const lines = String(body ?? '').split(/\r\n|\r|\n/);
  const groups = [];
  const sitemaps = [];
  let malformed = 0;
  let current = null;
  let expectingTokens = false;

  lines.forEach((rawLine, index) => {
    const line = rawLine.split('#')[0].trim();
    if (!line) return;

    const separator = line.indexOf(':');
    if (separator < 1) {
      malformed++;
      return;
    }
    const field = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();

    if (field === 'user-agent' || field === 'useragent') {
      if (!value) {
        malformed++;
        return;
      }
      if (!current || !expectingTokens) {
        current = { tokens: [], rules: [], crawlDelay: null };
        groups.push(current);
        expectingTokens = true;
      }
      current.tokens.push(value);
      return;
    }

    if (field === 'sitemap') {
      if (value) sitemaps.push(value);
      return;
    }

    // Any non-user-agent directive closes the token list for the current group.
    expectingTokens = false;

    if (field === DIRECTIVE_ALLOW || field === DIRECTIVE_DISALLOW) {
      if (!current) return;
      // `Disallow:` with an empty value means "nothing is disallowed" — dropping
      // the rule is equivalent and keeps the matcher simple.
      if (!value) return;
      if (!value.startsWith('/') && !value.startsWith('*')) return;
      current.rules.push({ type: field, pattern: value, line: index + 1, text: line });
      return;
    }

    if (field === 'crawl-delay' || field === 'crawldelay') {
      if (!current) return;
      const delay = Number.parseFloat(value);
      if (Number.isFinite(delay) && delay >= 0) current.crawlDelay = delay;
      return;
    }
  });

  return { groups, sitemaps, malformed, lineCount: lines.length };
}

/** Path portion robots rules are matched against: pathname plus query string. */
export function robotsPath(url) {
  const parsed = url instanceof URL ? url : new URL(url);
  return `${parsed.pathname}${parsed.search}`;
}

export class RobotsTxt {
  #parsed;

  constructor({ body = '', status = null, exists = true, url = null, error = null } = {}) {
    this.body = body;
    this.status = status;
    this.exists = exists;
    this.url = url;
    this.error = error;
    this.#parsed = parseRobotsTxt(exists ? body : '');
  }

  /** A missing or unreadable robots.txt allows everything, per the Google spec. */
  static missing({ status = null, url = null, error = null } = {}) {
    return new RobotsTxt({ body: '', status, exists: false, url, error });
  }

  get sitemaps() {
    return this.#parsed.sitemaps;
  }

  get malformedLines() {
    return this.#parsed.malformed;
  }

  get groupCount() {
    return this.#parsed.groups.length;
  }

  /**
   * Every group whose token ties for the highest specificity. Google merges
   * duplicate groups for the same agent rather than taking only the first.
   */
  selectGroups(token) {
    let best = null;
    const selected = [];
    for (const group of this.#parsed.groups) {
      let groupBest = null;
      for (const groupToken of group.tokens) {
        const specificity = tokenSpecificity(groupToken, token);
        if (specificity !== null && (groupBest === null || specificity > groupBest)) groupBest = specificity;
      }
      if (groupBest === null) continue;
      if (best === null || groupBest > best) {
        best = groupBest;
        selected.length = 0;
      }
      if (groupBest === best) selected.push(group);
    }
    return selected;
  }

  /**
   * Longest matching pattern wins; on an exact tie the least restrictive rule
   * wins, which is what makes `Allow: /assets/public/` override
   * `Disallow: /assets/`.
   */
  evaluate(url, token) {
    if (!this.exists) return { allowed: true, rule: null, verdict: 'no-robots' };

    let path;
    try {
      path = robotsPath(url);
    } catch {
      return { allowed: true, rule: null, verdict: 'no-robots' };
    }

    let winner = null;
    for (const group of this.selectGroups(token)) {
      for (const rule of group.rules) {
        if (!patternToRegex(rule.pattern).test(path)) continue;
        if (!winner) {
          winner = rule;
          continue;
        }
        if (rule.pattern.length > winner.pattern.length) winner = rule;
        else if (rule.pattern.length === winner.pattern.length && rule.type === DIRECTIVE_ALLOW) winner = rule;
      }
    }

    const allowed = !winner || winner.type === DIRECTIVE_ALLOW;
    return { allowed, rule: winner, verdict: allowed ? 'allowed' : 'disallowed' };
  }

  isAllowed(url, token) {
    return this.evaluate(url, token).allowed;
  }

  verdict(url, token) {
    return this.evaluate(url, token).verdict;
  }

  matchedRule(url, token) {
    return this.evaluate(url, token).rule;
  }

  /** Group crawl-delay, falling back to the wildcard group. */
  crawlDelay(token) {
    for (const group of this.selectGroups(token)) {
      if (group.crawlDelay !== null) return group.crawlDelay;
    }
    return null;
  }

  crawlDelayMap(tokens) {
    const out = {};
    for (const token of tokens) {
      const delay = this.crawlDelay(token);
      if (delay !== null) out[token] = delay;
    }
    return out;
  }
}
