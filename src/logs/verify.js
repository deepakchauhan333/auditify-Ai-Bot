import dns from 'node:dns/promises';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { request } from 'undici';
import { getConfig, resolvePath } from '../config.js';
import { logger } from '../util/logger.js';

/**
 * Verification never accuses on missing data. A hit is `spoofed` only when a
 * check actively contradicts the claim; anything inconclusive is `unverified`.
 */
export const VERDICTS = Object.freeze({
  VERIFIED: 'verified',
  SPOOFED: 'spoofed',
  UNVERIFIED: 'unverified',
  NOT_APPLICABLE: 'n/a',
});

function ipToBigInt(ip) {
  if (ip.includes(':')) {
    const [head, tail = ''] = ip.split('::');
    const headParts = head ? head.split(':').filter(Boolean) : [];
    const tailParts = tail ? tail.split(':').filter(Boolean) : [];
    const missing = 8 - headParts.length - tailParts.length;
    const parts = [...headParts, ...Array(Math.max(0, missing)).fill('0'), ...tailParts];
    return parts.reduce((acc, part) => (acc << 16n) + BigInt(parseInt(part || '0', 16)), 0n);
  }
  const octets = ip.split('.').map(Number);
  if (octets.length !== 4 || octets.some(o => !Number.isInteger(o) || o < 0 || o > 255)) return null;
  return octets.reduce((acc, octet) => (acc << 8n) + BigInt(octet), 0n);
}

export function ipInCidr(ip, cidr) {
  const [network, bitsRaw] = String(cidr).split('/');
  const bits = Number(bitsRaw);
  if (!network || !Number.isInteger(bits)) return false;
  if (network.includes(':') !== ip.includes(':')) return false;

  const ipValue = ipToBigInt(ip);
  const networkValue = ipToBigInt(network);
  if (ipValue === null || networkValue === null) return false;

  const width = ip.includes(':') ? 128n : 32n;
  const mask = bits === 0 ? 0n : ((1n << BigInt(bits)) - 1n) << (width - BigInt(bits));
  return (ipValue & mask) === (networkValue & mask);
}

function rangeCacheFile(botKey) {
  return resolvePath(getConfig().paths.dataDir, 'ipranges', `${botKey}.json`);
}

async function isFresh(file, ttlDays) {
  try {
    const info = await stat(file);
    return Date.now() - info.mtimeMs < ttlDays * 86400000;
  } catch {
    return false;
  }
}

/** Published range files are cached with a TTL; a failed fetch degrades to reverse DNS. */
export async function loadIpRanges(bot) {
  if (!bot.ipRangeUrl) return null;
  const file = rangeCacheFile(bot.key);
  const ttlDays = getConfig().logs.ipRangeTtlDays;

  if (await isFresh(file, ttlDays)) {
    try {
      return extractPrefixes(JSON.parse(await readFile(file, 'utf8')));
    } catch (err) {
      logger.warn({ bot: bot.key, err: err.message }, 'cached IP range file is unreadable');
    }
  }

  try {
    const response = await request(bot.ipRangeUrl, { headersTimeout: 10000, bodyTimeout: 10000 });
    if (response.statusCode !== 200) throw new Error(`status ${response.statusCode}`);
    const body = await response.body.text();
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body, 'utf8');
    return extractPrefixes(JSON.parse(body));
  } catch (err) {
    logger.warn({ bot: bot.key, err: err.message }, 'could not fetch IP ranges — falling back to reverse DNS');
    return null;
  }
}

function extractPrefixes(document) {
  const prefixes = document?.prefixes ?? document?.creationTime ? document.prefixes : document;
  if (!Array.isArray(prefixes)) return [];
  return prefixes.map(entry => entry.ipv4Prefix ?? entry.ipv6Prefix ?? entry.prefix).filter(Boolean);
}

/**
 * Addresses a log records when the server sits behind a proxy or load balancer.
 * They have no public PTR record, and that says nothing about the client.
 */
const NON_PUBLIC_RANGES = [
  '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '169.254.0.0/16', '100.64.0.0/10',
  '::1/128', 'fc00::/7', 'fe80::/10',
];

export function isNonPublicIp(ip) {
  return NON_PUBLIC_RANGES.some(cidr => ipInCidr(ip, cidr));
}

