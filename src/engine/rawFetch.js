import { request } from 'undici';
import { pipeline } from 'node:stream';
import { createGunzip, createInflate, createBrotliDecompress } from 'node:zlib';
import { getConfig } from '../config.js';
import { classifyError, ERROR_CODES } from '../util/errors.js';
import { resolveUrl } from '../util/url.js';
import { logger } from '../util/logger.js';

const DEFAULT_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const DEFAULT_ACCEPT_ENCODING = 'gzip, deflate, br';
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function createDecompressor(contentEncoding) {
  switch (String(contentEncoding ?? '').trim().toLowerCase()) {
    case 'gzip':
    case 'x-gzip':
      return createGunzip();
    case 'deflate':
      return createInflate();
    case 'br':
      return createBrotliDecompress();
    default:
      return null;
  }
}

function charsetOf(contentType) {
  const match = /charset=["']?([\w-]+)/i.exec(contentType ?? '');
  return match ? match[1].toLowerCase() : 'utf-8';
}

function decodeBody(buffer, contentType) {
  const charset = charsetOf(contentType);
  try {
    return new TextDecoder(charset, { fatal: false }).decode(buffer);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  }
}

/** Reads at most `maxBodyBytes`, decompressing on the fly. Over-cap is a flag, not an error. */
async function readBody(res, maxBodyBytes) {
  const decompressor = createDecompressor(res.headers['content-encoding']);
  // pipeline, not pipe: pipe() leaves the source's 'error' unlistened, and undici
  // emits one when a body is destroyed early or reset mid-read. Unhandled, that
  // takes down the whole server — every running scan included.
  const stream = decompressor
    ? pipeline(res.body, decompressor, err => {
      if (err) logger.debug({ err: err.message }, 'compressed body stream closed early');
    })
    : res.body;
  const chunks = [];
  let bytes = 0;
  let truncated = false;

  try {
    for await (const chunk of stream) {
      const remaining = maxBodyBytes - bytes;
      if (chunk.length >= remaining) {
        chunks.push(chunk.subarray(0, Math.max(0, remaining)));
        bytes = maxBodyBytes;
        truncated = true;
        break;
      }
      chunks.push(chunk);
      bytes += chunk.length;
    }
  } catch (err) {
    // A corrupt or truncated encoding still leaves us usable bytes.
    logger.debug({ err: err.message }, 'body read ended early');
    truncated = true;
  } finally {
    if (truncated) {
      res.body.destroy();
      decompressor?.destroy();
    }
  }

  return { buffer: Buffer.concat(chunks), bytes, truncated };
}

function headerString(value) {
  return Array.isArray(value) ? value.join(', ') : value ?? null;
}

function plainHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers ?? {})) out[key.toLowerCase()] = headerString(value);
  return out;
}

/**
 * Kept as an array rather than folded into `headers`. Joining Set-Cookie with a
 * comma is lossy — an `Expires=Wed, 09 Jun 2027` value contains one — so cookie
 * flags cannot be read back reliably from the joined string.
 */
function setCookieList(headers) {
  const value = headers?.['set-cookie'];
  if (Array.isArray(value)) return value;
  return value ? [value] : [];
}

async function singleRequest(url, { method, headers, timeoutMs, maxBodyBytes, signal, binary }) {
  const startedAt = performance.now();
  const res = await request(url, {
    method,
    headers,
    maxRedirections: 0,
    headersTimeout: timeoutMs,
    bodyTimeout: timeoutMs,
    signal,
  });
  const ttfbMs = Math.round(performance.now() - startedAt);
  const headersOut = plainHeaders(res.headers);
  const setCookies = setCookieList(res.headers);

  if (method === 'HEAD') {
    res.body.dump().catch(() => {});
    return {
      status: res.statusCode, headers: headersOut, setCookies, body: '', buffer: Buffer.alloc(0),
      bytes: 0, truncated: false, ttfbMs, totalMs: ttfbMs,
    };
  }

  const { buffer, bytes, truncated } = await readBody(res, maxBodyBytes);
  return {
    status: res.statusCode,
    headers: headersOut,
    setCookies,
    body: binary ? '' : decodeBody(buffer, headersOut['content-type']),
    buffer,
    bytes,
    truncated,
    ttfbMs,
    totalMs: Math.round(performance.now() - startedAt),
  };
}

