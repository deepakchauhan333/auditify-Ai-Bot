import { EventEmitter } from 'node:events';
import { createOrchestrator } from './orchestrator.js';
import { appendEvent } from '../db/queries/events.js';
import { getScan, setScanStatus } from '../db/queries/scans.js';
import { skipRemaining } from '../db/queries/urls.js';
import { getConfig } from '../config.js';
import { logger } from '../util/logger.js';

/** Fan-out for SSE subscribers. One channel per scan, keyed by `scan:<id>`. */
export const scanBus = new EventEmitter();
scanBus.setMaxListeners(64);

const active = new Map();

/** High-volume events are streamed but not stored — 20 URLs/second would flood the table. */
const PERSISTED = new Set([
  'scan:started', 'scan:log', 'url:done', 'url:failed',
  'scan:paused', 'scan:resumed', 'scan:cancelled', 'scan:finished', 'scan:error',
]);

const LEVEL_OF = {
  'url:failed': 'warn',
  'scan:error': 'error',
  'scan:log': null,
};

function messageFor(payload) {
  switch (payload.type) {
    case 'scan:started': return `scan started — ${payload.urlTotal} URLs, ${payload.botCount} bots, ${payload.mode} mode`;
    case 'url:done': return `${payload.url} → ${payload.score}${payload.topProblem ? ` (${payload.topProblem})` : ''}`;
    case 'url:failed': return `${payload.url} failed: ${payload.error}`;
    case 'scan:paused': return 'scan paused';
    case 'scan:resumed': return 'scan resumed';
    case 'scan:cancelled': return 'scan cancelled';
    case 'scan:finished': return `scan finished — average score ${payload.avgScore ?? 'n/a'}`;
    case 'scan:error': return `scan failed: ${payload.error}`;
    default: return payload.message ?? payload.type;
  }
}

function makeEmitter(scanId) {
  return payload => {
    let id = null;
    if (PERSISTED.has(payload.type)) {
      try {
        id = appendEvent(scanId, {
          level: LEVEL_OF[payload.type] ?? payload.level ?? 'info',
          stage: payload.stage ?? null,
          urlId: payload.urlId ?? null,
          event: payload.type,
          message: messageFor(payload),
          data: payload,
        });
      } catch (err) {
        logger.error({ scanId, err: err.message }, 'could not persist scan event');
      }
    }
    scanBus.emit(`scan:${scanId}`, { id, event: payload.type, data: payload });
  };
}

export function isRunning(scanId) {
  return active.has(scanId);
}

export function runnerFor(scanId) {
  return active.get(scanId) ?? null;
}

export function activeScanIds() {
  return [...active.keys()];
}

/**
 * Starts a scan in the background. Returns once the orchestrator is created —
 * the crawl itself continues after the HTTP response has been sent.
 */
export function startScan(scanId, { config = getConfig() } = {}) {
  if (active.has(scanId)) return active.get(scanId);

  const orchestrator = createOrchestrator({ scanId, emit: makeEmitter(scanId) });
  active.set(scanId, orchestrator);

  orchestrator
    .start()
    .catch(err => logger.error({ scanId, err: err.message }, 'scan run ended with an error'))
    .finally(() => {
      active.delete(scanId);
      logger.info({ scanId }, 'scan run finished');
    });

  return orchestrator;
}

export function pauseScan(scanId) {
  const runner = active.get(scanId);
  if (!runner) return false;
  runner.pause();
  return true;
}

export function resumeScan(scanId) {
  const runner = active.get(scanId);
  if (runner) {
    runner.resume();
    return true;
  }
  // A paused scan whose process restarted is resumed by starting it again;
  // completed URLs are already checkpointed so nothing is redone.
  const scan = getScan(scanId);
  if (scan?.status === 'paused') {
    startScan(scanId);
    return true;
  }
  return false;
}

/**
 * The orchestrator owns marking URLs `skipped` — it does so after its queue has
 * drained. Doing it from the route as well would race an in-flight URL, flipping
 * a row to `skipped` while its own checkpoint is still on its way to `done`.
 */
export function cancelScan(scanId) {
  const runner = active.get(scanId);
  if (runner) {
    runner.cancel();
    return true;
  }
  skipRemaining(scanId);
  setScanStatus(scanId, 'cancelled', { finishedAt: new Date().toISOString() });
  return true;
}

/** Runs a scan to completion — used by the CLI, where there is nothing to stream to. */
export async function runScanToCompletion(scanId) {
  const orchestrator = createOrchestrator({ scanId, emit: makeEmitter(scanId) });
  active.set(scanId, orchestrator);
  try {
    await orchestrator.start();
  } finally {
    active.delete(scanId);
  }
}
