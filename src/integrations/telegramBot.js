import { getConfig } from '../config.js';
import { logger } from '../util/logger.js';
import { getMe, getUpdates, sendMessage, sendReport, escapeHtml, redactToken } from './telegram.js';
import { buildScanPost } from './telegramReport.js';
import { prepareScan, ScanSetupError } from '../engine/scanSetup.js';
import { runScanToCompletion, activeScanIds } from '../engine/runner.js';
import { listScans } from '../db/queries/scans.js';
import { discoverSitemaps } from '../engine/sitemap.js';
import { createRobotsCache } from '../engine/robots.js';
import { createRateLimiter } from '../engine/rateLimiter.js';
import { parseUrl } from '../util/url.js';

/**
 * Runs the site audit from a Telegram group.
 *
 * Two rules shape this file.
 *
 * **Only allowlisted chats may start a scan.** A bot added to a group receives
 * commands from everyone in it, and `/scan` makes this machine crawl a site.
 * Without an allowlist, anyone who is added to the group — or who adds the bot
 * to a group of their own — could point tens of thousands of requests at a host
 * they do not own. `telegram.allowedChatIds` is the gate, and it is not
 * optional.
 *
 * **The ownership acknowledgement still applies.** Running from Telegram does
 * not waive it; configuring an allowed chat is the acknowledgement, and the
 * help text says so.
 */

const HELP = [
  '<b>Rillex Bot Vision</b>',
  '',
  '/scan &lt;url&gt; — crawl a site and post the fix list here',
  '/scan &lt;url&gt; deep — all 38 bots per URL, slower',
  '/sitemap &lt;url&gt; — crawl everything in the site\'s sitemap',
  '/last — re-post the most recent finished scan',
  '/status — what is running right now',
  '/help — this message',
  '',
  '<i>Only scan sites you own or have permission to test. A deep scan of 1,000 URLs sends around 38,000 requests.</i>',
].join('\n');

function settings(config = getConfig()) {
  return config.telegram ?? {};
}

/** Chats allowed to start work. Read fresh each time so edits take effect live. */
function isAllowed(chatId, config) {
  const allowed = settings(config).allowedChatIds ?? [];
  return allowed.map(String).includes(String(chatId));
}

function parseCommand(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed.startsWith('/')) return null;
  // Group commands arrive as /scan@YourBot — strip the mention.
  const [rawCommand, ...args] = trimmed.split(/\s+/);
  return { command: rawCommand.split('@')[0].toLowerCase(), args };
}

