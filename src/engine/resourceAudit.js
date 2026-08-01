import { reachabilityCheck } from './rawFetch.js';
import { getProfile } from '../bots/registry.js';
import { isThirdParty } from '../util/url.js';
import { getConfig } from '../config.js';
import { logger } from '../util/logger.js';

const GOOGLEBOT_TOKEN = 'Googlebot';
const AUDITED_TYPES = new Set(['stylesheet', 'script', 'font', 'image']);

export const BLOCK_REASONS = Object.freeze({
  ROBOTS_DISALLOW: 'robots-disallow',
  HTTP_ERROR: 'http-error',
  FETCH_ERROR: 'fetch-error',
});

/**
 * Stage 4 — the check that answers "can Googlebot actually fetch my CSS and JS?"
 *
 * Results are deduped scan-wide: a shared bundle referenced by 900 pages is
 * tested once. Cross-origin resources are tested against *their own* robots.txt,
 * because that is the file that governs them.
 */
export function createResourceAuditor({ robotsCache, limiter = null, signal = null, config = getConfig() } = {}) {
  const cache = new Map();
  const inFlight = new Map();
  const userAgent = getProfile('googlebot-smartphone').uaString;

  async function auditOne(resource, pageUrl) {
    const thirdParty = isThirdParty(resource.url, pageUrl);
    const base = {
      url: resource.url,
      type: resource.resourceType,
      isThirdParty: thirdParty,
    };

    const robots = await robotsCache.get(resource.url);
    const evaluation = robots.evaluate(resource.url, GOOGLEBOT_TOKEN);

    if (!evaluation.allowed) {
      return {
        ...base,
        robotsVerdict: 'disallowed',
        matchedRule: evaluation.rule?.text ?? null,
        status: null,
        bytes: null,
        blocked: true,
        blockReason: BLOCK_REASONS.ROBOTS_DISALLOW,
      };
    }

    const result = await reachabilityCheck(resource.url, {
      userAgent,
      accept: '*/*',
      limiter,
      signal,
      timeoutMs: config.engine.fetchTimeoutMs,
      maxBodyBytes: config.engine.maxBodyBytes,
    });

    if (result.error) {
      return {
        ...base,
        robotsVerdict: evaluation.verdict,
        matchedRule: null,
        status: null,
        bytes: null,
        blocked: true,
        blockReason: BLOCK_REASONS.FETCH_ERROR,
        error: result.error.code,
      };
    }

    const failed = result.status >= 400;
    return {
      ...base,
      robotsVerdict: evaluation.verdict,
      matchedRule: null,
      status: result.status,
      bytes: Number(result.headers['content-length']) || result.bytes || null,
      blocked: failed,
      blockReason: failed ? BLOCK_REASONS.HTTP_ERROR : null,
    };
  }

  async function checkResource(resource, pageUrl) {
    if (cache.has(resource.url)) return cache.get(resource.url);
    if (inFlight.has(resource.url)) return inFlight.get(resource.url);

    const promise = auditOne(resource, pageUrl)
      .then(result => {
        cache.set(resource.url, result);
        inFlight.delete(resource.url);
        return result;
      })
      .catch(err => {
        inFlight.delete(resource.url);
        logger.warn({ url: resource.url, err: err.message }, 'resource audit failed');
        const fallback = {
          url: resource.url,
          type: resource.resourceType,
          isThirdParty: isThirdParty(resource.url, pageUrl),
          robotsVerdict: null,
          matchedRule: null,
          status: null,
          bytes: null,
          blocked: false,
          blockReason: null,
          error: 'AUDIT_FAILED',
        };
        cache.set(resource.url, fallback);
        return fallback;
      });

    inFlight.set(resource.url, promise);
    return promise;
  }

  async function audit(resourceLog, pageUrl) {
    const candidates = (resourceLog ?? []).filter(r => AUDITED_TYPES.has(r.resourceType));
    if (!candidates.length) return [];
    const results = await Promise.all(candidates.map(resource => checkResource(resource, pageUrl)));

    const blocked = results.filter(r => r.blocked);
    if (blocked.length) {
      logger.warn(
        { url: pageUrl, blocked: blocked.length, firstParty: blocked.filter(r => !r.isThirdParty).length },
        'resources unreachable for Googlebot',
      );
    }
    return results;
  }

  return { audit, checkResource, cache, size: () => cache.size, all: () => [...cache.values()] };
}
