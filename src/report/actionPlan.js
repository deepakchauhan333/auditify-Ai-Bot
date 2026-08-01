import { problemAggregate, problemSampleUrls } from '../db/queries/analytics.js';
import { getScan } from '../db/queries/scans.js';
import { countUrls } from '../db/queries/urls.js';
import { PROBLEM_DEFS, ADVISORY_CODE_SET, SITE_FINDING_CODE_SET } from '../scoring/problemDetector.js';

const SEVERITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };

const EFFORT_LABEL = {
  low: 'Under an hour',
  medium: 'Half a day',
  high: 'A sprint task',
};

/**
 * A search link rather than a deep documentation link: doc URLs get restructured
 * and a 404 in a report handed to a developer is worse than no link. A search
 * query for the exact problem always resolves to current material.
 */
function searchUrl(query) {
  return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
}

function parseJson(value, fallback) {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Turns a scan's findings into an ordered list of things to do.
 *
 * Ordering is deliberately explainable rather than a tuned formula: scored
 * problems before advisories, then by severity, then by the points recoverable
 * across the scan, then by how many URLs are affected. A developer can look at
 * the list and see why item 3 is above item 4.
 */
export function buildActionPlan(scanId, { sampleUrls = 5 } = {}) {
  const scan = getScan(scanId);
  if (!scan) return null;

  const urlTotal = countUrls(scanId) || scan.urlTotal || 0;
  const rows = problemAggregate(scanId);

  const tasks = rows
    .map(row => {
      const definition = PROBLEM_DEFS[row.code];
      if (!definition) return null;
      const advisory = ADVISORY_CODE_SET.has(row.code);
      const siteFinding = SITE_FINDING_CODE_SET.has(row.code);

      return {
        code: row.code,
        title: definition.title,
        severity: row.severity,
        advisory,
        siteFinding,
        // Whether fixing it moves the 0-100 score. Site findings and advisories
        // are real work with no score attached, and saying so is clearer than
        // showing "+0".
        scoreImpact: !advisory,
        category: row.category,
        effort: definition.effort ?? 'medium',
        effortLabel: EFFORT_LABEL[definition.effort ?? 'medium'],

        what: definition.title,
        why: definition.why,
        cause: definition.cause ?? null,
        fix: definition.fix,
        how: definition.how ?? [],
        verify: definition.verify ?? null,
        impact: definition.impact ?? null,

        urlCount: row.urlCount,
        occurrences: row.occurrences,
        urlSharePct: urlTotal ? Number(((row.urlCount / urlTotal) * 100).toFixed(1)) : 0,

        // Points lost summed over every affected URL. Useful for ranking, but
        // meaningless to show on its own — "30,461 points" against a 0–100 scale
        // reads as a bug.
        pointsRecoverable: advisory ? 0 : (row.pointsRecoverable ?? 0),
        // What a reader actually wants: how far the scan's average score moves
        // if this is fixed everywhere it occurs.
        scoreGain: advisory || !urlTotal ? 0 : Number(((row.pointsRecoverable ?? 0) / urlTotal).toFixed(1)),
        // And what each affected page individually gets back.
        pointsPerUrl: advisory || !row.urlCount ? 0 : Number(((row.pointsRecoverable ?? 0) / row.urlCount).toFixed(1)),
        siteWide: urlTotal > 1 && row.urlCount === urlTotal,

        // How the finding held up under independent re-checking. `checked: 0`
        // means it was not re-verifiable with a plain request, not that it failed.
        verification: {
          checked: (row.confirmed ?? 0) + (row.flaky ?? 0) + (row.notReproduced ?? 0),
          confirmed: row.confirmed ?? 0,
          flaky: row.flaky ?? 0,
          notReproduced: row.notReproduced ?? 0,
        },

        evidence: parseJson(row.evidenceJson, {}),
        sampleUrls: problemSampleUrls(scanId, row.code, sampleUrls),
        searchUrl: searchUrl(definition.searchQuery ?? `${row.code} SEO fix`),
      };
    })
    .filter(Boolean)
    // Severity leads. A high-severity structural finding such as an orphan page
    // carries no points, but ranking it below a low-severity title-length issue
    // purely because points break the tie would be the wrong advice.
    .sort(
      (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
        || b.pointsRecoverable - a.pointsRecoverable
        || b.urlCount - a.urlCount
        || a.code.localeCompare(b.code),
    )
    .map((task, index) => ({ ...task, rank: index + 1 }));

  const scored = tasks.filter(task => !task.advisory);
  return {
    scanId,
    scanName: scan.name,
    urlTotal,
    totals: {
      tasks: tasks.length,
      scored: scored.length,
      advisories: tasks.length - scored.length,
      critical: scored.filter(t => t.severity === 'critical').length,
      high: scored.filter(t => t.severity === 'high').length,
      medium: scored.filter(t => t.severity === 'medium').length,
      low: scored.filter(t => t.severity === 'low').length,
      pointsRecoverable: Number(scored.reduce((sum, t) => sum + t.pointsRecoverable, 0).toFixed(2)),
      // Capped at 100: a scan already at 68 cannot gain 60 points.
      avgScoreGain: Number(Math.min(
        100,
        scored.reduce((sum, t) => sum + t.scoreGain, 0),
      ).toFixed(1)),
      siteWide: tasks.filter(t => t.siteWide).length,
    },
    tasks,
  };
}

/** Markdown for pasting straight into a ticket, a PR description or Slack. */
export function actionPlanMarkdown(plan) {
  if (!plan) return '';
  const lines = [
    `# Crawlability fixes — ${plan.scanName}`,
    '',
    `${plan.totals.tasks} tasks across ${plan.urlTotal} URLs · `
    + `${plan.totals.critical} critical · ${plan.totals.high} high · `
    + `fixing everything scored here raises the average score by about ${plan.totals.avgScoreGain} points`,
    '',
  ];

  for (const task of plan.tasks) {
    const tags = [
      task.advisory ? 'advisory' : task.severity,
      task.effortLabel,
      task.siteWide ? 'site-wide' : `${task.urlCount} URL${task.urlCount === 1 ? '' : 's'}`,
    ];
    lines.push(
      `## ${task.rank}. ${task.title}`,
      '',
      `\`${task.code}\` · ${tags.join(' · ')}`
      + (task.scoreGain ? ` · +${task.scoreGain} avg score, +${task.pointsPerUrl} per affected page` : ''),
      '',
      `**Why it matters** — ${task.why}`,
      '',
    );
    if (task.cause) lines.push(`**Why it happens** — ${task.cause}`, '');
    if (task.how.length) {
      lines.push('**How to fix**', '');
      task.how.forEach((step, index) => lines.push(`${index + 1}. ${step}`));
      lines.push('');
    }
    if (task.verify) lines.push(`**Verify** — \`${task.verify}\``, '');
    if (task.sampleUrls.length) {
      lines.push('**Affected URLs**', '');
      task.sampleUrls.forEach(sample => lines.push(`- ${sample.url}`));
      if (task.urlCount > task.sampleUrls.length) {
        lines.push(`- …and ${task.urlCount - task.sampleUrls.length} more`);
      }
      lines.push('');
    }
    lines.push(`[Search for guidance](${task.searchUrl})`, '');
  }
  return lines.join('\n');
}

export const ACTION_PLAN_COLUMNS = [
  'rank', 'code', 'title', 'severity', 'advisory', 'category', 'effort',
  'urls_affected', 'url_share_pct', 'occurrences', 'avg_score_gain', 'points_per_affected_url',
  'why', 'cause', 'how', 'verify', 'sample_urls', 'search_url',
];

/** One row per task, for a spreadsheet a team can assign and tick off. */
export function actionPlanRows(plan) {
  if (!plan) return [];
  return plan.tasks.map(task => [
    task.rank,
    task.code,
    task.title,
    task.advisory ? 'advisory' : task.severity,
    task.advisory ? 'yes' : 'no',
    task.category,
    task.effort,
    task.urlCount,
    task.urlSharePct,
    task.occurrences,
    task.scoreGain,
    task.pointsPerUrl,
    task.why,
    task.cause ?? '',
    task.how.map((step, index) => `${index + 1}. ${step}`).join(' '),
    task.verify ?? '',
    task.sampleUrls.map(sample => sample.url).join(' '),
    task.searchUrl,
  ]);
}
