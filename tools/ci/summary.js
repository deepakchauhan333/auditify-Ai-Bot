#!/usr/bin/env node
import { getDb, closeDb } from '../../src/db/index.js';
import { migrate } from '../../src/db/migrate.js';
import { listScans } from '../../src/db/queries/scans.js';
import { scanSummary } from '../../src/report/payloads.js';
import { buildActionPlan } from '../../src/report/actionPlan.js';

/**
 * Writes a Markdown summary of the last scan to stdout, which the workflow
 * appends to GitHub's run page.
 *
 * The point is that the headline is visible without downloading anything. An
 * audit whose result is only inside a zip file gets looked at once.
 */
const SEVERITY_MARK = { critical: '🔴', high: '🟠', medium: '🟡', low: '⚪' };

migrate(getDb());

const [scan] = listScans({ limit: 1 }).items;
if (!scan) {
  process.stdout.write('No scan was recorded — the crawl did not get far enough to score anything.\n');
  closeDb();
  process.exit(0);
}

const summary = scanSummary(scan.id);
const plan = buildActionPlan(scan.id);
const lines = [];

lines.push(`## ${summary.name}`, '');
lines.push(`**${Math.round(summary.avgScore ?? 0)}/100** average across ${summary.urlDone} of ${summary.urlTotal} URLs · ${summary.mode} mode`, '');

lines.push('| | |', '|---|---:|');
lines.push(`| Cannot be indexed | ${summary.blockedCount} |`);
lines.push(`| Invisible to AI crawlers | ${summary.aiBlindCount} |`);
lines.push(`| Served bots different content | ${summary.cloakingCount} |`);
lines.push(`| Failed to fetch | ${summary.urlFailed} |`);
lines.push('');

if (plan?.tasks.length) {
  const totals = plan.totals;
  lines.push(`### ${totals.tasks} things to fix`, '');
  lines.push(
    `${totals.critical} critical · ${totals.high} high · ${totals.medium} medium · ${totals.low} low`
    + ` · ${totals.advisories} advisory`,
    '',
    `Fixing everything that moves the score raises the average by about **+${totals.avgScoreGain}** points.`,
    '',
  );

  lines.push('| | Fix | Scope | Effort |', '|---|---|---|---|');
  for (const task of plan.tasks.slice(0, 10)) {
    const mark = SEVERITY_MARK[task.severity] ?? '⚪';
    const scope = task.siteWide ? 'site-wide' : `${task.urlCount} URL${task.urlCount === 1 ? '' : 's'}`;
    // Escape pipes: a task title carrying one would break the table.
    const title = task.title.replaceAll('|', '\\|');
    lines.push(`| ${mark} | ${title} | ${scope} | ${task.effortLabel} |`);
  }
  if (plan.tasks.length > 10) lines.push('', `…and ${plan.tasks.length - 10} more in the attached report.`);
} else {
  lines.push('Nothing to fix — every check passed on every URL.');
}

lines.push(
  '',
  '---',
  '',
  'Download **report.html** from the Artifacts section above for the full list, with',
  'numbered fix steps and a verify command for each one.',
  '',
  '> Produced by a crawl simulator. It sends each bot\'s user-agent string from a',
  '> GitHub runner and reports what came back — it is not the bot itself. What Google',
  '> actually did is in Search Console.',
);

process.stdout.write(`${lines.join('\n')}\n`);
closeDb();
