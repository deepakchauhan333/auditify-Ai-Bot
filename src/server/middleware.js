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

export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  const status = err.status ?? 500;
  const code = err.code ?? 'INTERNAL';
  if (status >= 500) {
    logger.error({ path: req.path, err: err.message, stack: err.stack }, 'request failed');
  } else {
    logger.warn({ path: req.path, code, err: err.message }, 'request rejected');
  }
  res.status(status).json({
    error: {
      code,
      message: status >= 500 ? 'internal server error' : err.message,
      details: err.details ?? {},
    },
  });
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
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) throw badRequest('INVALID_ID', `${name} must be a positive integer`);
  return parsed;
}
