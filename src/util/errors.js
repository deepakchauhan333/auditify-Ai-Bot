/**
 * Maps a raw exception to a stable code. UI copy and problem rows key off these
 * codes, never off exception messages — messages change between Node releases.
 */
export const ERROR_CODES = Object.freeze({
  DNS_FAIL: 'DNS_FAIL',
  TLS_ERROR: 'TLS_ERROR',
  TIMEOUT: 'TIMEOUT',
  CONNECTION_REFUSED: 'CONNECTION_REFUSED',
  CONNECTION_RESET: 'CONNECTION_RESET',
  TOO_LARGE: 'TOO_LARGE',
  INVALID_URL: 'INVALID_URL',
  REDIRECT_LOOP: 'REDIRECT_LOOP',
  TOO_MANY_REDIRECTS: 'TOO_MANY_REDIRECTS',
  ABORTED: 'ABORTED',
  RENDER_FAILED: 'RENDER_FAILED',
  NETWORK_ERROR: 'NETWORK_ERROR',
});

const BY_CODE = new Map([
  ['ENOTFOUND', ERROR_CODES.DNS_FAIL],
  ['EAI_AGAIN', ERROR_CODES.DNS_FAIL],
  ['EAI_NODATA', ERROR_CODES.DNS_FAIL],
  ['ECONNREFUSED', ERROR_CODES.CONNECTION_REFUSED],
  ['ECONNRESET', ERROR_CODES.CONNECTION_RESET],
  ['EPIPE', ERROR_CODES.CONNECTION_RESET],
  ['ETIMEDOUT', ERROR_CODES.TIMEOUT],
  ['ERR_SOCKET_CONNECTION_TIMEOUT', ERROR_CODES.TIMEOUT],
  ['UND_ERR_CONNECT_TIMEOUT', ERROR_CODES.TIMEOUT],
  ['UND_ERR_HEADERS_TIMEOUT', ERROR_CODES.TIMEOUT],
  ['UND_ERR_BODY_TIMEOUT', ERROR_CODES.TIMEOUT],
  ['UND_ERR_ABORTED', ERROR_CODES.ABORTED],
  ['ABORT_ERR', ERROR_CODES.ABORTED],
  ['UND_ERR_RESPONSE_STATUS_CODE', ERROR_CODES.NETWORK_ERROR],
  ['EPROTO', ERROR_CODES.TLS_ERROR],
  ['CERT_HAS_EXPIRED', ERROR_CODES.TLS_ERROR],
  ['DEPTH_ZERO_SELF_SIGNED_CERT', ERROR_CODES.TLS_ERROR],
  ['SELF_SIGNED_CERT_IN_CHAIN', ERROR_CODES.TLS_ERROR],
  ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', ERROR_CODES.TLS_ERROR],
  ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY', ERROR_CODES.TLS_ERROR],
  ['ERR_TLS_CERT_ALTNAME_INVALID', ERROR_CODES.TLS_ERROR],
  ['ERR_INVALID_URL', ERROR_CODES.INVALID_URL],
  ['INVALID_URL', ERROR_CODES.INVALID_URL],
  ['TOO_LARGE', ERROR_CODES.TOO_LARGE],
]);

export function classifyError(err) {
  if (!err) return ERROR_CODES.NETWORK_ERROR;
  const code = err.code ?? err.cause?.code;
  if (code && BY_CODE.has(code)) return BY_CODE.get(code);
  if (code && /^ERR_SSL|^SSL_|CERT/i.test(code)) return ERROR_CODES.TLS_ERROR;

  const message = String(err.message ?? '');
  if (/timeout|timed out/i.test(message)) return ERROR_CODES.TIMEOUT;
  if (/certificate|ssl|tls handshake/i.test(message)) return ERROR_CODES.TLS_ERROR;
  if (/getaddrinfo|dns/i.test(message)) return ERROR_CODES.DNS_FAIL;
  if (/too large|body limit/i.test(message)) return ERROR_CODES.TOO_LARGE;
  if (/redirect loop/i.test(message)) return ERROR_CODES.REDIRECT_LOOP;
  return ERROR_CODES.NETWORK_ERROR;
}

/** Human-facing one-liner for a code. Kept here so UI and CSV agree. */
export const ERROR_LABELS = Object.freeze({
  DNS_FAIL: 'Hostname does not resolve',
  TLS_ERROR: 'TLS handshake or certificate problem',
  TIMEOUT: 'Request timed out',
  CONNECTION_REFUSED: 'Connection refused',
  CONNECTION_RESET: 'Connection reset by peer',
  TOO_LARGE: 'Response exceeded the body size cap',
  INVALID_URL: 'URL could not be parsed',
  REDIRECT_LOOP: 'Redirect chain revisits a URL',
  TOO_MANY_REDIRECTS: 'Redirect chain exceeded the hop limit',
  ABORTED: 'Request aborted',
  RENDER_FAILED: 'Headless render failed',
  NETWORK_ERROR: 'Network error',
});
