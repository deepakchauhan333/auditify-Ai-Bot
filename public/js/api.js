/** One function per endpoint. Every response goes through the same error envelope. */

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details ?? {};
  }
}

/**
 * Read back from the cookie the server set. It is deliberately not HttpOnly:
 * echoing it in a header is what proves a request came from our own page rather
 * than from a form on someone else's site.
 */
function csrfToken() {
  const match = /(?:^|;\s*)rillex_csrf=([^;]+)/.exec(document.cookie);
  return match ? decodeURIComponent(match[1]) : null;
}

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

async function call(method, path, body, options = {}) {
  const headers = body === undefined ? {} : { 'Content-Type': 'application/json' };
  const token = UNSAFE.has(method) ? csrfToken() : null;
  if (token) headers['X-Rillex-Csrf'] = token;

  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: options.signal,
    credentials: 'same-origin',
  });

  if (response.status === 204) return null;
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    if (!response.ok) throw new ApiError(response.status, 'BAD_RESPONSE', text.slice(0, 200));
    return text;
  }

  if (!response.ok) {
    const error = payload?.error ?? {};
    throw new ApiError(response.status, error.code ?? 'UNKNOWN', error.message ?? response.statusText, error.details);
  }
  return payload;
}

const query = params => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === null || value === undefined || value === '') continue;
    search.set(key, String(value));
  }
  const string = search.toString();
  return string ? `?${string}` : '';
};

export const api = {
  health: () => call('GET', '/api/health'),

  session: () => call('GET', '/api/auth/session'),
  login: (username, password) => call('POST', '/api/auth/login', { username, password }),
  logout: () => call('POST', '/api/auth/logout'),
  changePassword: (currentPassword, newPassword) =>
    call('POST', '/api/auth/password', { currentPassword, newPassword }),

  bots: params => call('GET', `/api/bots${query(params)}`),
  updateBot: (key, patch) => call('PATCH', `/api/bots/${encodeURIComponent(key)}`, patch),
  createBot: bot => call('POST', '/api/bots', bot),

  validateUrls: urls => call('POST', '/api/discover/validate-urls', { urls }),
  discoverSitemap: (domain, maxUrls) => call('POST', '/api/discover/sitemap', { domain, maxUrls }),

  createScan: payload => call('POST', '/api/scans', payload),
  scans: params => call('GET', `/api/scans${query(params)}`),
  scan: id => call('GET', `/api/scans/${id}`),
  startScan: id => call('POST', `/api/scans/${id}/start`),
  pauseScan: id => call('POST', `/api/scans/${id}/pause`),
  resumeScan: id => call('POST', `/api/scans/${id}/resume`),
  cancelScan: id => call('POST', `/api/scans/${id}/cancel`),
  deleteScan: id => call('DELETE', `/api/scans/${id}`),
  rescoreScan: id => call('POST', `/api/scans/${id}/rescore`),
  psiScan: (id, limit) => call('POST', `/api/scans/${id}/psi`, { limit }),

  summary: id => call('GET', `/api/scans/${id}/summary`),
  urls: (id, params) => call('GET', `/api/scans/${id}/urls${query(params)}`),
  urlDetail: (id, urlId) => call('GET', `/api/scans/${id}/urls/${urlId}`),
  urlDiff: (id, urlId) => call('GET', `/api/scans/${id}/urls/${urlId}/diff`),
  matrix: (id, params) => call('GET', `/api/scans/${id}/matrix${query(params)}`),
  problems: id => call('GET', `/api/scans/${id}/problems`),
  issues: (id, params) => call('GET', `/api/scans/${id}/issues${query(params)}`),
  columnTabs: id => call('GET', `/api/scans/${id}/columns`),
  aiVisibility: id => call('GET', `/api/scans/${id}/ai-visibility`),
  columns: (id, tab, params, options) => call('GET', `/api/scans/${id}/columns/${encodeURIComponent(tab)}${query(params)}`, undefined, options),
  actionPlan: id => call('GET', `/api/scans/${id}/action-plan`),
  structure: (id, path) => call('GET', `/api/scans/${id}/structure${query({ path })}`),
  structureReports: id => call('GET', `/api/scans/${id}/structure-reports`),
  brokenLinks: id => call('GET', `/api/scans/${id}/broken-links`),
  actionPlanMarkdown: async id => {
    const response = await fetch(`/api/scans/${id}/action-plan?format=markdown`);
    if (!response.ok) throw new ApiError(response.status, 'PLAN_FAILED', 'could not build the action plan');
    return response.text();
  },
  resources: (id, params) => call('GET', `/api/scans/${id}/resources${query(params)}`),
  domains: id => call('GET', `/api/scans/${id}/domains`),
  events: (id, limit) => call('GET', `/api/scans/${id}/events${query({ limit })}`),

  compare: (scanA, scanB) => call('POST', '/api/compare', { scanA, scanB }),

  settings: () => call('GET', '/api/settings'),
  saveSettings: patch => call('PUT', '/api/settings', patch),
  weights: () => call('GET', '/api/settings/weights'),
  saveWeights: weights => call('PUT', '/api/settings/weights', weights),

  library: () => call('GET', '/api/library'),
  libraryUrls: (domain, limit) => call('GET', `/api/library/${encodeURIComponent(domain)}${query({ limit })}`),

  telegram: () => call('GET', '/api/integrations/telegram'),
  saveTelegram: patch => call('PUT', '/api/integrations/telegram', patch),
  testTelegram: chatId => call('POST', '/api/integrations/telegram/test', { chatId }),
  telegramPreview: scanId => call('GET', `/api/integrations/telegram/preview/${scanId}`),
  shareToTelegram: scanId => call('POST', `/api/integrations/telegram/scans/${scanId}`, {}),

  logs: () => call('GET', '/api/logs'),
  log: id => call('GET', `/api/logs/${id}`),
  logFindings: id => call('GET', `/api/logs/${id}/findings`),
  logHits: (id, params) => call('GET', `/api/logs/${id}/hits${query(params)}`),
  neverCrawled: (id, scanId, limit) => call('GET', `/api/logs/${id}/never-crawled${query({ scanId, limit })}`),
  deleteLog: id => call('DELETE', `/api/logs/${id}`),
  analyzeLogPath: (path, name) => call('POST', '/api/logs', { path, name }),

  /** Streams the file body directly — access logs are routinely gigabytes. */
  async uploadLog(file) {
    const response = await fetch(`/api/logs?filename=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
      duplex: 'half',
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const error = payload?.error ?? {};
      throw new ApiError(response.status, error.code ?? 'UPLOAD_FAILED', error.message ?? response.statusText);
    }
    return payload;
  },

  exportUrl: (id, kind) => `/api/scans/${id}/export.${kind}`,
};