/**
 * `example.com` is the normal way someone types a site into a chat, so a bare
 * host gets https:// prepended. Anything that already carries a scheme keeps it
 * and is then accepted or rejected on its merits — prepending to `file:///etc/passwd`
 * produced `https://file///etc/passwd`, a URL that parses cleanly and means nothing.
 */
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function normaliseUrl(value) {
  const input = String(value ?? '').trim();
  if (!input) return null;

  const candidate = HAS_SCHEME.test(input) ? input : `https://${input}`;
  try {
    const url = new URL(candidate);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Posts a scan's summary and attaches the fix document. Shared by the command
 * handler and by the on-completion hook, so both produce identical output.
 */
export async function postScan(scanId, { config = getConfig(), chatId = null, threadId = null } = {}) {
  const telegram = settings(config);
  const target = chatId ?? telegram.chatId;
  if (!telegram.botToken || !target) {
    return { ok: false, error: { code: 'NOT_CONFIGURED', message: 'no bot token or chat id configured' } };
  }

  const post = buildScanPost(scanId, { origin: `http://localhost:${config.server.port}` });
  if (!post) return { ok: false, error: { code: 'NO_SCAN', message: `no scan ${scanId}` } };

  const sent = await sendReport(telegram.botToken, target, {
    summary: post.summary,
    filename: post.filename,
    document: post.document,
    threadId: threadId ?? telegram.threadId ?? null,
  });

  if (sent.ok) logger.info({ scanId, chatId: target, tasks: post.taskCount }, 'scan posted to telegram');
  else logger.warn({ scanId, code: sent.error.code }, 'telegram post failed');
  return sent.ok ? { ok: true } : { ok: false, error: { code: sent.error.code, message: sent.error.message } };
}

async function runAndPost({ urls, name, mode, token, chatId, threadId, config }) {
  let scan;
  try {
    ({ scan } = prepareScan({ name, mode, ownershipAck: true, urls }));
  } catch (err) {
    if (err instanceof ScanSetupError) {
      await sendMessage(token, chatId, `Could not start: ${escapeHtml(err.message)}`, { threadId });
      return;
    }
    throw err;
  }

  await sendMessage(
    token, chatId,
    `Started <b>${escapeHtml(name)}</b> — ${scan.urlTotal} URLs, ${mode} mode.\nI will post the results here when it finishes.`,
    { threadId },
  );

  try {
    await runScanToCompletion(scan.id);
  } catch (err) {
    logger.error({ scanId: scan.id, err: err.message }, 'telegram-triggered scan failed');
    await sendMessage(token, chatId, `The scan failed: ${escapeHtml(err.message)}`, { threadId });
    return;
  }
  await postScan(scan.id, { config, chatId, threadId });
}

/** Same path the New Scan screen uses, so both find the same URL set. */
async function discoverSitemap(url, config) {
  const origin = parseUrl(url).origin;
  const limiter = createRateLimiter({ perDomainRps: config.engine.perDomainRps });
  const robots = await createRobotsCache({ limiter, config }).get(origin);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.sitemap.discoverTimeoutMs);
  try {
    const result = await discoverSitemaps({ origin, robots, limiter, signal: controller.signal, config });
    return result.urls ?? [];
  } finally {
    clearTimeout(timeout);
  }
}

async function handleScan(args, { token, chatId, threadId, config, sitemap = false }) {
  const url = normaliseUrl(args[0]);
  if (!url) {
    await sendMessage(token, chatId, 'Give me a URL — for example <code>/scan example.com</code>', { threadId });
    return;
  }

  const mode = ['quick', 'standard', 'deep'].includes(args[1]) ? args[1] : 'standard';
  let urls = [url];
  let name = new URL(url).hostname;

  if (sitemap) {
    await sendMessage(token, chatId, `Reading the sitemap for ${escapeHtml(name)}…`, { threadId });
    try {
      const found = await discoverSitemap(url, config);
      if (!found.length) {
        await sendMessage(token, chatId, 'No sitemap URLs found. Try <code>/scan</code> with a single page instead.', { threadId });
        return;
      }
      urls = found;
      name = `${name} sitemap`;
    } catch (err) {
      await sendMessage(token, chatId, `Could not read the sitemap: ${escapeHtml(err.message)}`, { threadId });
      return;
    }
  }

  await runAndPost({ urls, name, mode, token, chatId, threadId, config });
}

async function handleCommand({ command, args }, { token, chatId, threadId, config }) {
  if (command === '/help' || command === '/start') {
    await sendMessage(token, chatId, HELP, { threadId });
    return;
  }

  if (command === '/chatid') {
    // The one command that works from an unapproved chat — you cannot allowlist
    // a chat without first knowing its id, and it starts no work.
    await sendMessage(token, chatId, `This chat's id is <code>${chatId}</code>`, { threadId });
    return;
  }

  if (!isAllowed(chatId, config)) {
    await sendMessage(
      token, chatId,
      'This chat is not allowed to start scans.\n\n'
      + `Add <code>${chatId}</code> to <code>telegram.allowedChatIds</code> in the tool\'s settings, then try again.`,
      { threadId },
    );
    logger.warn({ chatId, command }, 'telegram command from a chat that is not allowlisted');
    return;
  }

  if (command === '/status') {
    const running = activeScanIds();
    await sendMessage(
      token, chatId,
      running.length ? `Running now: ${running.map(id => `#${id}`).join(', ')}` : 'Nothing is running.',
      { threadId },
    );
    return;
  }

  if (command === '/last') {
    const [latest] = listScans({ status: 'completed', limit: 1 }).items;
    if (!latest) {
      await sendMessage(token, chatId, 'No finished scans yet.', { threadId });
      return;
    }
    await postScan(latest.id, { config, chatId, threadId });
    return;
  }

  if (command === '/scan') return handleScan(args, { token, chatId, threadId, config });
  if (command === '/sitemap') return handleScan(args, { token, chatId, threadId, config, sitemap: true });

  await sendMessage(token, chatId, 'Unknown command. Try /help', { threadId });
}

/**
 * The polling loop. Returns a handle with `stop()`; it resolves once the loop
 * has actually exited, so a caller can shut down cleanly.
 */
export async function startTelegramBot({ config = getConfig(), signal = null } = {}) {
  const telegram = settings(config);
  if (!telegram.botToken) throw new Error('telegram.botToken is not set');

  const identity = await getMe(telegram.botToken);
  if (!identity.ok) throw new Error(`telegram rejected the token: ${identity.error.message}`);

  const controller = new AbortController();
  signal?.addEventListener('abort', () => controller.abort(), { once: true });

  let offset = 0;
  let backoffMs = 1000;

  const loop = (async () => {
    logger.info({ bot: identity.result.username, allowedChats: (telegram.allowedChatIds ?? []).length }, 'telegram bot listening');

    while (!controller.signal.aborted) {
      const updates = await getUpdates(telegram.botToken, { offset, signal: controller.signal });

      if (!updates.ok) {
        if (controller.signal.aborted) break;
        // Back off rather than hammering a service that is already unhappy.
        const wait = updates.error.details?.retryAfter ? updates.error.details.retryAfter * 1000 : backoffMs;
        logger.warn({ code: updates.error.code, waitMs: wait }, 'telegram poll failed, backing off');
        await sleep(wait, controller.signal);
        backoffMs = Math.min(backoffMs * 2, 60000);
        continue;
      }
      backoffMs = 1000;

      for (const update of updates.result) {
        offset = update.update_id + 1;
        const message = update.message;
        const parsed = parseCommand(message?.text);
        if (!parsed) continue;

        const current = getConfig();
        try {
          await handleCommand(parsed, {
            token: telegram.botToken,
            chatId: message.chat.id,
            threadId: message.message_thread_id ?? null,
            config: current,
          });
        } catch (err) {
          // One bad command must never take the loop down.
          logger.error({ command: parsed.command, err: redactToken(err.message) }, 'telegram command failed');
          await sendMessage(telegram.botToken, message.chat.id, 'That did not work. Check the tool\'s logs.', {
            threadId: message.message_thread_id ?? null,
          });
        }
      }
    }
    logger.info({}, 'telegram bot stopped');
  })();

  return {
    username: identity.result.username,
    stop: async () => {
      controller.abort();
      await loop;
    },
    done: loop,
  };
}

function sleep(ms, signal) {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

export { HELP, parseCommand, normaliseUrl, isAllowed };
