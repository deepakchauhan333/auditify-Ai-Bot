#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { Command } from 'commander';
import { getDb, closeDb, vacuum } from './db/index.js';
import { migrate } from './db/migrate.js';
import { getConfig } from './config.js';
import { APP_VERSION } from './version.js';
import { logger } from './util/logger.js';
import { parseUrlList } from './util/url.js';
import { prepareScan, estimateDurationMs } from './engine/scanSetup.js';
import { runScanToCompletion, scanBus } from './engine/runner.js';
import { closePool } from './engine/browserPool.js';
import { listScans, getScan } from './db/queries/scans.js';
import { allUrls } from './db/queries/urls.js';
import { storedFacts, rewriteScore } from './db/queries/results.js';
import { score } from './scoring/scorer.js';
import { getWeights } from './scoring/weights.js';
import { finalizeScan } from './engine/summary.js';
import { buildJsonReport } from './report/json.js';
import { urlCsvRows, botCsvRows, csvString } from './report/csv.js';
import { buildHtmlReport } from './report/html.js';
import { scanSummary } from './report/payloads.js';

const program = new Command();

program
  .name('rillex')
  .description('Rillex Bot Vision — test any URL against 38 search, AI and social bot identities')
  .version(APP_VERSION);

function boot() {
  getConfig();
  migrate(getDb());
}

const writeLines = (lines, stream = process.stdout) => stream.write(`${lines.join('\n')}\n`);

function readUrls({ urls, url }) {
  if (url?.length) return url;
  if (!urls) throw new Error('supply --urls <file> or --url <url>');
  return parseUrlList(readFileSync(urls, 'utf8'));
}

/** Single-line progress on stderr so stdout stays clean for piping. */
function attachProgress(scanId) {
  const channel = `scan:${scanId}`;
  const listener = ({ event, data }) => {
    if (event === 'scan:progress') {
      const eta = data.etaMs === null ? '—' : `${Math.round(data.etaMs / 1000)}s`;
      process.stderr.write(`\r  ${data.done}/${data.total} (${data.pct}%) · ${data.rate}/s · eta ${eta}   `);
    }
    if (event === 'url:failed') {
      process.stderr.write(`\n  failed: ${data.url} — ${data.error}\n`);
    }
  };
  scanBus.on(channel, listener);
  return () => {
    scanBus.off(channel, listener);
    process.stderr.write('\n');
  };
}

/** Only the crawl options the user actually passed, so config.json defaults still apply. */
function crawlOverrides(options) {
  if (!options.follow) return {};
  const crawl = { followLinks: true };
  if (options.depth !== undefined) crawl.maxDepth = options.depth;
  if (options.max !== undefined) crawl.maxDiscovered = options.max;
  if (options.include) crawl.include = options.include;
  if (options.exclude) crawl.exclude = options.exclude;
  if (options.subdomains) crawl.sameOriginOnly = false;
  if (options.skipQueryUrls) crawl.ignoreQueryStrings = true;
  if (options.ignoreRobots) crawl.respectRobots = false;
  return { crawl };
}

