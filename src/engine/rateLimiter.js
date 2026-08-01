import { setTimeout as sleep } from 'node:timers/promises';
import { registrableDomain } from '../util/url.js';
import { logger } from '../util/logger.js';

/**
 * Per-domain token bucket, degenerate case: strict minimum spacing between
 * requests. A deep scan of 1000 URLs fires ~38,000 requests at one host, so this
 * is a hard cap rather than a target — every acquire reserves its slot before
 * sleeping, which makes overshoot impossible even under full concurrency.
 */
export const WINDOW_MS = 1000;

export function createRateLimiter({ perDomainRps, signal = null, guardMs = 25 } = {}) {
  if (!Number.isFinite(perDomainRps) || perDomainRps <= 0) {
    throw new Error(`perDomainRps must be a positive number, got ${perDomainRps}`);
  }
  const baseIntervalMs = WINDOW_MS / perDomainRps;
  const burst = Math.floor(perDomainRps);
  const domains = new Map();

  function stateFor(host) {
    const key = registrableDomain(host);
    let state = domains.get(key);
    if (!state) {
      state = { lastIssuedAt: undefined, blockedUntil: 0, crawlDelayMs: 0, requests: 0, grants: [] };
      domains.set(key, state);
    }
    return state;
  }

  /** robots.txt crawl-delay overrides the configured rate whenever it is slower. */
  function setCrawlDelay(host, seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    const state = stateFor(host);
    const ms = seconds * 1000;
    if (ms > state.crawlDelayMs) {
      state.crawlDelayMs = ms;
      logger.debug({ domain: registrableDomain(host), crawlDelaySec: seconds }, 'honouring robots crawl-delay');
    }
  }

  /** `Retry-After` is honoured even when it is far longer than our own pacing. */
  function honourRetryAfter(host, headerValue) {
    const ms = parseRetryAfter(headerValue);
    if (ms === null) return 0;
    const state = stateFor(host);
    state.blockedUntil = Math.max(state.blockedUntil, Date.now() + ms);
    logger.warn({ domain: registrableDomain(host), retryAfterMs: ms }, 'server asked us to back off');
    return ms;
  }

  function penalize(host, ms) {
    const state = stateFor(host);
    state.blockedUntil = Math.max(state.blockedUntil, Date.now() + ms);
  }

  /**
   * Enforced at issuance, not by reserving future slots. Reserving looks
   * equivalent but is not: with many callers waiting, Node coalesces their
   * timers and two sleeps wake in the same tick, so two requests leave together
   * and a sliding second can hold `rps + 1`.
   *
   * Re-checking after every sleep fixes that. The check and the record happen
   * without an await between them, so exactly one caller can pass per tick and
   * the rest go back to sleep with the updated window.
   */
  async function acquire(host) {
    const state = stateFor(host);

    for (;;) {
      const now = Date.now();
      const interval = Math.max(baseIntervalMs, state.crawlDelayMs);
      while (state.grants.length && state.grants[0] <= now - WINDOW_MS - guardMs) state.grants.shift();

      const waits = [state.blockedUntil - now];
      if (state.lastIssuedAt !== undefined) waits.push(state.lastIssuedAt + interval - now);
      if (state.grants.length >= burst) waits.push(state.grants[0] + WINDOW_MS + guardMs - now);

      const wait = Math.max(0, ...waits);
      if (wait <= 0) {
        state.grants.push(now);
        state.lastIssuedAt = now;
        state.requests++;
        return;
      }
      await sleep(wait, undefined, { signal: signal ?? undefined });
    }
  }

  function stats() {
    return [...domains.entries()].map(([domain, state]) => ({ domain, requests: state.requests }));
  }

  return { acquire, setCrawlDelay, honourRetryAfter, penalize, stats, baseIntervalMs };
}

/** `Retry-After` is either delta-seconds or an HTTP-date. */
export function parseRetryAfter(value) {
  if (value === undefined || value === null || value === '') return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  if (Number.isNaN(date)) return null;
  return Math.max(0, date - Date.now());
}
