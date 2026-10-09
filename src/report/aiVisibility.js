import { getDb } from '../db/index.js';

/**
 * AI visibility: which AI crawlers can read this site, grouped by what they do
 * with it. The grouping is the point — blocking GPTBot (model training) is a
 * common, deliberate choice that costs nothing in ChatGPT search, while
 * blocking OAI-SearchBot removes the site from ChatGPT search results. A flat
 * "AI bots blocked: 3" cannot tell those apart.
 *
 * Roles follow each company's own documentation (docs/BOTS.md §3).
 */
export const AI_ROLES = Object.freeze({
  training: { label: 'Model training', meaning: 'Collects text to train future models. Blocking it does not hide you from AI answers.' },
  search: { label: 'AI search index', meaning: 'Builds the index an assistant searches when answering. Blocked here means not cited in its answers.' },
  'user-fetch': { label: 'Live fetch for a user', meaning: 'Fetches a page the moment a user asks the assistant about it.' },
  control: { label: 'Control token only', meaning: 'Has no crawler of its own; robots.txt tells the company whether content its search crawler fetched may be used for AI.' },
});

const ROLE_OF = {
  gptbot: 'training', claudebot: 'training', 'meta-externalagent': 'training', bytespider: 'training',
  ccbot: 'training', 'cohere-ai': 'training', diffbot: 'training',
  'oai-searchbot': 'search', 'claude-searchbot': 'search', perplexitybot: 'search', amazonbot: 'search',
  'chatgpt-user': 'user-fetch', 'claude-user': 'user-fetch', 'perplexity-user': 'user-fetch', 'mistralai-user': 'user-fetch',
  'google-extended': 'control', 'applebot-extended': 'control',
};

export const roleOf = botKey => ROLE_OF[botKey] ?? 'training';

const BOT_SQL = `
  SELECT b.bot_key AS botKey, bt.name, bt.company, bt.probe_mode AS probeMode,
         COUNT(*) AS probed,
         SUM(b.outcome = 'ok') AS ok,
         SUM(b.outcome = 'blocked') AS blocked,
         SUM(b.outcome = 'blind') AS blind,
         SUM(b.outcome = 'divergent') AS divergent,
         SUM(b.outcome = 'error') AS error,
         SUM(b.robots_verdict = 'disallowed') AS robotsDisallowed,
         SUM(b.flags_json LIKE '%"WAF_BLOCK"%') AS wafBlocked
  FROM bot_results b JOIN bots bt ON bt.key = b.bot_key
  WHERE b.scan_id = ? AND bt.tier = 'ai' AND b.outcome != 'skipped'
  GROUP BY b.bot_key
  ORDER BY bt.sort_order, b.bot_key`;

const DIRECTIVES = "(COALESCE(meta_robots, '') || ' ' || COALESCE(x_robots_tag, ''))";
const PAGES_SQL = `
  SELECT COUNT(*) AS pages,
         SUM(parity_verdict = 'csr-only') AS jsOnly,
         SUM(parity_verdict IS NOT NULL) AS parityMeasured,
         SUM(${DIRECTIVES} LIKE '%nosnippet%' OR ${DIRECTIVES} LIKE '%max-snippet:0%') AS nosnippet,
         SUM(${DIRECTIVES} LIKE '%noai%') AS noai
  FROM url_results WHERE scan_id = ?`;

const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;
const pct = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : null);

function botRow(row) {
  const role = roleOf(row.botKey);
  const controlOnly = row.probeMode === 'robots-only';
  return {
    ...row,
    role,
    // A control token is never fetched; "readable" for it means robots.txt permits the use.
    readablePct: controlOnly ? pct(row.probed - row.robotsDisallowed, row.probed) : pct(row.ok, row.probed),
    disallowedPct: pct(row.robotsDisallowed, row.probed),
  };
}

