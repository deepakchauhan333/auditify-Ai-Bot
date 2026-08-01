import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-lifecycle');

const { startFixtureServer } = await import('./fixtures/server.js');
const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { prepareScan } = await import('../src/engine/scanSetup.js');
const { startScan, pauseScan, resumeScan, cancelScan, isRunning } = await import('../src/engine/runner.js');
const { getScan } = await import('../src/db/queries/scans.js');

const URL_COUNT = 60;
let fixture;

function makeScan(name) {
  const paths = ['/ssr', '/csr', '/hybrid', '/soft-404'];
  const { scan } = prepareScan({
    name,
    mode: 'quick',
    ownershipAck: true,
    urls: Array.from({ length: URL_COUNT }, (_, i) => `${fixture.url}${paths[i % 4]}?n=${i}`),
    // Slow enough that the scan is reliably still running when we act on it.
    config: { engine: { perDomainRps: 4, fetchConcurrency: 4 } },
  });
  return scan.id;
}

async function waitFor(predicate, { timeoutMs = 60000, everyMs = 200 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(everyMs);
  }
  return false;
}

const counts = scanId => Object.fromEntries(
  getDb().prepare('SELECT state, COUNT(*) AS n FROM urls WHERE scan_id = ? GROUP BY state').all(scanId)
    .map(row => [row.state, row.n]),
);

beforeAll(async () => {
  migrate(getDb());
  fixture = await startFixtureServer();
}, 60000);

afterAll(async () => {
  await fixture?.close();
  closeDb();
  temp.cleanup();
});

describe('pause and resume', () => {
  it('stops dequeuing while paused and continues afterwards', async () => {
    const scanId = makeScan('pause test');
    startScan(scanId);

    await waitFor(() => getScan(scanId).urlDone >= 2, { timeoutMs: 60000 });
    const atPause = getScan(scanId).urlDone;
    expect(pauseScan(scanId)).toBe(true);
    expect(getScan(scanId).status).toBe('paused');

    // The contract is "in-flight URLs finish, then dequeuing stops". How long
    // the drain takes depends on the rate cap, so wait for four consecutive
    // identical readings rather than guessing a duration.
    let previous = -1;
    let stableFor = 0;
    await waitFor(() => {
      const now = getScan(scanId).urlDone;
      stableFor = now === previous ? stableFor + 1 : 0;
      previous = now;
      return stableFor >= 3;
    }, { timeoutMs: 90000, everyMs: 1500 });

    const settled = getScan(scanId).urlDone;
    // Only the URLs already in flight may have completed — never a whole new batch.
    expect(settled - atPause).toBeLessThanOrEqual(4);
    expect(settled).toBeLessThan(URL_COUNT);
    expect(getScan(scanId).status).toBe('paused');

    expect(resumeScan(scanId)).toBe(true);
    expect(await waitFor(() => getScan(scanId).urlDone > settled, { timeoutMs: 30000 })).toBe(true);

    cancelScan(scanId);
    await waitFor(() => !isRunning(scanId), { timeoutMs: 60000 });
  }, 180000);

  it('refuses to resume a scan that is not paused', () => {
    expect(resumeScan(999999)).toBe(false);
  });
});

/**
 * Cancelling aborts in-flight fetches, so every bot probe still running returns
 * an error. Recording those would report "every bot errored" for a URL we simply
 * stopped working on, and drag the scan average down with it.
 */
describe('cancel', () => {
  let scanId;

  beforeAll(async () => {
    scanId = makeScan('cancel purity');
    startScan(scanId);
    await waitFor(() => getScan(scanId).urlDone >= 2, { timeoutMs: 60000 });
    cancelScan(scanId);
    await waitFor(() => getScan(scanId).status === 'cancelled', { timeoutMs: 90000 });
  }, 180000);

  it('marks every unfinished URL skipped and leaves the rest done', () => {
    const state = counts(scanId);
    expect(state.done).toBeGreaterThan(0);
    expect(state.done + (state.skipped ?? 0)).toBe(URL_COUNT);
    expect(state.queued ?? 0).toBe(0);
    expect(state.running ?? 0).toBe(0);
    expect(state.failed ?? 0).toBe(0);
  });

  it('records no fabricated bot errors from the abort', () => {
    const outcomes = getDb()
      .prepare('SELECT outcome, COUNT(*) AS n FROM bot_results WHERE scan_id = ? GROUP BY outcome')
      .all(scanId);
    expect(outcomes.find(row => row.outcome === 'error')).toBeUndefined();
  });

  it('writes exactly one result row per completed URL and none for skipped ones', () => {
    const done = counts(scanId).done;
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM url_results WHERE scan_id = ?').get(scanId).n).toBe(done);
  });

  it('still produces a summary for the work that was completed', () => {
    const scan = getScan(scanId);
    expect(scan.avgScore).toBeGreaterThan(0);
    expect(scan.summaryJson).not.toBeNull();

    const done = counts(scanId).done;
    for (const row of scan.summaryJson.botMatrix) {
      expect(`${row.botKey}:${row.ok + row.blocked + row.blind + row.divergent + row.error}`)
        .toBe(`${row.botKey}:${row.probedCount}`);
      // Skipped rows are outside probedCount — coverage is never overstated.
      expect(row.probedCount).toBe(done);
    }
  });
});
