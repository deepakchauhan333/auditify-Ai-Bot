#!/usr/bin/env node
/**
 * One-click start: boots the server (or reuses one already running), waits
 * until it answers, then opens the UI in the default browser.
 *
 * `Start Rillex Bot Vision.bat` calls this so a desktop shortcut works from
 * any folder. The server runs as a child in the same console window — closing
 * that window stops it, which is the only "stop" a double-click user will find.
 */
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { getConfig, resolvePath } from '../src/config.js';
import { logger } from '../src/util/logger.js';

// A wildcard bind address listens everywhere but is not itself browsable.
const WILDCARD_HOSTS = new Set(['0.0.0.0', '::']);

function appUrl({ host, port }) {
  const browsableHost = WILDCARD_HOSTS.has(host) ? '127.0.0.1' : host;
  const hostPart = browsableHost.includes(':') ? `[${browsableHost}]` : browsableHost;
  return `http://${hostPart}:${port}`;
}

async function isServerUp(url) {
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch (err) {
    logger.debug({ url, err: err.message }, 'health check not answering yet');
    return false;
  }
}

async function waitUntilUp(url, { readyTimeoutMs, pollIntervalMs }, child) {
  const deadline = Date.now() + readyTimeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return false;
    if (await isServerUp(url)) return true;
    await sleep(pollIntervalMs);
  }
  return false;
}

function openBrowser(url) {
  const commands = {
    win32: ['explorer.exe', [url]],
    darwin: ['open', [url]],
  };
  const [command, args] = commands[process.platform] ?? ['xdg-open', [url]];
  const opener = spawn(command, args, { detached: true, stdio: 'ignore' });
  opener.on('error', err => {
    logger.warn({ url, err: err.message }, `could not open a browser — visit ${url} yourself`);
  });
  opener.unref();
}

function startServerChild() {
  const child = spawn(process.execPath, [resolvePath('src/server/index.js')], {
    cwd: resolvePath(),
    stdio: 'inherit',
  });
  child.on('error', err => {
    logger.error({ err: err.message }, 'could not start the server process');
  });
  // Ctrl+C reaches the child directly through the shared console; forwarding
  // the signal as well would make it shut down twice.
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {});
  return child;
}

async function main() {
  const config = getConfig();
  const url = appUrl(config.server);
  const launcher = config.launcher;

  if (await isServerUp(url)) {
    logger.info({ url }, 'already running — opening the browser');
    if (launcher.openBrowser) openBrowser(url);
    return 0;
  }

  const child = startServerChild();
  const exited = new Promise(resolve => child.on('exit', code => resolve(code ?? 1)));

  if (await waitUntilUp(url, launcher, child)) {
    logger.info({ url }, 'open this address in your browser — close this window to stop the server');
    if (launcher.openBrowser) openBrowser(url);
  } else if (child.exitCode === null) {
    logger.warn({ url, waitedMs: launcher.readyTimeoutMs }, 'server is slow to answer — leaving it running');
  }
  return exited;
}

try {
  process.exitCode = await main();
} catch (err) {
  logger.error({ err: err.message }, 'launcher failed');
  process.exitCode = 1;
}