program
  .command('scan')
  .description('score a list of URLs, or crawl a site by following its links (--follow)')
  .option('-u, --urls <file>', 'file with one URL per line')
  .option('--url <url...>', 'one or more URLs directly')
  .option('-m, --mode <mode>', 'quick | standard | deep', 'standard')
  .option('-n, --name <name>', 'scan name')
  .option('-o, --out <file>', 'write a JSON report when the scan finishes')
  .option('-f, --follow', 'crawl the site: follow internal links from the given URLs', false)
  .option('--depth <n>', 'with --follow: how many clicks from the start URL to go', Number)
  .option('--max <n>', 'with --follow: stop after discovering this many URLs', Number)
  .option('--include <regex...>', 'with --follow: only follow URLs matching one of these')
  .option('--exclude <regex...>', 'with --follow: never follow URLs matching these')
  .option('--subdomains', 'with --follow: treat every subdomain of the site as internal', false)
  .option('--skip-query-urls', 'with --follow: skip URLs that have a query string (faceted navigation)', false)
  .option('--ignore-robots', 'with --follow: follow links robots.txt disallows (your own site only)', false)
  .option('--yes', 'confirm you own these sites or have permission to crawl them', false)
  .action(async options => {
    boot();
    const urls = readUrls(options);
    const config = getConfig();

    const { scan, urlTotal, duplicates, invalid } = prepareScan({
      name: options.name,
      urls,
      mode: options.mode,
      ownershipAck: options.yes || !config.safety.requireOwnershipAck,
      source: options.urls ? 'csv' : 'manual',
      config: crawlOverrides(options),
    });

    logger.info(
      { scanId: scan.id, urls: urlTotal, duplicates, invalid: invalid.length, mode: scan.mode,
        estimateMs: estimateDurationMs(scan.mode, urlTotal) },
      'starting scan',
    );

    const detach = attachProgress(scan.id);
    try {
      await runScanToCompletion(scan.id);
    } finally {
      detach();
      await closePool();
    }

    const summary = scanSummary(scan.id);
    logger.info(
      { scanId: scan.id, avgScore: summary.avgScore, blocked: summary.blockedCount, aiBlind: summary.aiBlindCount },
      'scan complete',
    );

    if (options.out) {
      writeFileSync(options.out, JSON.stringify(buildJsonReport(scan.id), null, 2), 'utf8');
      logger.info({ file: options.out }, 'report written');
    } else {
      process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
    }
    closeDb();
  });

program
  .command('resume')
  .description('continue a scan that was interrupted')
  .requiredOption('-s, --scan <id>', 'scan id', Number)
  .action(async options => {
    boot();
    const scan = getScan(options.scan);
    if (!scan) throw new Error(`no scan ${options.scan}`);
    if (scan.status === 'completed') {
      logger.info({ scanId: scan.id }, 'scan is already complete');
      return closeDb();
    }
    const detach = attachProgress(scan.id);
    try {
      await runScanToCompletion(scan.id);
    } finally {
      detach();
      await closePool();
    }
    process.stdout.write(JSON.stringify(scanSummary(scan.id), null, 2) + '\n');
    closeDb();
  });

program
  .command('rescore')
  .description('recompute scores from stored facts using the current weights — no crawling')
  .requiredOption('-s, --scan <id>', 'scan id', Number)
  .action(options => {
    boot();
    const scanId = options.scan;
    const before = scanSummary(scanId);
    if (!before) throw new Error(`no scan ${scanId}`);

    const config = getConfig();
    let updated = 0;
    for (const row of storedFacts(scanId)) {
      try {
        rewriteScore({ scanId, urlId: row.url_id, scored: score(JSON.parse(row.facts_json), { config }) });
        updated++;
      } catch (err) {
        logger.warn({ urlId: row.url_id, err: err.message }, 'rescore failed for URL');
      }
    }
    finalizeScan(scanId, { config });
    const after = scanSummary(scanId);

    process.stdout.write(
      JSON.stringify({ updated, weightsVersion: getWeights().version, avgScoreBefore: before.avgScore, avgScoreAfter: after.avgScore }, null, 2) + '\n',
    );
    closeDb();
  });

program
  .command('report')
  .description('export a finished scan')
  .requiredOption('-s, --scan <id>', 'scan id', Number)
  .option('-f, --format <format>', 'json | csv | bots-csv | html', 'json')
  .requiredOption('-o, --out <file>', 'output file')
  .action(async options => {
    boot();
    const scanId = options.scan;
    if (!getScan(scanId)) throw new Error(`no scan ${scanId}`);

    const builders = {
      json: () => JSON.stringify(buildJsonReport(scanId), null, 2),
      csv: () => csvString(urlCsvRows(scanId)),
      'bots-csv': () => csvString(botCsvRows(scanId)),
      html: () => buildHtmlReport(scanId),
    };
    const build = builders[options.format];
    if (!build) throw new Error(`unknown format "${options.format}"`);

    writeFileSync(options.out, await build(), 'utf8');
    logger.info({ file: options.out, format: options.format }, 'report written');
    closeDb();
  });

const userCommand = program.command('user').description('manage sign-in accounts for a public deployment');

