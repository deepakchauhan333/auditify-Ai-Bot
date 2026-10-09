import { scanBus } from '../engine/runner.js';
import { listEvents, recentEvents } from '../db/queries/events.js';
import { getConfig } from '../config.js';
import { logger } from '../util/logger.js';

const REPLAY_LIMIT = 1000;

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
    // A reconnect resumes exactly after its cursor. A fresh subscriber gets the
    // newest events: the oldest 1,000 of a long scan say nothing about now.
    const replay = lastEventId
      ? listEvents(scanId, { afterId: lastEventId, limit: REPLAY_LIMIT })
      : recentEvents(scanId, REPLAY_LIMIT);
    for (const stored of replay) {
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
