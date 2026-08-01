/**
 * URL normalisation. Rules per DATA-MODEL.md §2 `urls`:
 * lowercase scheme + host, strip default port, strip fragment, sort query
 * params, remove tracking params, preserve the trailing slash exactly as given
 * (a trailing slash can be a genuinely different page).
 */

/** Exact-match ad/analytics click identifiers. Prefix rule: anything starting `utm_`. */
export const TRACKING_PARAMS = new Set([
  'gclid', 'gclsrc', 'dclid', 'wbraid', 'gbraid',
  'fbclid', 'msclkid', 'yclid', 'ttclid', 'twclid', 'igshid',
  'mc_cid', 'mc_eid', 'vero_id', 'vero_conv', '_hsenc', '_hsmi', 'mkt_tok',
]);

const TRACKING_PREFIXES = ['utm_'];

/**
 * Public-suffix approximation. A full PSL is not in the dependency budget, so
 * this covers the two-label suffixes that actually appear in practice; anything
 * else falls back to the last two labels.
 */
const MULTI_LABEL_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk', 'sch.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au', 'id.au',
  'co.nz', 'net.nz', 'org.nz', 'govt.nz', 'ac.nz',
  'co.za', 'org.za', 'net.za', 'web.za',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp', 'lg.jp',
  'co.kr', 'or.kr', 'ne.kr', 'go.kr', 're.kr',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn',
  'com.hk', 'org.hk', 'net.hk', 'edu.hk', 'gov.hk',
  'com.tw', 'org.tw', 'net.tw', 'gov.tw', 'edu.tw',
  'com.sg', 'org.sg', 'net.sg', 'edu.sg', 'gov.sg',
  'com.br', 'net.br', 'org.br', 'gov.br', 'edu.br',
  'com.mx', 'org.mx', 'net.mx', 'gob.mx', 'edu.mx',
  'com.ar', 'net.ar', 'org.ar', 'gob.ar', 'edu.ar',
  'co.in', 'net.in', 'org.in', 'gov.in', 'ac.in', 'edu.in', 'firm.in',
  'com.tr', 'net.tr', 'org.tr', 'gov.tr', 'edu.tr',
  'com.pl', 'net.pl', 'org.pl', 'gov.pl', 'edu.pl',
  'com.ua', 'net.ua', 'org.ua', 'gov.ua', 'edu.ua',
  'co.il', 'org.il', 'net.il', 'ac.il', 'gov.il',
  'com.my', 'net.my', 'org.my', 'gov.my', 'edu.my',
  'co.id', 'or.id', 'web.id', 'ac.id', 'go.id',
  'co.th', 'in.th', 'ac.th', 'go.th',
  'com.ph', 'net.ph', 'org.ph', 'gov.ph',
  'com.vn', 'net.vn', 'org.vn', 'gov.vn', 'edu.vn',
  'com.eg', 'com.sa', 'com.ng', 'com.pk', 'com.bd', 'com.pe', 'com.co', 'com.ve', 'com.ec', 'com.uy',
]);

const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

export class InvalidUrlError extends Error {
  constructor(input, reason) {
    super(reason);
    this.name = 'InvalidUrlError';
    this.code = 'INVALID_URL';
    this.input = input;
    this.reason = reason;
  }
}

function isTrackingParam(name) {
  const lower = name.toLowerCase();
  return TRACKING_PARAMS.has(lower) || TRACKING_PREFIXES.some(p => lower.startsWith(p));
}