/**
 * Read from stdin, never from an argument. A password on the command line lands
 * in shell history and in the process list, where anyone on the machine can read it.
 */
const NEWLINE = String.fromCharCode(10);
const TRAILING_CR = new RegExp(String.fromCharCode(13) + '$');

/**
 * Reads one line from stdin, never from an argument. A password on the command
 * line lands in shell history and in the process list, where anyone on the
 * machine can read it.
 *
 * Leftover input is kept between calls. Piped input arrives as a single chunk
 * containing every line, and an earlier version discarded everything past the
 * first newline — so `printf 'pw\npw\n' | rillex user add x` printed both
 * prompts, created nothing, and exited without saying why.
 */
let stdinBuffer = '';
let stdinEnded = false;

async function readSecret(prompt) {
  process.stdout.write(prompt);
  const input = process.stdin;

  const takeLine = () => {
    const index = stdinBuffer.indexOf(NEWLINE);
    if (index === -1) return null;
    const line = stdinBuffer.slice(0, index);
    stdinBuffer = stdinBuffer.slice(index + 1);
    return line.replace(TRAILING_CR, '');
  };

  const buffered = takeLine();
  if (buffered !== null) {
    writeLines(['']);
    return buffered;
  }
  if (stdinEnded) throw new Error('no more input — expected a password on stdin');

  const line = await new Promise((resolve, reject) => {
    const onData = chunk => {
      stdinBuffer += chunk;
      const found = takeLine();
      if (found === null) return;
      cleanup();
      resolve(found);
    };
    const onEnd = () => {
      stdinEnded = true;
      cleanup();
      // A trailing line with no newline is still a password.
      if (stdinBuffer.length) {
        const rest = stdinBuffer.replace(TRAILING_CR, '');
        stdinBuffer = '';
        resolve(rest);
        return;
      }
      reject(new Error('no more input — expected a password on stdin'));
    };
    const cleanup = () => {
      input.off('data', onData);
      input.off('end', onEnd);
      input.pause();
    };

    input.resume();
    input.setEncoding('utf8');
    input.on('data', onData);
    input.on('end', onEnd);
  });

  writeLines(['']);
  return line;
}

userCommand
  .command('add <username>')
  .description('create an account')
  .action(async username => {
    boot();
    const { hashPassword } = await import('./server/auth.js');
    const users = await import('./db/queries/users.js');
    const name = username.trim().toLowerCase();

    if (users.getUser(name)) {
      writeLines([`User "${name}" already exists. Use \`user password ${name}\` to change it.`], process.stderr);
      process.exitCode = 1;
      closeDb();
      return;
    }

    const password = await readSecret(`Password for ${name}: `);
    const minimum = getConfig().auth?.minPasswordLength ?? 12;
    if (password.length < minimum) {
      writeLines([`Password must be at least ${minimum} characters.`], process.stderr);
      process.exitCode = 1;
      closeDb();
      return;
    }
    if (password !== await readSecret('Repeat it: ')) {
      writeLines(['The two passwords do not match.'], process.stderr);
      process.exitCode = 1;
      closeDb();
      return;
    }

    users.createUser({ username: name, passwordHash: hashPassword(password) });
    writeLines([
      `Created "${name}".`,
      '',
      'Authentication is only enforced when auth.enabled is true in config.json.',
      'A non-loopback server.host will refuse to start without it.',
    ]);
    closeDb();
  });

userCommand
  .command('password <username>')
  .description('change an account password — ends every session for that user')
  .action(async username => {
    boot();
    const { hashPassword } = await import('./server/auth.js');
    const users = await import('./db/queries/users.js');
    const name = username.trim().toLowerCase();

    if (!users.getUser(name)) {
      writeLines([`No user "${name}".`], process.stderr);
      process.exitCode = 1;
      closeDb();
      return;
    }

    const password = await readSecret(`New password for ${name}: `);
    const minimum = getConfig().auth?.minPasswordLength ?? 12;
    if (password.length < minimum) {
      writeLines([`Password must be at least ${minimum} characters.`], process.stderr);
      process.exitCode = 1;
      closeDb();
      return;
    }

    users.setPassword(name, hashPassword(password));
    const ended = users.deleteSessionsFor(name);
    writeLines([`Password changed. ${ended} session${ended === 1 ? '' : 's'} ended.`]);
    closeDb();
  });

