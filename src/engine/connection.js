import dns from 'node:dns/promises';
import tls from 'node:tls';
import { classifyError } from '../util/errors.js';
import { logger } from '../util/logger.js';

const DEFAULT_TIMEOUT_MS = 10000;

async function resolveHost(hostname) {
  const startedAt = performance.now();
  try {
    const { address, family } = await dns.lookup(hostname);
    return { ip: address, ipFamily: family, dnsMs: Math.round(performance.now() - startedAt), dnsError: null };
  } catch (err) {
    return { ip: null, ipFamily: null, dnsMs: null, dnsError: classifyError(err) };
  }
}

/**
 * Certificate and ALPN probe. `rejectUnauthorized` is deliberately off: the
 * point is to *report* an expired or mismatched certificate, and refusing the
 * handshake would leave us with nothing to report.
 */
function tlsHandshake(hostname, port, timeoutMs) {
  return new Promise(resolve => {
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const socket = tls.connect(
      {
        host: hostname,
        port,
        servername: hostname,
        ALPNProtocols: ['h2', 'http/1.1'],
        rejectUnauthorized: false,
        timeout: timeoutMs,
      },
      () => {
        const cert = socket.getPeerCertificate(false) ?? {};
        finish({
          tlsVersion: socket.getProtocol(),
          tlsIssuer: cert.issuer?.O ?? cert.issuer?.CN ?? null,
          tlsSubject: cert.subject?.CN ?? null,
          tlsExpiresAt: cert.valid_to ? new Date(cert.valid_to).toISOString() : null,
          tlsValidFrom: cert.valid_from ? new Date(cert.valid_from).toISOString() : null,
          tlsAuthorized: socket.authorized,
          tlsError: socket.authorized ? null : (socket.authorizationError ?? 'UNAUTHORIZED'),
          alpn: socket.alpnProtocol || null,
        });
        socket.end();
      },
    );

    socket.on('error', err => {
      finish({
        tlsVersion: null, tlsIssuer: null, tlsSubject: null, tlsExpiresAt: null, tlsValidFrom: null,
        tlsAuthorized: false, tlsError: classifyError(err), alpn: null,
      });
      socket.destroy();
    });
    socket.on('timeout', () => {
      finish({
        tlsVersion: null, tlsIssuer: null, tlsSubject: null, tlsExpiresAt: null, tlsValidFrom: null,
        tlsAuthorized: false, tlsError: 'TIMEOUT', alpn: null,
      });
      socket.destroy();
    });
  });
}

/** Stage-0 per-domain facts: DNS, TLS, negotiated protocol. */
export async function connectionFacts(origin, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const url = new URL(origin);
  const secure = url.protocol === 'https:';
  const port = Number(url.port) || (secure ? 443 : 80);

  const dnsFacts = await resolveHost(url.hostname);
  if (!secure) {
    return { ...dnsFacts, tlsVersion: null, tlsIssuer: null, tlsExpiresAt: null, tlsAuthorized: null,
      tlsError: null, alpn: null, httpVersion: 'http/1.1', secure: false };
  }
  if (!dnsFacts.ip) {
    return { ...dnsFacts, tlsVersion: null, tlsIssuer: null, tlsExpiresAt: null, tlsAuthorized: false,
      tlsError: dnsFacts.dnsError, alpn: null, httpVersion: null, secure: true };
  }

  const tlsFacts = await tlsHandshake(url.hostname, port, timeoutMs);
  logger.debug({ origin, tls: tlsFacts.tlsVersion, alpn: tlsFacts.alpn }, 'connection probed');
  return {
    ...dnsFacts,
    ...tlsFacts,
    httpVersion: tlsFacts.alpn === 'h2' ? 'HTTP/2' : tlsFacts.alpn ? 'HTTP/1.1' : null,
    secure: true,
  };
}

export function daysUntil(isoDate) {
  if (!isoDate) return null;
  const ms = Date.parse(isoDate);
  if (Number.isNaN(ms)) return null;
  return (ms - Date.now()) / 86400000;
}
