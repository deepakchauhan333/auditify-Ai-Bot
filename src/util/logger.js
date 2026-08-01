import { inspect } from 'node:util';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

const COLOR = {
  debug: '\x1b[90m',
  info: '\x1b[36m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
};
const RESET = '\x1b[0m';
const DIM = '\x1b[2m';

// Everything goes to stderr so `cli.js --out -` and shell piping keep stdout
// clean for machine-readable output.
const stream = process.stderr;
const useColor = stream.isTTY && !process.env.NO_COLOR;

let threshold = LEVELS[process.env.RILLEX_LOG_LEVEL] ?? LEVELS.info;

export function setLevel(level) {
  if (!(level in LEVELS)) throw new Error(`unknown log level: ${level}`);
  threshold = LEVELS[level];
}

export function getLevel() {
  return Object.keys(LEVELS).find(k => LEVELS[k] === threshold) ?? 'info';
}

function paint(code, text) {
  return useColor ? `${code}${text}${RESET}` : text;
}

function formatContext(ctx) {
  if (!ctx || typeof ctx !== 'object' || Object.keys(ctx).length === 0) return '';
  const parts = [];
  for (const [key, value] of Object.entries(ctx)) {
    if (value === undefined) continue;
    const rendered = typeof value === 'string' ? value : inspect(value, { depth: 2, breakLength: Infinity });
    parts.push(`${key}=${rendered}`);
  }
  return parts.length ? ' ' + paint(DIM, parts.join(' ')) : '';
}

function emit(level, ctx, message) {
  if (LEVELS[level] < threshold) return;
  // Called with (message) only — shift the arguments.
  if (typeof ctx === 'string' && message === undefined) {
    message = ctx;
    ctx = null;
  }
  const ts = new Date().toISOString().slice(11, 23);
  const tag = paint(COLOR[level], level.toUpperCase().padEnd(5));
  stream.write(`${paint(DIM, ts)} ${tag} ${message ?? ''}${formatContext(ctx)}\n`);
}

export const logger = {
  debug: (ctx, message) => emit('debug', ctx, message),
  info: (ctx, message) => emit('info', ctx, message),
  warn: (ctx, message) => emit('warn', ctx, message),
  error: (ctx, message) => emit('error', ctx, message),
  setLevel,
  getLevel,
};

export default logger;