/** DNS answered, and the answer is "no such record". Anything else is missing data. */
const DEFINITE_NO_RECORD = new Set(['ENOTFOUND', 'ENODATA']);

/** Reverse DNS plus forward confirmation — a PTR record alone is trivially forged. */
export async function verifyByReverseDns(ip, pattern) {
  if (isNonPublicIp(ip)) return { verdict: VERDICTS.UNVERIFIED, rdns: null, reason: 'NON_PUBLIC_IP' };
  let hostnames;
  try {
    hostnames = await dns.reverse(ip);
  } catch (err) {
    // Every genuine crawler that publishes a reverse-DNS check has a PTR record,
    // so "this IP has none" contradicts the claim. A timeout or SERVFAIL is not
    // an answer and must not accuse anyone.
    if (DEFINITE_NO_RECORD.has(err.code)) return { verdict: VERDICTS.SPOOFED, rdns: null, reason: 'NO_PTR' };
    logger.debug({ ip, err: err.code ?? err.message }, 'reverse DNS inconclusive');
    return { verdict: VERDICTS.UNVERIFIED, rdns: null, reason: 'DNS_ERROR' };
  }
  if (!hostnames.length) return { verdict: VERDICTS.SPOOFED, rdns: null, reason: 'NO_PTR' };

  const regex = new RegExp(pattern, 'i');
  const match = hostnames.find(hostname => regex.test(hostname));
  if (!match) return { verdict: VERDICTS.SPOOFED, rdns: hostnames[0], reason: 'HOSTNAME_MISMATCH' };

  try {
    const forward = await dns.resolve(match).catch(() => dns.lookup(match, { all: true }).then(rows => rows.map(r => r.address)));
    const addresses = Array.isArray(forward) ? forward : [forward];
    if (addresses.includes(ip)) return { verdict: VERDICTS.VERIFIED, rdns: match, reason: null };
    return { verdict: VERDICTS.SPOOFED, rdns: match, reason: 'FORWARD_MISMATCH' };
  } catch {
    return { verdict: VERDICTS.UNVERIFIED, rdns: match, reason: 'FORWARD_LOOKUP_FAILED' };
  }
}

export function createVerifier() {
  const cache = new Map();
  const rangeCache = new Map();

  return async function verify(ip, bot) {
    if (!bot || bot.verifyMethod === 'none' || !bot.verifyMethod) {
      return { verdict: VERDICTS.NOT_APPLICABLE, rdns: null };
    }
    const key = `${bot.key}|${ip}`;
    if (cache.has(key)) return cache.get(key);

    let result;
    if (bot.verifyMethod === 'ip-range') {
      if (!rangeCache.has(bot.key)) rangeCache.set(bot.key, await loadIpRanges(bot));
      const ranges = rangeCache.get(bot.key);
      if (!ranges?.length) {
        result = bot.verifyPattern
          ? await verifyByReverseDns(ip, bot.verifyPattern)
          : { verdict: VERDICTS.UNVERIFIED, rdns: null, reason: 'NO_RANGE_DATA' };
      } else {
        const inRange = ranges.some(cidr => ipInCidr(ip, cidr));
        result = { verdict: inRange ? VERDICTS.VERIFIED : VERDICTS.SPOOFED, rdns: null, reason: inRange ? null : 'IP_OUT_OF_RANGE' };
      }
    } else if (bot.verifyPattern) {
      // A published range list (Googlebot has one) settles most hits without a
      // DNS round trip. Outside it is not proof of a fake — Google runs other
      // crawlers from other lists — so reverse DNS still decides those.
      if (bot.ipRangeUrl && !rangeCache.has(bot.key)) rangeCache.set(bot.key, await loadIpRanges(bot));
      const ranges = bot.ipRangeUrl ? rangeCache.get(bot.key) : null;
      result = ranges?.some(cidr => ipInCidr(ip, cidr))
        ? { verdict: VERDICTS.VERIFIED, rdns: null, reason: null }
        : await verifyByReverseDns(ip, bot.verifyPattern);
    } else {
      result = { verdict: VERDICTS.UNVERIFIED, rdns: null, reason: 'NO_PATTERN' };
    }

    cache.set(key, result);
    return result;
  };
}