/** Parses loose user input into a URL, defaulting a missing scheme to https. */
export function parseUrl(input) {
  if (typeof input !== 'string') throw new InvalidUrlError(input, 'not a string');
  const trimmed = input.trim();
  if (!trimmed) throw new InvalidUrlError(input, 'empty');
  if (/\s/.test(trimmed)) throw new InvalidUrlError(input, 'contains whitespace');

  // A scheme without `//` still has to be rejected by name: prepending https to
  // `mailto:a@b.com` yields `https://mailto:a@b.com`, which the URL parser reads
  // as user `mailto`, password `a`, host `b.com` — silently turning a mail link
  // into a crawlable page. A colon followed by digits is a port, not a scheme.
  const schemeless = /^([a-z][a-z0-9+.-]*):(?!\/\/)(?!\d)/i.exec(trimmed);
  if (schemeless) throw new InvalidUrlError(input, `unsupported scheme "${schemeless[1].toLowerCase()}"`);

  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw new InvalidUrlError(input, 'no scheme or host');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new InvalidUrlError(input, `unsupported scheme "${url.protocol.replace(':', '')}"`);
  }
  if (!url.hostname || !url.hostname.includes('.')) {
    if (url.hostname !== 'localhost') throw new InvalidUrlError(input, 'no scheme or host');
  }
  return url;
}

export function normalize(input) {
  const url = input instanceof URL ? new URL(input.href) : parseUrl(input);
  url.hash = '';
  url.username = '';
  url.password = '';

  for (const name of [...url.searchParams.keys()]) {
    if (isTrackingParam(name)) url.searchParams.delete(name);
  }
  url.searchParams.sort();

  // `?` with no params is noise; URL keeps it after deleting the last param.
  let href = url.href;
  if (url.search === '' || url.search === '?') href = href.replace(/\?$/, '');
  return href;
}

export function tryNormalize(input) {
  try {
    return { ok: true, normalized: normalize(input) };
  } catch (err) {
    return { ok: false, reason: err.reason ?? err.message };
  }
}

export function hostnameOf(input) {
  return (input instanceof URL ? input : parseUrl(input)).hostname.toLowerCase();
}

export function originOf(input) {
  return (input instanceof URL ? input : parseUrl(input)).origin;
}

/** eTLD+1, e.g. `shop.example.co.uk` → `example.co.uk`. */
export function registrableDomain(input) {
  const host = typeof input === 'string' && !input.includes('/') ? input.toLowerCase() : hostnameOf(input);
  if (IPV4_RE.test(host) || host.includes(':') || host === 'localhost') return host;

  const labels = host.split('.').filter(Boolean);
  if (labels.length <= 2) return host;
  const lastTwo = labels.slice(-2).join('.');
  return MULTI_LABEL_SUFFIXES.has(lastTwo) ? labels.slice(-3).join('.') : lastTwo;
}

export function isSameOrigin(a, b) {
  try {
    return originOf(a) === originOf(b);
  } catch {
    return false;
  }
}

export function isSameHost(a, b) {
  try {
    return hostnameOf(a) === hostnameOf(b);
  } catch {
    return false;
  }
}

/** Third party = different registrable domain, which is what robots.txt scope follows. */
export function isThirdParty(resourceUrl, pageUrl) {
  try {
    return registrableDomain(resourceUrl) !== registrableDomain(pageUrl);
  } catch {
    return true;
  }
}

export function resolveUrl(href, baseUrl) {
  try {
    return new URL(href, baseUrl).href;
  } catch {
    return null;
  }
}

export function robotsUrlFor(input) {
  return `${originOf(input)}/robots.txt`;
}

/**
 * Splits pasted/uploaded text into candidate URLs. Handles one-per-line and
 * single-column CSV with an optional header.
 */
export function parseUrlList(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map(line => line.split(',')[0].trim().replace(/^["']|["']$/g, ''))
    .filter(line => line && !/^#/.test(line))
    .filter(line => !/^url$/i.test(line));
}

/** Deduplicates on the normalised form while reporting what the user actually typed. */
export function validateUrlList(inputs) {
  const valid = [];
  const invalid = [];
  const seen = new Set();
  let duplicates = 0;

  for (const input of inputs) {
    const result = tryNormalize(input);
    if (!result.ok) {
      invalid.push({ input, reason: result.reason });
      continue;
    }
    if (seen.has(result.normalized)) {
      duplicates++;
      continue;
    }
    seen.add(result.normalized);
    valid.push({ input, normalized: result.normalized, domain: hostnameOf(result.normalized) });
  }
  return { valid, invalid, duplicates, domains: [...new Set(valid.map(v => v.domain))] };
}
