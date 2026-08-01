import { scanSummary } from '../report/payloads.js';
import { buildActionPlan, actionPlanMarkdown } from '../report/actionPlan.js';
import { escapeHtml, MAX_MESSAGE_CHARS } from './telegram.js';

/**
 * Turns a finished scan into what actually gets posted: a short summary anyone
 * can read on a phone, plus the full fix document as an attachment.
 *
 * The split matters. A 58-task plan is around sixty thousand characters and
 * Telegram caps a message at four thousand, so posting it inline would mean
 * fifteen messages, which is both unreadable in a group and past the per-chat
 * rate limit. The summary answers "how bad is it"; the file answers "what do we
 * do", and a developer can open it in any editor.
 */

const SEVERITY_MARK = { critical: '🔴', high: '🟠', medium: '🟡', low: '⚪' };

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Severity counts cover scored problems only, so they never sum to the task total. */
function taskBreakdown(totals) {
  const scored = [
    totals.critical ? `${totals.critical} critical` : null,
    totals.high ? `${totals.high} high` : null,
    totals.medium ? `${totals.medium} medium` : null,
    totals.low ? `${totals.low} low` : null,
  ].filter(Boolean);

  const parts = [];
  if (scored.length) parts.push(`${scored.join(', ')} that move the score`);
  if (totals.advisories) parts.push(`${totals.advisories} advisory`);
  return parts.join(' · ');
}

function verdict(summary) {
  if (summary.blockedCount > 0) return `${summary.blockedCount} of ${summary.urlDone} pages cannot be indexed at all`;
  if (summary.aiBlindCount > 0) return `${summary.aiBlindCount} pages are invisible to AI crawlers`;
  if (summary.avgScore >= 85) return 'no blocking problems found';
  return 'no blocking problems, but there is work to do';
}

/** A slug safe to use as a filename on any platform. */
function slug(name) {
  return String(name ?? 'scan')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'scan';
}

/**
 * The summary message. Kept under the message limit by construction rather than
 * by truncation, so a long scan name can never push the numbers off the end.
 */
export function buildSummaryMessage(summary, plan, { origin = null } = {}) {
  const lines = [
    `<b>${escapeHtml(summary.name)}</b>`,
    `${summary.urlDone} of ${summary.urlTotal} URLs · ${summary.mode} mode · avg score <b>${Math.round(summary.avgScore ?? 0)}</b>/100`,
    '',
    escapeHtml(verdict(summary)),
    '',
  ];

  if (plan?.tasks.length) {
    const t = plan.totals;
    lines.push(
      `<b>${t.tasks} ${t.tasks === 1 ? 'thing' : 'things'} to fix</b>`,
      escapeHtml(taskBreakdown(t)),
      `Fixing everything that moves the score raises the average by about <b>+${t.avgScoreGain}</b> points.`,
      '',
      '<b>Start here</b>',
    );
    for (const task of plan.tasks.slice(0, 5)) {
      // Severity is shown for advisories too. A high-severity advisory and a low
      // one are not the same thing, and collapsing both to a single mark threw
      // that away; "no score impact" carries the distinction instead.
      const mark = SEVERITY_MARK[task.severity] ?? '⚪';
      const scope = task.siteWide ? 'site-wide' : plural(task.urlCount, 'URL');
      const weight = task.scoreGain ? `+${task.scoreGain} avg score` : 'no score impact';
      lines.push(`${mark} ${escapeHtml(task.title)}\n    <i>${scope} · ${weight} · ${escapeHtml(task.effortLabel)}</i>`);
    }
    if (plan.tasks.length > 5) lines.push(`\n…and ${plan.tasks.length - 5} more in the attached document.`);
  } else {
    lines.push('Nothing to fix — every check passed on every URL.');
  }

  if (origin) lines.push('', `<a href="${escapeHtml(origin)}/#/scans/${summary.scanId}">Open the full report</a>`);

  const text = lines.join('\n');
  // Every part above is bounded except the scan name, so this only ever trims a
  // pathological name rather than losing a task.
  return text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS - 3)}...` : text;
}

/**
 * The attached document: the whole action plan, plus a header that states what
 * this tool is and is not, so a developer reading it out of context does not
 * mistake a simulation for Search Console.
 */
export function buildReportDocument(summary, plan) {
  const header = [
    `# ${summary.name}`,
    '',
    `Scanned ${summary.urlDone} of ${summary.urlTotal} URLs in ${summary.mode} mode.`,
    `Average score ${Math.round(summary.avgScore ?? 0)}/100 · median ${Math.round(summary.medianScore ?? 0)}.`,
    '',
    `- **${summary.blockedCount}** pages cannot be indexed`,
    `- **${summary.aiBlindCount}** pages are invisible to AI crawlers (under 30% raw/rendered parity)`,
    `- **${summary.cloakingCount}** pages served bots something different from a browser`,
    `- **${summary.urlFailed}** URLs failed to fetch`,
    '',
    '> Produced by a crawl simulator running locally. It sends each bot\'s user-agent',
    '> string from one machine and reports what came back — it is not the bot itself.',
    '> What Google actually did is in Search Console; what bots actually took is in',
    '> your server logs.',
    '',
    '---',
    '',
  ].join('\n');

  return header + actionPlanMarkdown(plan);
}

/** Everything needed to post a scan, assembled in one place. */
export function buildScanPost(scanId, { origin = null } = {}) {
  const summary = scanSummary(scanId);
  if (!summary) return null;

  const plan = buildActionPlan(scanId);
  const date = (summary.finishedAt ?? summary.timing?.finishedAt ?? '').slice(0, 10);

  return {
    summary: buildSummaryMessage(summary, plan, { origin }),
    filename: `${slug(summary.name)}${date ? `-${date}` : ''}-fixes.md`,
    document: plan?.tasks.length ? buildReportDocument(summary, plan) : null,
    taskCount: plan?.tasks.length ?? 0,
  };
}