function findingsFor(bots, pages, llmsTxt) {
  const findings = [];
  if (!bots.length) {
    findings.push({
      level: 'warn',
      text: 'No AI crawlers were tested in this scan, so there is nothing to report about AI visibility. Run a scan with the AI bots selected.',
    });
  }
  const answerBots = bots.filter(bot => bot.role === 'search' || bot.role === 'user-fetch');
  const trainingBots = bots.filter(bot => bot.role === 'training');

  // One finding per distinct cause, naming every bot it affects. Eight copies of
  // "can read 93.8% — 1 page needs JavaScript" read as eight problems.
  const groups = new Map();
  for (const bot of answerBots.filter(entry => entry.readablePct !== null && entry.readablePct < 100)) {
    const reasons = [];
    if (bot.robotsDisallowed) reasons.push(`robots.txt blocks ${plural(bot.robotsDisallowed, 'page')}`);
    if (bot.wafBlocked) reasons.push(`the server refuses ${plural(bot.wafBlocked, 'page')}`);
    if (bot.blind) reasons.push(`${plural(bot.blind, 'page')} ${bot.blind === 1 ? 'shows' : 'show'} no content without JavaScript`);
    const key = `${bot.readablePct}|${reasons.join(',')}`;
    if (!groups.has(key)) groups.set(key, { pct: bot.readablePct, reasons, bots: [] });
    groups.get(key).bots.push(bot);
  }
  for (const group of groups.values()) {
    const names = group.bots.map(bot => `${bot.name} (${bot.company})`).join(', ');
    const companies = [...new Set(group.bots.map(bot => bot.company))].join(', ');
    findings.push({
      level: group.pct < 50 ? 'critical' : 'warn',
      botKeys: group.bots.map(bot => bot.botKey),
      text: `${group.bots.length === 1 ? names : `${group.bots.length} AI answer crawlers — ${names} —`} can read ${group.pct}% of pages`
        + `${group.reasons.length ? `: ${group.reasons.join(', ')}` : ''}. Pages they cannot read will not be cited in answers from ${companies}.`,
    });
  }

  const trainingBlocked = trainingBots.filter(bot => bot.robotsDisallowed === bot.probed && bot.probed > 0);
  const answersOpen = answerBots.length && answerBots.every(bot => !bot.robotsDisallowed);
  if (trainingBlocked.length && answersOpen) {
    findings.push({
      level: 'info',
      text: `robots.txt blocks ${trainingBlocked.map(bot => bot.name).join(', ')} (model training) while every AI search and live-fetch crawler is allowed. That is a common, deliberate setup: content stays out of training data but can still be cited.`,
    });
  }

  for (const bot of bots.filter(entry => entry.role === 'control' && entry.robotsDisallowed)) {
    findings.push({
      level: 'info',
      botKey: bot.botKey,
      text: `${bot.name} is disallowed on ${bot.disallowedPct}% of pages: ${bot.company} may not use that content for its AI products, though its search crawler still indexes it.`,
    });
  }

  if (!pages.parityMeasured && pages.pages) {
    findings.push({
      level: 'info',
      text: 'This scan did not render pages (quick mode), so it cannot tell which pages need JavaScript to show content — the biggest reason AI crawlers see nothing. Run a Standard scan to find out.',
    });
  }
  if (pages.jsOnly) {
    findings.push({
      level: 'critical',
      text: `${pages.jsOnly} of ${pages.pages} ${pages.jsOnly === 1 ? 'page shows its' : 'pages show their'} content only after JavaScript runs. None of the AI crawlers in this tool run JavaScript, so to all of them these pages are empty.`,
    });
  }
  if (pages.nosnippet) {
    findings.push({
      level: 'warn',
      text: `${pages.nosnippet} pages carry nosnippet or max-snippet:0. Google will not quote them in AI Overviews or AI Mode, and other assistants may honour it too.`,
    });
  }

  for (const entry of llmsTxt) {
    findings.push(entry.present
      ? { level: 'info', text: `${entry.domain} has an llms.txt with ${entry.linkCount} links${entry.problems?.length ? ` (issues: ${entry.problems.join(', ')})` : ''}. It is a proposed convention; no major AI provider has confirmed its crawlers read it.` }
      : { level: 'info', text: `${entry.domain} has no llms.txt${entry.servedHtml ? ' (the URL returns an HTML page instead)' : ''}. Optional: it is a proposed convention that no major AI provider has confirmed using.` });
  }

  if (bots.length && !findings.some(finding => finding.level === 'critical' || finding.level === 'warn')) {
    findings.unshift({ level: 'ok', text: 'Every AI search and live-fetch crawler tested can read every page.' });
  }
  return findings;
}

export function aiVisibilityReport(scanId) {
  const db = getDb();
  const bots = db.prepare(BOT_SQL).all(scanId).map(botRow);
  const pages = db.prepare(PAGES_SQL).get(scanId);
  const llmsTxt = db
    .prepare('SELECT domain, llms_txt_json FROM domains WHERE scan_id = ? AND llms_txt_json IS NOT NULL ORDER BY domain')
    .all(scanId)
    .map(row => ({ domain: row.domain, ...JSON.parse(row.llms_txt_json) }));

  const fetchingAnswerBots = bots.filter(bot => (bot.role === 'search' || bot.role === 'user-fetch') && bot.probeMode !== 'robots-only');
  const answerReachPct = fetchingAnswerBots.length
    ? Math.round(fetchingAnswerBots.reduce((sum, bot) => sum + (bot.readablePct ?? 0), 0) / fetchingAnswerBots.length * 10) / 10
    : null;

  const roles = Object.entries(AI_ROLES).map(([id, role]) => ({
    id, ...role, bots: bots.filter(bot => bot.role === id),
  }));

  return {
    scanId,
    pages: {
      total: pages.pages,
      // Null, not 0, when nothing was rendered: "no JS-only pages" would be a claim the scan cannot make.
      jsOnly: pages.parityMeasured ? pages.jsOnly ?? 0 : null,
      nosnippet: pages.nosnippet ?? 0,
      noai: pages.noai ?? 0,
    },
    answerReachPct,
    roles,
    llmsTxt,
    findings: findingsFor(bots, { ...pages, jsOnly: pages.jsOnly ?? 0, nosnippet: pages.nosnippet ?? 0, parityMeasured: pages.parityMeasured ?? 0 }, llmsTxt),
  };
}
