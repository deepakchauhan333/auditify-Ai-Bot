import { RobotsTxt } from './robotsTxt.js';
import { rawFetch } from './rawFetch.js';
import { getConfig } from '../config.js';
import { originOf, robotsUrlFor } from '../util/url.js';
import { getProfile } from '../bots/registry.js';
import { logger } from '../util/logger.js';

/**
 * robots.txt is per origin, not per registrable domain, so `a.example.com` and
 * `example.com` get separate entries. Fetched once per scan and cached for its
 * whole lifetime.
 */
export function createRobotsCache({ limiter = null, signal = null, config = getConfig() } = {}) {
  const cache = new Map();
  const inFlight = new Map();
  const userAgent = getProfile('googlebot-smartphone').uaString;

  async function fetchRobots(origin) {
    const url = `${origin}/robots.txt`;
    const result = await rawFetch(url, {
      userAgent,
      accept: 'text/plain,*/*;q=0.8',
      timeoutMs: config.engine.fetchTimeoutMs,
      maxBodyBytes: config.engine.maxRobotsBytes,
      limiter,
      signal,
    });

    if (result.error) {
      logger.warn({ origin, code: result.error.code }, 'robots.txt fetch failed — treating as allow-all');
      return RobotsTxt.missing({ url, error: result.error.code });
    }
    if (result.status === 200) {
      const robots = new RobotsTxt({ body: result.body, status: 200, url });
      logger.debug(
        { origin, bytes: result.bytes, groups: robots.groupCount, malformed: robots.malformedLines },
        'robots.txt parsed',
      );
      return robots;
    }
    // Google treats 5xx as a temporary full disallow. Reporting "everything is
    // blocked" off one flaky response would be a confident false accusation, so
    // a non-200 is recorded but scored as allow-all.
    if (result.status >= 500) {
      logger.warn({ origin, status: result.status }, 'robots.txt returned 5xx — treating as allow-all');
    }
    return RobotsTxt.missing({ status: result.status, url });
  }

  async function get(target) {
    let origin;
    try {
      origin = originOf(target);
    } catch {
      return RobotsTxt.missing({ url: null, error: 'INVALID_URL' });
    }
    if (cache.has(origin)) return cache.get(origin);
    if (inFlight.has(origin)) return inFlight.get(origin);

    const promise = fetchRobots(origin)
      .then(robots => {
        cache.set(origin, robots);
        inFlight.delete(origin);
        return robots;
      })
      .catch(err => {
        inFlight.delete(origin);
        logger.error({ origin, err: err.message }, 'robots.txt handling failed');
        const fallback = RobotsTxt.missing({ url: robotsUrlFor(target), error: 'NETWORK_ERROR' });
        cache.set(origin, fallback);
        return fallback;
      });
    inFlight.set(origin, promise);
    return promise;
  }

  /** Applies every crawl-delay found to the limiter so pacing honours the slowest. */
  function applyCrawlDelays(origin, robots, tokens) {
    if (!limiter) return {};
    const delays = robots.crawlDelayMap(tokens);
    for (const seconds of Object.values(delays)) limiter.setCrawlDelay(origin, seconds);
    return delays;
  }

  return {
    get,
    applyCrawlDelays,
    peek: origin => cache.get(origin) ?? null,
    origins: () => [...cache.keys()],
    size: () => cache.size,
  };
}

/**
 * Combines a bot's own token with the tokens of any agent that actually performs
 * the fetch on its behalf. `Google-Extended` has no crawler of its own: if
 * Googlebot is disallowed, Gemini grounding receives nothing regardless of the
 * Google-Extended rule, so every listed token must allow the URL.
 */
export function evaluateForBot(robots, url, bot) {
  const tokens = [bot.robotsToken, ...(bot.fallbackTokens ?? [])];
  let result = null;
  for (const token of tokens) {
    const evaluated = robots.evaluate(url, token);
    if (!evaluated.allowed) return { ...evaluated, token };
    if (!result) result = { ...evaluated, token };
  }
  return result ?? { allowed: true, rule: null, verdict: 'no-robots', token: bot.robotsToken };
}

export { RobotsTxt };
