import { el, fmt, createDisposer } from '../util.js';
import { api } from '../api.js';
import { metricCard, emptyState, notFoundState, panel, term } from '../components/ui.js';
import { notifyError } from '../components/toast.js';
import { setActiveScan } from '../store.js';

const LEVEL_LABEL = { critical: 'Critical', warn: 'Warning', info: 'Note', ok: 'Good' };
const LEVEL_ORDER = ['critical', 'warn', 'ok', 'info'];

function readableTone(pct) {
  if (pct === null || pct === undefined) return null;
  if (pct >= 99.5) return 'var(--ok)';
  return pct >= 50 ? 'var(--warn)' : 'var(--bad)';
}

function findingList(findings) {
  const sorted = [...findings].sort((a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level));
  return el('ul', { class: 'ai-findings' }, sorted.map(finding => el('li', { class: `ai-finding ai-finding--${finding.level}` }, [
    el('span', { class: 'ai-finding-level', text: LEVEL_LABEL[finding.level] ?? finding.level }),
    el('span', { text: finding.text }),
  ])));
}

/** Links a count to the URL explorer, filtered to exactly those pages for that bot. */
function countLink(scanId, bot, outcome, count) {
  if (!count) return el('span', { class: 'dim num', text: '0' });
  return el('a', {
    class: 'num',
    href: `#/scans/${scanId}/urls?botKey=${encodeURIComponent(bot.botKey)}&outcome=${outcome}`,
    text: fmt.int(count),
  });
}

function botTable(scanId, role) {
  const controlOnly = role.id === 'control';
  const head = controlOnly
    ? ['Bot', 'Company', 'Allowed by robots.txt', 'Disallowed pages']
    : ['Bot', 'Company', 'Can read', 'Readable', 'Blocked', 'Empty without JS', 'Errors'];
  const rows = role.bots.map(bot => el('tr', {}, controlOnly
    ? [
      el('td', { text: bot.name }),
      el('td', { class: 'dim', text: bot.company }),
      el('td', { class: 'num', style: `color:${readableTone(bot.readablePct)}`, text: fmt.pct(bot.readablePct) }),
      el('td', { class: 'num', text: fmt.int(bot.robotsDisallowed) }),
    ]
    : [
      el('td', { text: bot.name }),
      el('td', { class: 'dim', text: bot.company }),
      el('td', { class: 'num', style: `color:${readableTone(bot.readablePct)}`, text: fmt.pct(bot.readablePct) }),
      el('td', {}, [el('span', { class: 'progress' }, [el('i', { style: `width:${Math.max(0, Math.min(100, bot.readablePct ?? 0))}%` })])]),
      el('td', { title: bot.blocked ? `robots.txt: ${bot.robotsDisallowed} · refused by the server: ${bot.wafBlocked}` : null }, [countLink(scanId, bot, 'blocked', bot.blocked)]),
      el('td', {}, [countLink(scanId, bot, 'blind', bot.blind)]),
      el('td', {}, [countLink(scanId, bot, 'error', bot.error)]),
    ]));
  return el('div', { class: 'dt-wrap' }, [el('div', { class: 'dt-scroll' }, [
    el('table', { class: 'dt' }, [
      el('thead', {}, [el('tr', {}, head.map(label => el('th', { text: label })))]),
      el('tbody', {}, rows),
    ]),
  ])]);
}

function llmsPanel(entries) {
  if (!entries.length) return null;
  return panel('llms.txt', entries.map(entry => el('div', { class: 'stack-tight ai-llms' }, [
    el('div', {}, [
      el('strong', { text: entry.domain }),
      el('span', { class: 'dim', text: entry.present ? ` — found, ${fmt.int(entry.linkCount)} links` : ' — not found' }),
    ]),
    entry.present && entry.title ? el('div', { class: 'dim micro', text: `Title: ${entry.title}` }) : null,
    entry.present && entry.sections?.length
      ? el('div', { class: 'dim micro', text: `Sections: ${entry.sections.map(section => `${section.heading} (${section.links})`).join(', ')}` })
      : null,
    entry.problems?.length ? el('div', { class: 'micro text-warn', text: `Format issues: ${entry.problems.join(', ')}` }) : null,
    entry.servedHtml ? el('div', { class: 'micro dim', text: 'The URL answers with an HTML page instead of a text file.' }) : null,
  ])).concat(el('p', {
    class: 'dim micro',
    text: 'llms.txt is a proposed convention (llmstxt.org). No major AI provider has confirmed its crawlers read it, so it is shown for information and never affects the score.',
  })));
}

/** AI visibility — which AI crawlers can read the site, split by what they do with it. */
export async function aiVisibilityScreen({ params }) {
  const disposer = createDisposer();
  const scanId = Number(params.id);
  setActiveScan(scanId);

  let report = null;
  let missing = false;
  try {
    report = await api.aiVisibility(scanId);
  } catch (err) {
    if (err.status === 404) missing = true;
    else notifyError(err, 'Could not load the AI visibility report');
  }

  const root = el('div', { class: 'screen stack' }, [
    el('div', { class: 'screen-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'AI visibility' }),
        el('p', { class: 'dim', text: 'Which AI crawlers can read this site — and what each one does with it.' }),
      ]),
      el('a', { class: 'btn', href: `#/scans/${scanId}` }, ['Dashboard']),
    ]),
  ]);
  const result = title => ({ el: root, destroy: () => disposer.dispose(), title });

  if (missing) {
    root.append(notFoundState(`There is no scan #${scanId}. It may have been deleted.`));
    return result('Scan not found');
  }
  if (!report) {
    root.append(emptyState('The report could not be loaded. Try again in a moment.'));
    return result('AI visibility');
  }

  const llmsFound = report.llmsTxt.filter(entry => entry.present).length;
  root.append(el('div', { class: 'grid-metrics' }, [
    metricCard({
      label: 'AI answer reach',
      value: report.answerReachPct === null ? 'not tested' : fmt.pct(report.answerReachPct),
      tone: readableTone(report.answerReachPct),
      sub: 'average share of pages AI search and live-fetch crawlers can read',
      hint: 'Mean of the "can read" figure across the crawlers that feed AI answers: OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot and the rest.',
    }),
    metricCard({
      label: 'Empty without JavaScript',
      value: report.pages.jsOnly === null ? 'not measured' : `${fmt.int(report.pages.jsOnly)} / ${fmt.int(report.pages.total)}`,
      tone: report.pages.jsOnly ? 'var(--bad)' : null,
      sub: report.pages.jsOnly === null ? 'quick scans do not render pages' : 'pages AI crawlers see as blank',
    }),
    metricCard({
      label: 'nosnippet pages',
      value: fmt.int(report.pages.nosnippet),
      sub: 'not quoted in AI Overviews',
      hint: 'Pages whose robots meta tag or X-Robots-Tag header says nosnippet or max-snippet:0.',
    }),
    metricCard({
      label: 'llms.txt',
      value: report.llmsTxt.length ? `${llmsFound} of ${report.llmsTxt.length}` : 'not checked',
      sub: 'domains with one (optional)',
    }),
  ]));

  root.append(panel('What this means', [findingList(report.findings)]));

  for (const role of report.roles) {
    if (!role.bots.length) continue;
    root.append(el('section', { class: 'stack-tight' }, [
      el('h2', { class: 'section-h' }, [term(role.label, role.meaning)]),
      el('p', { class: 'dim micro', text: role.meaning }),
      botTable(scanId, role),
    ]));
  }

  const llms = llmsPanel(report.llmsTxt);
  if (llms) root.append(llms);

  return result('AI visibility');
}
