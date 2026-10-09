import { logger } from '../util/logger.js';

export class ApiError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (code, message, details) => new ApiError(400, code, message, details);
export const notFoundError = (message = 'not found', details) => new ApiError(404, 'NOT_FOUND', message, details);
export const conflict = (code, message, details) => new ApiError(409, code, message, details);

export function notFound(req, res) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `no route for ${req.method} ${req.path}`, details: {} } });
}

/** body-parser reports these by `type`; without a mapping they surfaced as INTERNAL. */
const BODY_PARSER_CODES = {
  'entity.parse.failed': 'INVALID_JSON',
  'entity.too.large': 'TOO_LARGE',
  'encoding.unsupported': 'INVALID_VALUE',
};

/**
 * Only an ApiError's code and message are written for clients. Anything else is
 * an unexpected exception, and its code (`SQLITE_CONSTRAINT_CHECK`) or message
 * would leak internals while telling the client nothing it can act on.
 */
function describeError(err) {
  if (err instanceof ApiError) return { status: err.status, code: err.code, message: err.message };
  // http-errors convention, used by body-parser and the static file server: a
  // 4xx with `expose` set carries a message written for clients.
  if (err.expose && err.status >= 400 && err.status < 500) {
    return { status: err.status, code: BODY_PARSER_CODES[err.type] ?? 'BAD_REQUEST', message: err.message };
  }
  return { status: 500, code: 'INTERNAL', message: 'internal server error' };
}

export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  const { status, code, message } = describeError(err);
  if (status >= 500) {
    logger.error({ path: req.path, err: err.message, stack: err.stack }, 'request failed');
  } else {
    logger.warn({ path: req.path, code, err: err.message }, 'request rejected');
  }
  res.status(status).json({ error: { code, message, details: err.details ?? {} } });
}

/** Wraps an async handler so a rejected promise reaches errorHandler. */
export const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

export function parsePagination(query, { defaultLimit = 50, maxLimit = 500 } = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(query.limit, 10) || defaultLimit));
  return { page, limit, offset: (page - 1) * limit };
}

export function paginated(items, total, { page, limit }) {
  return { items, page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
}

export function requireIntParam(value, name) {
  // parseInt alone read `1abc` as scan 1.
  const parsed = /^\d+$/.test(String(value)) ? Number(value) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw badRequest('INVALID_ID', `${name} must be a positive integer`);
  return parsed;
}
