import PQueue from 'p-queue';
import { setTimeout as sleep } from 'node:timers/promises';
import { createRateLimiter } from './rateLimiter.js';
import { createRobotsCache, evaluateForBot } from './robots.js';
import { createResourceAuditor } from './resourceAudit.js';
import { discoverSitemaps } from './sitemap.js';
import { connectionFacts } from './connection.js';
import { rawFetch } from './rawFetch.js';
import { renderPage } from './render.js';
import { extractFacts } from './extract.js';
import { computeParity } from './parity.js';
import { probeBots } from './botProbe.js';
import { buildFacts, factsToResultRow } from './facts.js';
import { finalizeScan } from './summary.js';
import { verifyScan } from './verify.js';
import { captureArtifacts } from './artifacts.js';
import { score } from '../scoring/scorer.js';
import { bodyHash } from '../util/hash.js';
import { originOf } from '../util/url.js';
import { getConfig, mergeConfig } from '../config.js';
import { logger } from '../util/logger.js';
import { botsByKeys } from '../db/queries/bots.js';
import { checkpointUrl } from '../db/queries/results.js';
import { insertLinks, insertExternalLinks } from '../db/queries/links.js';
import { checkExternalLinks } from './externalLinks.js';
import { createSpider } from './spider.js';
import { checkLlmsTxt } from './llmsTxt.js';
import * as scanQueries from '../db/queries/scans.js';
import * as urlQueries from '../db/queries/urls.js';

const STAGES = ['robots', 'render', 'fetch', 'parity', 'resources', 'bots'];

/** Evenly spaced picks, so the deep-bot sample covers the whole URL list rather than its head. */
export function stratifiedSample(items, size) {
  if (items.length <= size) return new Set(items);
  const step = items.length / size;
  const picked = new Set();
  for (let i = 0; i < size; i++) picked.add(items[Math.floor(i * step)]);
  return picked;
}

