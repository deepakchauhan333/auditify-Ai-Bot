import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { withPage } from './browserPool.js';
import { getConfig, resolvePath } from '../config.js';
import { shortHash } from '../util/hash.js';
import { classifyError, ERROR_CODES } from '../util/errors.js';
import { logger } from '../util/logger.js';

const CAPTURED_TYPES = new Set(['stylesheet', 'script', 'font', 'xhr', 'fetch', 'image', 'media']);
const MAX_ERROR_SAMPLES = 5;

function attachListeners(page, state) {
  page.on('request', request => {
    const type = request.resourceType();
    if (!CAPTURED_TYPES.has(type)) return;
    state.resources.set(request.url(), { url: request.url(), resourceType: type, status: null, failed: false, size: null });
  });

  page.on('response', async response => {
    const entry = state.resources.get(response.url());
    if (entry) {
      entry.status = response.status();
      entry.fromCache = response.fromServiceWorker?.() ?? false;
    }
    if (response.status() >= 300 && response.status() < 400 && response.request().isNavigationRequest()) {
      const location = response.headers().location;
      if (location) state.redirects.push({ from: response.url(), to: location, status: response.status() });
    }
  });

  page.on('requestfailed', request => {
    const entry = state.resources.get(request.url());
    if (entry) {
      entry.failed = true;
      entry.failureText = request.failure()?.errorText ?? null;
    }
  });

  page.on('console', message => {
    if (message.type() !== 'error' && message.type() !== 'warning') return;
    state.consoleErrors++;
    if (state.errorSamples.length < MAX_ERROR_SAMPLES) state.errorSamples.push(message.text().slice(0, 300));
  });

  page.on('pageerror', error => {
    state.pageErrors++;
    if (state.errorSamples.length < MAX_ERROR_SAMPLES) state.errorSamples.push(String(error.message ?? error).slice(0, 300));
  });
}

async function readTimings(page) {
  try {
    return await page.evaluate(() => {
      const [nav] = performance.getEntriesByType('navigation');
      if (!nav) return { ttfbMs: null, domReadyMs: null, loadMs: null };
      return {
        ttfbMs: Math.round(nav.responseStart),
        domReadyMs: Math.round(nav.domContentLoadedEventEnd),
        loadMs: Math.round(nav.loadEventEnd || nav.domComplete),
      };
    });
  } catch (err) {
    logger.debug({ err: err.message }, 'navigation timing unavailable');
    return { ttfbMs: null, domReadyMs: null, loadMs: null };
  }
}

/** Walks `redirectedFrom()` back to the first request in the chain. */
function redirectChainFrom(response) {
  const chain = [];
  let request = response?.request();
  while (request) {
    const previous = request.redirectedFrom();
    if (!previous) break;
    chain.unshift({ from: previous.url(), to: request.url(), status: previous.response()?.status() ?? null });
    request = previous;
  }
  return chain;
}

async function screenshotPath(scanId, url) {
  const dir = resolvePath(getConfig().paths.dataDir, 'screenshots', String(scanId));
  await mkdir(dir, { recursive: true });
  return path.join(dir, `${shortHash(url)}.png`);
}

/**
 * Stage 1. Renders as Googlebot Smartphone with full JS, capturing every
 * subresource request so stage 4 can test each one against robots.txt.
 *
 * `networkidle` never settles on pages that poll or hold a websocket open, so a
 * timeout falls back to `domcontentloaded` plus a settle delay and flags
 * RENDER_TIMEOUT — the page is still scored, just with the caveat recorded.
 */
export async function renderPage(url, { scanId = 0, signal = null, config = getConfig() } = {}) {
  const state = { resources: new Map(), redirects: [], consoleErrors: 0, pageErrors: 0, errorSamples: [] };
  const startedAt = performance.now();

  try {
    return await withPage(async page => {
      attachListeners(page, state);

      let response = null;
      let fallbackUsed = false;
      // Timed from here, not from renderPage's entry: waiting for a free browser
      // page is this tool's queue, and the settle delay below is ours too. Both
      // used to count, so a 54 ms local page was reported as an 8 s render.
      const navigationStartedAt = performance.now();

      try {
        response = await page.goto(url, { waitUntil: 'networkidle', timeout: config.engine.renderTimeoutMs });
      } catch (err) {
        if (!/timeout/i.test(err.message ?? '')) throw err;
        fallbackUsed = true;
        logger.debug({ url }, 'networkidle timed out — falling back to domcontentloaded');
        response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: config.engine.renderTimeoutMs });
      }

      const navigationMs = Math.round(performance.now() - navigationStartedAt);
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { code: 'ABORT_ERR' });
      await sleep(fallbackUsed ? config.engine.settleMs * 2 : config.engine.settleMs);

      const html = await page.content();
      const timings = await readTimings(page);

      let screenshot = null;
      if (config.capture.screenshots) {
        try {
          screenshot = await screenshotPath(scanId, url);
          await page.screenshot({ path: screenshot, fullPage: false });
        } catch (err) {
          logger.warn({ url, err: err.message }, 'screenshot failed');
          screenshot = null;
        }
      }

      const chain = redirectChainFrom(response);
      return {
        ok: true,
        completed: true,
        fallbackUsed,
        finalUrl: page.url(),
        status: response?.status() ?? null,
        html,
        redirectChain: chain,
        hops: chain.length,
        timing: { ...timings, navigationMs, totalMs: Math.round(performance.now() - startedAt) },
        consoleErrors: state.consoleErrors,
        pageErrors: state.pageErrors,
        errorSamples: state.errorSamples,
        resourceLog: [...state.resources.values()],
        screenshotPath: screenshot,
        timeoutMs: config.engine.renderTimeoutMs,
        error: null,
      };
    });
  } catch (err) {
    const code = err.code === 'ABORT_ERR' ? ERROR_CODES.ABORTED : classifyError(err);
    logger.warn({ url, code, err: err.message }, 'render failed');
    return {
      ok: false,
      completed: false,
      fallbackUsed: false,
      finalUrl: url,
      status: null,
      html: '',
      redirectChain: [],
      hops: 0,
      timing: { ttfbMs: null, domReadyMs: null, loadMs: null, totalMs: Math.round(performance.now() - startedAt) },
      consoleErrors: state.consoleErrors,
      pageErrors: state.pageErrors,
      errorSamples: state.errorSamples,
      resourceLog: [...state.resources.values()],
      screenshotPath: null,
      timeoutMs: config.engine.renderTimeoutMs,
      error: { code, message: err.message },
    };
  }
}
