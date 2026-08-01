import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-resume');

const { startFixtureServer } = await import('./fixtures/server.js');
const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { resolvePath } = await import('../src/config.js');

const URL_COUNT = 24;
let fixture;
let urlsFile;

function completedCount() {
  const row = getDb()
    .prepare("SELECT COUNT(*) AS n FROM urls WHERE state = 'done'")
    .get();
  return row.n;
}

/**
 * Kills once real progress exists rather than after a fixed delay — on a busy
 * machine a timeout can fire before the first URL commits, and the test would
 * then be measuring scheduling luck rather than checkpointing.
 */
function runCli(args, { killAfterCompleted = null, timeoutMs = 90000 } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [resolvePath('src/cli.js'), ...args], {
      env: { ...process.env, RILLEX_DB_FILE: temp.file, RILLEX_LOG_LEVEL: 'warn' },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });

    let killed = false;
    let poller = null;
    const deadline = setTimeout(() => child.kill('SIGKILL'), timeoutMs);

    if (killAfterCompleted !== null) {
      poller = setInterval(() => {
        if (completedCount() < killAfterCompleted) return;
        killed = true;
        clearInterval(poller);
        // SIGKILL: no shutdown hook, no flush — exactly what checkpointing
        // has to survive.
        child.kill('SIGKILL');
      }, 200);
    }

    child.on('exit', code => {
      clearTimeout(deadline);
      if (poller) clearInterval(poller);
      resolve({ code, stderr, killed });
    });
  });
}

beforeAll(async () => {
  migrate(getDb());
  fixture = await startFixtureServer();
  urlsFile = path.join(temp.dir, 'urls.txt');
  const paths = ['/ssr', '/hybrid', '/blocked-css', '/soft-404', '/noindex', '/x-robots'];
  writeFileSync(
    urlsFile,
    Array.from({ length: URL_COUNT }, (_, i) => `${fixture.url}${paths[i % paths.length]}?n=${i}`).join('\n'),
  );
}, 60000);

afterAll(async () => {
  await fixture?.close();
  closeDb();
  temp.cleanup();
});

/**
 * The checkpoint contract: every completed URL is committed in one transaction
 * that includes `urls.state = 'done'`. A process killed mid-write rolls back to
 * `queued`, so resume re-runs that URL cleanly with no duplicates and no lost work.
 */
describe('kill -9 mid-scan, then resume', () => {
  let scanId;

  it('leaves a consistent database when killed mid-scan', async () => {
    const result = await runCli(['scan', '--urls', urlsFile, '--mode', 'quick', '--name', 'resume test', '--yes'], {
      killAfterCompleted: 3,
    });
    expect(result.killed).toBe(true);

    const db = getDb();
    const scan = db.prepare('SELECT * FROM scans ORDER BY id DESC LIMIT 1').get();
    scanId = scan.id;
    expect(scan.url_total).toBe(URL_COUNT);

    const done = db.prepare("SELECT COUNT(*) AS n FROM urls WHERE scan_id = ? AND state = 'done'").get(scanId).n;
    const results = db.prepare('SELECT COUNT(*) AS n FROM url_results WHERE scan_id = ?').get(scanId).n;

    expect(done).toBeGreaterThan(0);
    expect(done).toBeLessThan(URL_COUNT);
    // Never a result row without its URL marked done, and never the reverse.
    expect(results).toBe(done);
    expect(scan.url_done).toBe(done);
  }, 120000);

  it('resumes without duplicating work or losing URLs', async () => {
    const db = getDb();
    const before = db.prepare("SELECT COUNT(*) AS n FROM urls WHERE scan_id = ? AND state = 'done'").get(scanId).n;

    const result = await runCli(['resume', '--scan', String(scanId)]);
    expect(result.code).toBe(0);

    const scan = db.prepare('SELECT * FROM scans WHERE id = ?').get(scanId);
    expect(scan.status).toBe('completed');

    const states = db
      .prepare('SELECT state, COUNT(*) AS n FROM urls WHERE scan_id = ? GROUP BY state')
      .all(scanId);
    expect(states).toEqual([{ state: 'done', n: URL_COUNT }]);

    expect(db.prepare('SELECT COUNT(*) AS n FROM url_results WHERE scan_id = ?').get(scanId).n).toBe(URL_COUNT);
    expect(scan.url_done).toBe(URL_COUNT);
    expect(before).toBeLessThan(URL_COUNT);
  }, 180000);

  it('has exactly one result row per URL and one bot row per URL × bot', () => {
    const db = getDb();
    const duplicateResults = db
      .prepare('SELECT url_id, COUNT(*) AS n FROM url_results WHERE scan_id = ? GROUP BY url_id HAVING n > 1')
      .all(scanId);
    expect(duplicateResults).toEqual([]);

    const duplicateBots = db
      .prepare('SELECT url_id, bot_key, COUNT(*) AS n FROM bot_results WHERE scan_id = ? GROUP BY url_id, bot_key HAVING n > 1')
      .all(scanId);
    expect(duplicateBots).toEqual([]);

    const botRows = db.prepare('SELECT COUNT(*) AS n FROM bot_results WHERE scan_id = ?').get(scanId).n;
    const bots = JSON.parse(db.prepare('SELECT bot_keys FROM scans WHERE id = ?').get(scanId).bot_keys).length;
    expect(botRows).toBe(URL_COUNT * bots);
  });

  it('produces a scored result for every URL', () => {
    const db = getDb();
    const unscored = db
      .prepare('SELECT COUNT(*) AS n FROM url_results WHERE scan_id = ? AND (score IS NULL OR grade IS NULL)')
      .get(scanId).n;
    expect(unscored).toBe(0);

    const scan = db.prepare('SELECT avg_score, summary_json FROM scans WHERE id = ?').get(scanId);
    expect(scan.avg_score).toBeGreaterThan(0);

    const summary = JSON.parse(scan.summary_json);
    for (const row of summary.botMatrix) {
      expect(`${row.botKey}:${row.ok + row.blocked + row.blind + row.divergent + row.error}`)
        .toBe(`${row.botKey}:${row.probedCount}`);
      expect(row.probedCount).toBe(URL_COUNT);
    }
  });
});