/**
 * Plain HTTP fetch with a manual redirect walk. Never throws across the module
 * boundary — the orchestrator must be able to score a failed URL, not drop it.
 */
export async function rawFetch(url, options = {}) {
  const config = getConfig();
  const {
    method = 'GET',
    userAgent,
    extraHeaders = {},
    timeoutMs = config.engine.fetchTimeoutMs,
    maxRedirects = config.engine.maxRedirects,
    maxBodyBytes = config.engine.maxBodyBytes,
    limiter = null,
    signal = null,
    accept = DEFAULT_ACCEPT,
    binary = false,
  } = options;

  const redirectChain = [];
  const visited = new Set();
  let current = url;
  let ttfbMs = null;
  let totalMs = 0;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (visited.has(current)) {
      return failure(current, ERROR_CODES.REDIRECT_LOOP, 'redirect chain revisits a URL', { redirectChain, ttfbMs });
    }
    visited.add(current);

    // Inside the try: the limiter sleeps on an AbortSignal, so cancelling a scan
    // makes acquire throw. Letting that escape would break the contract that this
    // function never throws across the module boundary.
    let response;
    try {
      if (limiter) await limiter.acquire(current);
      response = await singleRequest(current, {
        method,
        headers: {
          'user-agent': userAgent,
          accept,
          'accept-encoding': DEFAULT_ACCEPT_ENCODING,
          'accept-language': 'en-US,en;q=0.9',
          ...extraHeaders,
        },
        timeoutMs,
        maxBodyBytes,
        signal,
        binary,
      });
    } catch (err) {
      const code = classifyError(err);
      logger.debug({ url: current, code, err: err.message }, 'raw fetch failed');
      return failure(current, code, err.message, { redirectChain, ttfbMs });
    }

    if (ttfbMs === null) ttfbMs = response.ttfbMs;
    totalMs += response.totalMs;

    const location = response.headers.location;
    if (REDIRECT_STATUSES.has(response.status) && location) {
      const next = resolveUrl(location, current);
      if (!next) {
        return failure(current, ERROR_CODES.INVALID_URL, `unresolvable Location: ${location}`, { redirectChain, ttfbMs });
      }
      redirectChain.push({ from: current, to: next, status: response.status });
      if (limiter && response.status === 429) limiter.honourRetryAfter(current, response.headers['retry-after']);
      current = next;
      continue;
    }

    if (response.status === 429 && limiter) limiter.honourRetryAfter(current, response.headers['retry-after']);

    return {
      ok: response.status >= 200 && response.status < 400,
      status: response.status,
      headers: response.headers,
      body: response.body,
      buffer: response.buffer,
      bytes: response.bytes,
      truncated: response.truncated,
      requestUrl: url,
      finalUrl: current,
      redirectChain,
      hops: redirectChain.length,
      ttfbMs,
      totalMs,
      error: null,
    };
  }

  return failure(current, ERROR_CODES.TOO_MANY_REDIRECTS, `exceeded ${maxRedirects} redirects`, { redirectChain, ttfbMs });
}

function failure(finalUrl, code, message, { redirectChain, ttfbMs }) {
  return {
    ok: false,
    status: null,
    headers: {},
    body: '',
    buffer: Buffer.alloc(0),
    bytes: 0,
    truncated: false,
    requestUrl: redirectChain[0]?.from ?? finalUrl,
    finalUrl,
    redirectChain,
    hops: redirectChain.length,
    ttfbMs,
    totalMs: null,
    error: { code, message },
  };
}

/**
 * HEAD first, then GET whenever HEAD does not give a clean answer.
 *
 * HEAD is only an optimisation — crawlers fetch subresources with GET. Plenty of
 * CDNs and image optimisers reject HEAD outright: Next.js `/_next/image`
 * answers 400 to HEAD and 200 to GET. Trusting the HEAD status there reports a
 * perfectly fetchable stylesheet or image as unreachable for Googlebot, which is
 * a critical finding raised against a site that has no such problem.
 */
export async function reachabilityCheck(url, options = {}) {
  const head = await rawFetch(url, { ...options, method: 'HEAD' });
  if (head.status && head.status < 400) return head;
  return rawFetch(url, { ...options, method: 'GET' });
}
