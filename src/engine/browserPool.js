import { chromium } from 'playwright';
import { getConfig } from '../config.js';
import { getProfile } from '../bots/registry.js';
import { logger } from '../util/logger.js';

/**
 * One browser, N contexts. A browser per URL looks simpler and exhausts memory
 * at roughly 50 URLs — this is the single biggest performance mistake available
 * in this codebase, so the pool is the only way to get a page.
 */
let browser = null;
let launchPromise = null;
let entries = [];
let nextId = 1;
let shuttingDown = false;
const waiters = [];

/** Stage 1 always renders as Googlebot Smartphone so the raw/rendered diff isolates JS, not UA. */
function contextOptions() {
  const profile = getProfile('googlebot-smartphone');
  return {
    userAgent: profile.uaString,
    viewport: { width: 412, height: 892 },
    deviceScaleFactor: 2.625,
    isMobile: true,
    hasTouch: true,
    javaScriptEnabled: true,
    bypassCSP: false,
    serviceWorkers: 'block',
  };
}

async function launchBrowser() {
  if (browser?.isConnected()) return browser;
  if (launchPromise) return launchPromise;
  launchPromise = chromium
    .launch({
      headless: true,
      args: ['--disable-dev-shm-usage', '--disable-gpu', '--no-sandbox'],
    })
    .then(instance => {
      browser = instance;
      instance.on('disconnected', () => {
        if (!shuttingDown) logger.warn({}, 'browser disconnected — pool will relaunch on next acquire');
        browser = null;
        entries = [];
        launchPromise = null;
      });
      logger.info({ version: instance.version() }, 'chromium launched');
      return instance;
    })
    .catch(err => {
      launchPromise = null;
      throw err;
    });
  return launchPromise;
}

async function createEntry() {
  const instance = await launchBrowser();
  const context = await instance.newContext(contextOptions());
  return { id: nextId++, context, pagesServed: 0, busy: true };
}

async function disposeEntry(entry) {
  try {
    await entry.context.close();
  } catch (err) {
    logger.debug({ id: entry.id, err: err.message }, 'context close failed');
  }
}

function handOff(entry) {
  const waiter = waiters.shift();
  if (waiter) {
    entry.busy = true;
    waiter(entry);
    return true;
  }
  entry.busy = false;
  return false;
}

export async function acquireContext() {
  if (shuttingDown) throw new Error('browser pool is shutting down');
  const max = getConfig().engine.renderConcurrency;

  const idle = entries.find(e => !e.busy);
  if (idle) {
    idle.busy = true;
    return idle;
  }
  if (entries.length < max) {
    const entry = await createEntry();
    entries.push(entry);
    return entry;
  }
  return new Promise(resolve => waiters.push(resolve));
}

/**
 * Contexts are recycled every `contextRecycleAfter` pages to bound memory, and
 * replaced outright when the caller reports a crash.
 */
export async function releaseContext(entry, { crashed = false } = {}) {
  const { contextRecycleAfter } = getConfig().engine;
  entry.pagesServed++;

  const needsReplacement = crashed || entry.pagesServed >= contextRecycleAfter || !browser?.isConnected();
  if (!needsReplacement) {
    handOff(entry);
    return;
  }

  await disposeEntry(entry);
  entries = entries.filter(e => e !== entry);
  if (shuttingDown) return;

  try {
    const replacement = await createEntry();
    entries.push(replacement);
    logger.debug({ retired: entry.id, created: replacement.id, crashed }, 'context recycled');
    if (!handOff(replacement)) replacement.busy = false;
  } catch (err) {
    logger.error({ err: err.message }, 'could not create replacement context');
    const waiter = waiters.shift();
    if (waiter) waiter(null);
  }
}

/** Runs `fn(page, entry)` on a pooled context and always returns the context. */
export async function withPage(fn) {
  const entry = await acquireContext();
  if (!entry) throw new Error('no browser context available');
  let page = null;
  let crashed = false;
  try {
    page = await entry.context.newPage();
    return await fn(page, entry);
  } catch (err) {
    crashed = /Target (page|browser).*closed|crash|Protocol error/i.test(err.message ?? '');
    throw err;
  } finally {
    if (page) {
      await page.close().catch(() => {
        crashed = true;
      });
    }
    await releaseContext(entry, { crashed });
  }
}

/**
 * A one-off context outside the render pool. The pooled contexts emulate a
 * Googlebot Smartphone viewport, which is right for measuring a page and wrong
 * for printing a report.
 */
export async function withTempContext(options, fn) {
  const instance = await launchBrowser();
  const context = await instance.newContext(options);
  try {
    return await fn(context);
  } finally {
    await context.close().catch(err => logger.debug({ err: err.message }, 'temp context close failed'));
  }
}

export function browserStatus() {
  return {
    ready: !!browser?.isConnected(),
    contexts: entries.length,
    busy: entries.filter(e => e.busy).length,
  };
}

export async function closePool() {
  shuttingDown = true;
  waiters.length = 0;
  await Promise.all(entries.map(disposeEntry));
  entries = [];
  if (browser?.isConnected()) {
    await browser.close().catch(err => logger.warn({ err: err.message }, 'browser close failed'));
  }
  browser = null;
  launchPromise = null;
  shuttingDown = false;
}
