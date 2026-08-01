import { createReadStream } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { logger } from '../util/logger.js';

/**
 * Combined and common log formats:
 *   host ident authuser [date] "METHOD path PROTO" status bytes ["referer" "ua"]
 * Written as one regex with an optional tail so both formats parse in one pass.
 */
const LINE_RE = new RegExp(
  '^(\\S+)\\s+(\\S+)\\s+(\\S+)\\s+\\[([^\\]]+)\\]\\s+' +
  '"([A-Z]+)\\s+([^"\\s]*)(?:\\s+([^"]*))?"\\s+(\\d{3})\\s+(\\S+)' +
  '(?:\\s+"([^"]*)"\\s+"([^"]*)")?',
);

const MONTHS = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
};

/** `10/Oct/2000:13:55:36 -0700` → ISO 8601 UTC. */
export function parseLogDate(value) {
  const match = /^(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})\s*([+-]\d{4})?$/.exec(value ?? '');
  if (!match) return null;
  const [, day, month, year, hour, minute, second, offset] = match;
  if (!(month in MONTHS)) return null;

  const utc = Date.UTC(Number(year), MONTHS[month], Number(day), Number(hour), Number(minute), Number(second));
  if (!offset) return new Date(utc).toISOString();
  const sign = offset[0] === '-' ? 1 : -1;
  const offsetMs = sign * ((Number(offset.slice(1, 3)) * 60 + Number(offset.slice(3, 5))) * 60000);
  return new Date(utc + offsetMs).toISOString();
}

export function parseLogLine(line) {
  const match = LINE_RE.exec(line);
  if (!match) return null;
  const [, ip, , , date, method, path, , status, bytes, referer, userAgent] = match;
  const ts = parseLogDate(date);
  if (!ts) return null;
  return {
    ip,
    ts,
    method,
    path,
    status: Number(status),
    bytes: bytes === '-' ? 0 : Number(bytes) || 0,
    referer: referer ?? null,
    userAgent: userAgent ?? '',
  };
}

/** Streamed line by line so a multi-gigabyte access.log never lands in memory. */
export async function* readLogLines(file, { maxLines = Infinity } = {}) {
  const stream = /\.gz$/i.test(file) ? createReadStream(file).pipe(createGunzip()) : createReadStream(file);
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let count = 0;
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      if (++count > maxLines) break;
      yield line;
    }
  } finally {
    lines.close();
    stream.destroy();
  }
}

export async function parseLogFile(file, { maxLines = Infinity, onEntry } = {}) {
  let parsed = 0;
  let skipped = 0;
  for await (const line of readLogLines(file, { maxLines })) {
    const entry = parseLogLine(line);
    if (!entry) {
      skipped++;
      continue;
    }
    parsed++;
    await onEntry?.(entry);
  }
  if (skipped) logger.warn({ file, skipped }, 'log lines did not match a known format');
  return { parsed, skipped };
}