export function createOrchestrator({ scanId, emit = () => {} }) {
  const scan = scanQueries.getScan(scanId);
  if (!scan) throw new Error(`scan ${scanId} not found`);

  const config = mergeConfig(getConfig(), scan.configJson ?? {});
  const controller = new AbortController();
  const limiter = createRateLimiter({ perDomainRps: config.engine.perDomainRps });
  const robotsCache = createRobotsCache({ limiter, signal: controller.signal, config });
  const auditor = createResourceAuditor({ robotsCache, limiter, signal: controller.signal, config });

  const allBots = botsByKeys(scan.botKeys).filter(bot => bot.enabled);
  const coreBots = allBots.filter(bot => bot.isCore || bot.tier === 'control');
  const botsByKeyMap = new Map(allBots.map(bot => [bot.key, bot]));
  const shouldRender = scan.mode !== 'quick';

  const sitemapMembers = new Map();
  const domainPrep = new Map();

  const state = { paused: false, cancelled: false, active: 0, done: 0, failed: 0, startedAt: null };

  // Link-following crawl: scope, robots.txt and depth live in spider.js.
  const spider = createSpider({ scanId, config, robotsCache });
  let discovered = [];


  function event(payload) {
    emit(payload);
  }

  /**
   * Memoises the in-flight promise, not a "done" flag. With six URLs starting at
   * once, a flag lets five of them continue before the sitemap has been
   * discovered — and every one of those is then reported as not in the sitemap.
   */
  function prepareDomain(domain, sampleUrl) {
    if (!domainPrep.has(domain)) domainPrep.set(domain, prepareDomainOnce(domain, sampleUrl));
    return domainPrep.get(domain);
  }

  async function prepareDomainOnce(domain, sampleUrl) {
    const origin = originOf(sampleUrl);
    const robots = await robotsCache.get(origin);
    const tokens = [...new Set(allBots.map(bot => bot.robotsToken))];
    const crawlDelays = robotsCache.applyCrawlDelays(origin, robots, tokens);

    const [sitemap, connection] = await Promise.all([
      discoverSitemaps({ origin, robots, limiter, signal: controller.signal, config }).catch(err => {
        logger.warn({ origin, err: err.message }, 'sitemap discovery failed');
        return { sitemaps: [], urls: [], count: 0, warnings: [err.message] };
      }),
      connectionFacts(origin).catch(err => {
        logger.warn({ origin, err: err.message }, 'connection probe failed');
        return null;
      }),
    ]);

    sitemapMembers.set(domain, { available: sitemap.count > 0, urls: new Set(sitemap.urls) });

    urlQueries.upsertDomainFacts(scanId, domain, {
      robotsExists: robots.exists,
      robotsStatus: robots.status,
      robotsBody: robots.body?.slice(0, 100000) ?? null,
      robotsBytes: robots.body?.length ?? 0,
      sitemapUrls: sitemap.sitemaps,
      sitemapUrlCount: sitemap.count,
      crawlDelays,
      ipAddress: connection?.ip ?? null,
      dnsMs: connection?.dnsMs ?? null,
      tlsVersion: connection?.tlsVersion ?? null,
      tlsIssuer: connection?.tlsIssuer ?? null,
      tlsExpiresAt: connection?.tlsExpiresAt ?? null,
      httpVersion: connection?.httpVersion ?? null,
      serverHeader: null,
      compression: null,
    });

    // One request per domain, after the row exists. rawFetch never throws, so a
    // missing or unreachable llms.txt is just a recorded result.
    const llms = config.llmsTxt?.enabled
      ? await checkLlmsTxt(origin, { limiter, signal: controller.signal, config })
      : null;
    if (llms) urlQueries.setDomainLlmsTxt(scanId, domain, llms);

    event({
      type: 'scan:log',
      level: 'info',
      stage: 'robots',
      message: `${domain}: robots.txt ${robots.exists ? 'found' : 'missing'}, ${sitemap.count} sitemap URLs${llms ? `, llms.txt ${llms.present ? 'found' : 'missing'}` : ''}`,
      data: { domain, robotsExists: robots.exists, sitemapUrls: sitemap.count, warnings: sitemap.warnings },
    });
    return connection;
  }

  async function processUrl(row, deepBotSample) {
    const { id: urlId, url, normalized_url: normalizedUrl, domain } = row;
    const startedAt = performance.now();
    const stage = name => event({ type: 'url:stage', urlId, url, stage: name, stageIndex: STAGES.indexOf(name), stageTotal: STAGES.length });

    stage('robots');
    const connection = await prepareDomain(domain, normalizedUrl);
    const robots = await robotsCache.get(normalizedUrl);
    const robotsResult = evaluateForBot(robots, normalizedUrl, { robotsToken: 'Googlebot', fallbackTokens: [] });

    let renderResult = null;
    if (shouldRender) {
      stage('render');
      renderResult = await renderPage(normalizedUrl, { scanId, signal: controller.signal, config });
    }

    stage('fetch');
    const rawResult = await rawFetch(normalizedUrl, {
      userAgent: botsByKeyMap.get('googlebot-smartphone')?.uaString ?? allBots[0]?.uaString,
      limiter,
      signal: controller.signal,
      timeoutMs: config.engine.fetchTimeoutMs,
      maxBodyBytes: config.engine.maxBodyBytes,
    });

    const includeSubdomains = config.crawl.sameOriginOnly === false;
    const rawFactsOut = extractFacts(rawResult.body, { baseUrl: rawResult.finalUrl ?? normalizedUrl, includeSubdomains });
    const renderedFacts = renderResult?.ok
      ? extractFacts(renderResult.html, { baseUrl: renderResult.finalUrl ?? normalizedUrl, includeSubdomains })
      : null;

    stage('parity');
    const parity = computeParity({ raw: rawFactsOut, rendered: renderedFacts, rawTruncated: rawResult.truncated, config });

    stage('resources');
    const resources = renderResult?.ok ? await auditor.audit(renderResult.resourceLog, normalizedUrl) : [];

    if (state.cancelled) return null;

    stage('bots');
    const botSet = scan.mode === 'deep' || deepBotSample.has(urlId) ? allBots : coreBots;
    const botResults = await probeBots({
      url: normalizedUrl,
      bots: botSet,
      robots,
      parityVerdict: parity?.verdict ?? null,
      limiter,
      signal: controller.signal,
      config,
    });

    const membership = sitemapMembers.get(domain) ?? { available: false, urls: new Set() };
    const facts = buildFacts({
      url: normalizedUrl,
      rawResult,
      rawFacts: rawFactsOut,
      renderResult,
      renderedFacts,
      parity,
      robotsResult,
      resources,
      botResults,
      botsByKey: botsByKeyMap,
      sitemap: { available: membership.available, member: membership.urls.has(normalizedUrl) },
      connection,
      config,
    });

    // Cancelling aborts the in-flight fetches, so every bot probe still running
    // comes back as an error. Checkpointing that would record "38 bots errored"
    // for a URL we simply stopped working on, and drag the scan average down
    // with it. Leave the row untouched — skipRemaining marks it `skipped`, which
    // is deliberately outside probedCount.
    if (state.cancelled) {
      logger.debug({ url: normalizedUrl }, 'discarding partial result for a cancelled scan');
      return null;
    }

    const scored = score(facts, { config });
    const artifacts = await captureArtifacts({
      scanId, url: normalizedUrl, rawHtml: rawResult.body, renderedHtml: renderResult?.html, config,
    });

    // Links present in raw HTML are the ones AI crawlers can follow; links that
    // appear only after rendering exist for Googlebot alone. The graph needs both,
    // labelled.
    const rawLinks = rawFactsOut.links?.internal ?? [];
    const rawTargets = new Set(rawLinks.map(link => link.url));
    const allLinks = [
      ...rawLinks.map(link => ({ ...link, inRaw: true })),
      ...(renderedFacts?.links?.internal ?? [])
        .filter(link => !rawTargets.has(link.url))
        .map(link => ({ ...link, inRaw: false })),
    ];
    insertLinks(scanId, urlId, allLinks);
    // Outbound links are recorded but not fetched here — they are checked once
    // per distinct URL after the crawl, not once per page that links to them.
    insertExternalLinks(scanId, urlId, rawFactsOut.links?.external ?? []);
    discovered = discovered.concat(await spider.discover(urlId, allLinks));

    // Hashed from readable text, not raw HTML: a client-rendered site ships the
    // same shell on every page, so hashing the markup would report every URL as
    // a duplicate of every other. Pages with no text are left unhashed rather
    // than being grouped together as identical.
    const contentSource = renderedFacts?.wordCount ? renderedFacts.text : rawFactsOut.text;
    const contentWords = renderedFacts?.wordCount ?? rawFactsOut.wordCount;

    checkpointUrl({
      scanId,
      urlId,
      resultRow: factsToResultRow(facts, scored, {
        bodyHash: contentWords > 0 ? bodyHash(contentSource) : null,
        screenshotPath: renderResult?.screenshotPath ?? null,
        ...artifacts,
      }),
      categories: scored.categories,
      botResults,
      problems: scored.problems,
      resources,
      state: 'done',
    });

    state.done++;
    event({
      type: 'url:done',
      urlId,
      url,
      score: scored.score,
      grade: scored.grade,
      topProblem: scored.problems[0]?.code ?? null,
      elapsedMs: Math.round(performance.now() - startedAt),
    });
    return scored;
  }

  async function processWithRetry(row, deepBotSample) {
    const attempts = config.engine.retries + 1;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (state.cancelled) return;
      urlQueries.bumpAttempts(row.id);
      try {
        await processUrl(row, deepBotSample);
        return;
      } catch (err) {
        const last = attempt === attempts;
        logger.warn({ url: row.url, attempt, err: err.message }, last ? 'url failed' : 'url attempt failed, retrying');
        if (!last) {
          await sleep(config.engine.retryBackoffMs * 2 ** (attempt - 1));
          continue;
        }
        state.failed++;
        urlQueries.setUrlState(row.id, 'failed');
        scanQueries.incrementFailed(scanId);
        event({ type: 'url:failed', urlId: row.id, url: row.url, error: err.code ?? 'URL_FAILED', attempts: attempt });
      }
    }
  }

  async function run() {
    state.startedAt = Date.now();
    // A crash leaves rows mid-flight; resume puts them back in the queue so no
    // URL is lost and none is scored twice.
    const requeued = urlQueries.requeueRunning(scanId);
    if (requeued) logger.info({ scanId, requeued }, 'requeued in-flight URLs from a previous run');

    const pending = urlQueries.queuedUrls(scanId);
    const allIds = urlQueries.allUrls(scanId).map(row => row.id);
    const deepBotSample =
      scan.mode === 'standard' ? stratifiedSample(allIds, config.engine.sampleSize) : new Set();

    scanQueries.setScanStatus(scanId, 'running', { startedAt: new Date().toISOString() });
    event({
      type: 'scan:started',
      scanId,
      urlTotal: scanQueries.scanProgress(scanId).total,
      botCount: allBots.length,
      mode: scan.mode,
      startedAt: new Date().toISOString(),
    });

    const queue = new PQueue({ concurrency: shouldRender ? config.engine.renderConcurrency : config.engine.fetchConcurrency });

    const enqueue = row => queue.add(async () => {
      while (state.paused && !state.cancelled) await sleep(200);
      if (state.cancelled) return;
      state.active++;
      try {
        await processWithRetry(row, deepBotSample);
      } finally {
        state.active--;
        // Anything this URL discovered goes on the queue now. p-queue stays busy
        // while work is still being added, so onIdle() waits for the whole crawl
        // rather than just the seed list.
        if (discovered.length) {
          const batch = discovered;
          discovered = [];
          scanQueries.setUrlTotal(scanId, urlQueries.countUrls(scanId));
          for (const next of batch) {
            // The standard-mode 38-bot sample was drawn from the seeds alone, so
            // a crawl seeded with one URL probed every page it found with only
            // the core bots. Discovered pages top the sample up, shallowest first.
            if (scan.mode === 'standard' && deepBotSample.size < config.engine.sampleSize) deepBotSample.add(next.id);
            enqueue(next);
          }
        }
        emitProgress();
      }
    });

    spider.init();
    for (const row of pending) enqueue(row);

    await queue.onIdle();
    // Progress is throttled, so the last increment is usually swallowed. Without
    // a forced emit the UI sits at "999 / 1000" after the scan has finished.
    emitProgress(true);

    const crawl = spider.stats();
    if (crawl.followLinks) {
      const reasons = Object.entries(crawl.skipped).map(([reason, n]) => `${n} ${reason}`).join(', ');
      event({
        type: 'scan:log',
        level: 'info',
        stage: 'crawl',
        message: `link following found ${crawl.discovered} URLs${reasons ? `; not followed: ${reasons}` : ''}`,
        data: crawl,
      });
    }

    // Outbound links, after the crawl: the same external URL is typically linked
    // from hundreds of pages, and checking it once is the entire point.
    if (!state.cancelled && config.externalLinks?.enabled !== false) {
      event({ type: 'scan:log', level: 'info', stage: 'external', message: 'checking outbound links' });
      try {
        const external = await checkExternalLinks(scanId, { config, signal: controller.signal });
        event({
          type: 'scan:log',
          level: external.broken ? 'warn' : 'info',
          stage: 'external',
          message: external.skipped
            ? `${external.checked} outbound links checked, ${external.broken} broken `
              + `(${external.skipped} not checked — per-scan cap reached)`
            : `${external.checked} outbound links checked, ${external.broken} broken`,
          data: external,
        });
      } catch (err) {
        // A third-party host being unreachable must never fail the user's scan.
        logger.warn({ scanId, err: err.message }, 'external link check failed');
        event({ type: 'scan:log', level: 'warn', stage: 'external', message: 'outbound link check could not complete' });
      }
    }

    const finishedAt = new Date().toISOString();
    const timing = {
      startedAt: new Date(state.startedAt).toISOString(),
      finishedAt,
      durationMs: Date.now() - state.startedAt,
    };

    if (state.cancelled) {
      urlQueries.skipRemaining(scanId);
      // A cancelled scan still has every completed URL scored. Skipping the
      // rollup would leave summary_json null and show the user an empty
      // dashboard for work that was actually done.
      const partial = state.done > 0 ? finalizeScan(scanId, { config, timing, crawl }) : null;
      scanQueries.setScanStatus(scanId, 'cancelled', { finishedAt });
      event({ type: 'scan:cancelled', scanId, done: state.done, summary: partial });
      return;
    }

    // Re-verify the highest-severity findings with fresh requests before the
    // scan is presented as finished. One unlucky observation must not become a
    // confident claim.
    if (config.verify?.enabled) {
      event({ type: 'scan:log', level: 'info', stage: 'verify', message: 'verifying high-severity findings' });
      try {
        const verified = await verifyScan(scanId, {
          config,
          robotsCache,
          signal: controller.signal,
          onProgress: ({ done, total }) => {
            if (done % 25 === 0 || done === total) {
              event({ type: 'scan:log', level: 'info', stage: 'verify', message: `verified ${done} of ${total} findings` });
            }
          },
        });
        event({
          type: 'scan:log',
          level: verified.notReproduced ? 'warn' : 'info',
          stage: 'verify',
          message: `verification: ${verified.confirmed} confirmed, ${verified.flaky} intermittent, `
            + `${verified.notReproduced} did not reproduce`,
          data: verified,
        });
      } catch (err) {
        logger.warn({ scanId, err: err.message }, 'verification pass failed');
      }
    }

    const summary = finalizeScan(scanId, { config, timing, crawl });
    scanQueries.setScanStatus(scanId, 'completed', { finishedAt });
    event({
      type: 'scan:finished',
      scanId,
      avgScore: summary.avgScore,
      durationMs: Date.now() - state.startedAt,
      summary,
    });

    // After the scan is marked complete, deliberately. Posting is an outbound
    // call to a third party, and a Telegram outage must never leave a finished
    // scan looking unfinished.
    await postToTelegram(scanId, config, event);
  }

  /** Opt-in, and off unless a token and a chat id are both configured. */
  async function postToTelegram(id, cfg, emit) {
    const telegram = cfg.telegram ?? {};
    if (!telegram.enabled || telegram.postOnComplete === false) return;
    if (!telegram.botToken || !telegram.chatId) return;
    if (state.done < (telegram.minUrlsToPost ?? 1)) return;

    try {
      const { postScan } = await import('../integrations/telegramBot.js');
      const result = await postScan(id, { config: cfg });
      emit({
        type: 'scan:log',
        level: result.ok ? 'info' : 'warn',
        stage: 'telegram',
        message: result.ok ? 'results posted to Telegram' : `Telegram post failed: ${result.error.code}`,
      });
    } catch (err) {
      logger.warn({ scanId: id, err: err.message }, 'telegram post threw');
      emit({ type: 'scan:log', level: 'warn', stage: 'telegram', message: 'Telegram post failed' });
    }
  }

  let lastProgressAt = 0;
  function emitProgress(force = false) {
    const now = Date.now();
    if (!force && now - lastProgressAt < config.events.progressThrottleMs) return;
    lastProgressAt = now;
    const progress = scanQueries.scanProgress(scanId);
    const elapsedSec = (now - state.startedAt) / 1000;
    const rate = elapsedSec > 0 ? progress.done / elapsedSec : 0;
    const remaining = Math.max(0, progress.total - progress.done);
    event({
      type: 'scan:progress',
      done: progress.done,
      failed: progress.failed,
      total: progress.total,
      pct: progress.total ? Number(((progress.done / progress.total) * 100).toFixed(1)) : 0,
      rate: Number(rate.toFixed(3)),
      etaMs: rate > 0 ? Math.round((remaining / rate) * 1000) : null,
      activeUrls: state.active,
    });
  }

  return {
    scanId,
    async start() {
      try {
        await run();
      } catch (err) {
        logger.error({ scanId, err: err.message, stack: err.stack }, 'scan aborted');
        scanQueries.setScanStatus(scanId, 'failed', { finishedAt: new Date().toISOString(), error: err.message });
        event({ type: 'scan:error', scanId, error: err.code ?? 'SCAN_FAILED', fatal: true });
        throw err;
      }
    },
    pause() {
      state.paused = true;
      scanQueries.setScanStatus(scanId, 'paused');
      event({ type: 'scan:paused', scanId, done: state.done });
    },
    resume() {
      state.paused = false;
      scanQueries.setScanStatus(scanId, 'running');
      event({ type: 'scan:resumed', scanId });
    },
    cancel() {
      state.cancelled = true;
      state.paused = false;
      controller.abort();
    },
    status: () => ({ ...state, mode: scan.mode, bots: allBots.length }),
    stats: () => ({ rateLimiter: limiter.stats(), resources: auditor.size(), robotsOrigins: robotsCache.size() }),
  };
}
