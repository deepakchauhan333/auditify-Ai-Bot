import { scanBus } from '../engine/runner.js';
import { listEvents } from '../db/queries/events.js';
import { getConfig } from '../config.js';
import { logger } from '../util/logger.js';

/**
 * Per-scan event stream. Clients reconnect with `Last-Event-ID` and the server
 * replays from `scan_events`, so a dropped connection during a 45-minute scan
 * does not lose the log.
 */
export function streamScan(req, res, scanId) {
  const config = getConfig();

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();

  const write = (id, event, data) => {
    if (res.writableEnded) return;
    if (id) res.write(`id: ${id}\n`);
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  const lastEventId = Number.parseInt(req.headers['last-event-id'] ?? req.query.lastEventId ?? '0', 10) || 0;
  try {
    for (const stored of listEvents(scanId, { afterId: lastEventId, limit: 1000 })) {
      write(stored.id, stored.event ?? 'scan:log', stored.data ?? { message: stored.message });
    }
  } catch (err) {
    logger.warn({ scanId, err: err.message }, 'could not replay scan events');
  }

  const channel = `scan:${scanId}`;
  const listener = ({ id, event, data }) => write(id, event, data);
  scanBus.on(channel, listener);

  const keepAlive = setInterval(() => {
    if (!res.writableEnded) res.write(': keep-alive\n\n');
  }, config.events.keepAliveMs);

  const cleanup = () => {
    clearInterval(keepAlive);
    scanBus.off(channel, listener);
    if (!res.writableEnded) res.end();
  };

  req.on('close', cleanup);
  req.on('error', cleanup);
  res.on('error', cleanup);
}