userCommand
  .command('remove <username>')
  .description('delete an account and all of its sessions')
  .action(async username => {
    boot();
    const users = await import('./db/queries/users.js');
    const removed = users.deleteUser(username.trim().toLowerCase());
    writeLines([removed ? `Removed "${username}".` : `No user "${username}".`]);
    if (!removed) process.exitCode = 1;
    closeDb();
  });

userCommand
  .command('list')
  .description('list accounts')
  .action(async () => {
    boot();
    const users = await import('./db/queries/users.js');
    const rows = users.listUsers();
    writeLines(rows.length
      ? rows.map(u => `  ${u.username.padEnd(24)} created ${u.createdAt}  last login ${u.lastLoginAt ?? 'never'}`)
      : ['No accounts. Create one with: node src/cli.js user add <username>']);
    closeDb();
  });

program
  .command('telegram')
  .description('run the Telegram bot — /scan from a group, results posted back')
  .action(async () => {
    boot();
    const { startTelegramBot } = await import('./integrations/telegramBot.js');
    const config = getConfig();

    if (!config.telegram?.botToken) {
      writeLines([
        'No bot token set.',
        '',
        '  1. Message @BotFather on Telegram and send /newbot',
        '  2. Put the token in config.json under telegram.botToken',
        '  3. Add the bot to your group, send /chatid, and put that id in telegram.allowedChatIds',
      ], process.stderr);
      process.exitCode = 1;
      closeDb();
      return;
    }

    let bot;
    try {
      bot = await startTelegramBot({ config });
    } catch (err) {
      writeLines([err.message], process.stderr);
      process.exitCode = 1;
      closeDb();
      return;
    }

    writeLines([`@${bot.username} is listening. Ctrl-C to stop.`]);
    const stop = () => {
      bot.stop().then(() => {
        closeDb();
        process.exit(0);
      });
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    await bot.done;
  });

program
  .command('share')
  .description('post a finished scan to the configured Telegram chat')
  .requiredOption('-s, --scan <id>', 'scan id', Number)
  .option('-c, --chat <id>', 'override the configured chat id')
  .action(async options => {
    boot();
    const { postScan } = await import('./integrations/telegramBot.js');
    const result = await postScan(options.scan, { chatId: options.chat ?? null });
    if (!result.ok) {
      writeLines([`Could not post: ${result.error.code} — ${result.error.message}`], process.stderr);
      process.exitCode = 1;
    } else {
      writeLines([`Scan ${options.scan} posted.`]);
    }
    closeDb();
  });

program
  .command('list')
  .description('list scans')
  .option('-l, --limit <n>', 'how many', Number, 20)
  .action(options => {
    boot();
    const { items } = listScans({ limit: options.limit });
    for (const scan of items) {
      process.stdout.write(
        `${String(scan.id).padStart(4)}  ${scan.status.padEnd(10)} ${scan.mode.padEnd(9)} ` +
        `${String(scan.urlDone).padStart(5)}/${String(scan.urlTotal).padEnd(6)} ` +
        `avg ${scan.avgScore === null ? '  — ' : String(scan.avgScore).padStart(5)}  ${scan.name}\n`,
      );
    }
    closeDb();
  });

program
  .command('urls')
  .description('list the URLs in a scan with their scores')
  .requiredOption('-s, --scan <id>', 'scan id', Number)
  .action(options => {
    boot();
    for (const row of allUrls(options.scan)) {
      process.stdout.write(`${String(row.id).padStart(6)}  ${row.state.padEnd(8)} ${row.url}\n`);
    }
    closeDb();
  });

program
  .command('vacuum')
  .description('reclaim disk space after deleting scans')
  .action(() => {
    boot();
    vacuum();
    logger.info({}, 'vacuum complete');
    closeDb();
  });

program.parseAsync(process.argv).catch(err => {
  logger.error({ err: err.message, code: err.code }, 'command failed');
  process.exitCode = 1;
  closeDb();
});
