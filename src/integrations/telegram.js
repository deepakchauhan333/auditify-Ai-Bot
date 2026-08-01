import { logger } from '../util/logger.js';

/**
 * Telegram Bot API client.
 *
 * No new dependency: the Bot API is plain HTTPS with JSON, and Node has `fetch`.
 *
 * Long polling is used rather than webhooks on purpose. A webhook would need
 * this machine to accept inbound connections from the internet, and the server
 * binds 127.0.0.1 only by design. Polling means every connection is outbound,
 * so the tool stays reachable from nowhere.
 *
 * Nothing here throws across the module boundary — a Telegram outage must not
 * fail a scan that has already produced results.
 */

const API = 'https://api.telegram.org';

/** Telegram's own limit. Anything longer has to go as a document. */
export const MAX_MESSAGE_CHARS = 4096;

export class TelegramError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'TelegramError';
    this.code = code;
    this.details = details;
  }
}

/**
 * A token in a log line is a token in a log file.
 *
 * No leading `\b`: the form that matters most is `.../bot<token>/getMe` inside a
 * URL, where the digits follow the letter `t` and there is no word boundary at
 * all. Anchoring on one meant redaction failed in exactly the place a token
 * actually appears.
 */
export function redactToken(text) {
  return String(text ?? '').replace(/\d{6,}:[A-Za-z0-9_-]{20,}/g, '<token>');
}

async function call(token, method, payload, { signal = null, timeoutMs = 20000 } = {}) {
  if (!token) return { ok: false, error: new TelegramError('NO_TOKEN', 'no bot token configured') };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });

  try {
    const response = await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: payload instanceof FormData ? {} : { 'Content-Type': 'application/json' },
      body: payload instanceof FormData ? payload : JSON.stringify(payload ?? {}),
      signal: controller.signal,
    });

    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.ok) {
      const description = body?.description ?? `HTTP ${response.status}`;
      return {
        ok: false,
        error: new TelegramError(codeFor(response.status, description), description, {
          status: response.status,
          retryAfter: body?.parameters?.retry_after ?? null,
        }),
      };
    }
    return { ok: true, result: body.result };
  } catch (err) {
    const code = err.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK';
    return { ok: false, error: new TelegramError(code, redactToken(err.message)) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

/** Stable codes so UI copy never keys off Telegram's prose. */
function codeFor(status, description) {
  if (status === 401) return 'BAD_TOKEN';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 400 && /chat not found/i.test(description)) return 'CHAT_NOT_FOUND';
  if (status === 403) return 'BOT_BLOCKED';
  return 'TELEGRAM_ERROR';
}

/** Confirms the token works and returns the bot's own identity. */
export async function getMe(token, options = {}) {
  return call(token, 'getMe', {}, options);
}

/**
 * HTML parse mode rather than MarkdownV2: Telegram's MarkdownV2 requires
 * escaping eighteen characters, several of which appear constantly in URLs and
 * code, and one missed escape rejects the whole message. HTML needs three.
 */
export function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export async function sendMessage(token, chatId, text, { threadId = null, ...options } = {}) {
  return call(token, 'sendMessage', {
    chat_id: chatId,
    message_thread_id: threadId ?? undefined,
    text: text.slice(0, MAX_MESSAGE_CHARS),
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  }, options);
}

/** Files are how a full report gets there — a plan is far past the message limit. */
export async function sendDocument(token, chatId, { filename, content, caption = '', threadId = null }, options = {}) {
  const form = new FormData();
  form.set('chat_id', String(chatId));
  if (threadId) form.set('message_thread_id', String(threadId));
  if (caption) {
    form.set('caption', caption.slice(0, 1024));
    form.set('parse_mode', 'HTML');
  }
  form.set('document', new Blob([content], { type: mimeFor(filename) }), filename);
  return call(token, 'sendDocument', form, { timeoutMs: 60000, ...options });
}

function mimeFor(filename) {
  if (filename.endsWith('.md')) return 'text/markdown';
  if (filename.endsWith('.csv')) return 'text/csv';
  if (filename.endsWith('.json')) return 'application/json';
  if (filename.endsWith('.html')) return 'text/html';
  if (filename.endsWith('.pdf')) return 'application/pdf';
  return 'application/octet-stream';
}

/**
 * Long poll for commands. `timeoutSeconds` is Telegram's own hold-open time, so
 * an idle bot costs one request every 30 seconds rather than constant polling.
 */
export async function getUpdates(token, { offset = 0, timeoutSeconds = 30, signal = null } = {}) {
  return call(token, 'getUpdates', {
    offset,
    timeout: timeoutSeconds,
    allowed_updates: ['message'],
  }, { signal, timeoutMs: (timeoutSeconds + 15) * 1000 });
}

/**
 * Sends whatever fits as a message and the rest as a file.
 *
 * Splitting a long report across a dozen messages is unreadable in a group and
 * runs into the per-chat rate limit; one summary plus one attachment does not.
 */
export async function sendReport(token, chatId, { summary, filename, document: body, threadId = null }, options = {}) {
  const sent = await sendMessage(token, chatId, summary, { threadId, ...options });
  if (!sent.ok) {
    logger.warn({ code: sent.error.code, err: redactToken(sent.error.message) }, 'telegram summary failed');
    return sent;
  }
  if (!body) return sent;

  const file = await sendDocument(token, chatId, { filename, content: body, threadId }, options);
  if (!file.ok) {
    logger.warn({ code: file.error.code, err: redactToken(file.error.message) }, 'telegram document failed');
  }
  return file;
}
