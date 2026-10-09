import { el, fmt, copyToClipboard } from '../util.js';
import { GRADE_COLORS, SEVERITY_COLORS, ENGINE_COLORS, gradeOf } from '../tokens.js';
import { notify } from './toast.js';
import { fitBadgeCount, evidenceEntries, GLOSSARY } from '../present.js';

/**
 * Blocked URLs render a BLOCKED pill rather than a number. Showing a score in a
 * summary position for a page that can never be indexed is exactly the
 * misleading output the hard-fail override exists to prevent.
 */
export function scoreChip(score, blocked, { size = 32 } = {}) {
  if (blocked) {
    return el('span', {
      class: 'score-chip score-chip--blocked',
      title: 'Hard-fail: this page cannot be indexed as-is',
    }, ['BLOCKED']);
  }
  const grade = gradeOf(score);
  const node = el('span', {
    class: 'score-chip',
    style: `color:${GRADE_COLORS[grade]};background:${GRADE_COLORS[grade]}1f;width:${size}px;height:${size}px`,
    title: `${score} / 100 — ${grade}`,
  }, [String(score ?? '—')]);
  return node;
}

export function problemBadge(code, severity, { title = null } = {}) {
  return el('span', {
    class: `badge badge--${severity ?? 'low'}`,
    title: title ?? code,
  }, [code]);
}

/**
 * Table cells show as many whole badges as fit `budget` characters (at most
 * `max`), then a `+n` overflow marker. A fixed count cut badges off mid-word —
 * "JSONI", "THIN_" — in narrower columns. `titles` maps a code to its plain
 * English title for the tooltip.
 */
export function problemBadges(problems, { max = 3, budget = Infinity, titles = null } = {}) {
  const wrap = el('span', { class: 'badge-row' });
  const label = problem => titles?.get(problem.code) ?? problem.title ?? null;
  const shown = Math.min(max, fitBadgeCount(problems.map(p => p.code), budget, max));
  for (const problem of problems.slice(0, shown)) {
    const title = label(problem);
    wrap.append(problemBadge(problem.code, problem.severity, { title: title ? `${title} (${problem.code})` : null }));
  }
  if (problems.length > shown) {
    wrap.append(el('span', {
      class: 'badge-more dim',
      title: problems.slice(shown).map(p => label(p) ?? p.code).join(', '),
    }, [`+${problems.length - shown}`]));
  }
  if (!problems.length) wrap.append(el('span', { class: 'dim' }, ['—']));
  return wrap;
}

const ENGINE_TAG = { chromium: 'JS', partial: 'JS±', none: 'RAW' };

export function botPill(bot) {
  const robotsOnly = bot.probeMode === 'robots-only';
  const tag = robotsOnly ? 'ROBOTS' : (ENGINE_TAG[bot.renderEngine] ?? 'RAW');
  return el('span', {
    class: `bot-pill${robotsOnly ? ' bot-pill--robots' : ''}`,
    title: robotsOnly ? 'Evaluated from robots.txt only — no request was made' : `${bot.name} · ${bot.renderEngine}`,
  }, [
    el('i', { class: 'dot', style: `background:${ENGINE_COLORS[bot.renderEngine] ?? 'var(--fg-3)'}` }),
    el('span', { class: 'bot-pill-name', text: bot.name }),
    el('em', { class: 'bot-pill-tag', text: tag }),
    bot.robotsCompliance === 'variable'
      ? el('span', { class: 'bot-warn', title: 'This operator has documented cases of ignoring robots.txt.' }, ['!'])
      : null,
  ]);
}

/**
 * Direction of "good" is per metric — a higher score is good, a higher blocked
 * count is not — so callers pass `goodWhen` rather than assuming up is green.
 */
export function metricCard({ label, value, sub = null, delta = null, goodWhen = 'up', tone = null, hint = null }) {
  const node = el('div', { class: 'metric-card' }, [
    el('div', { class: 'metric-label card-label' }, [label, hint ? el('span', { class: 'metric-hint', title: hint }, ['ⓘ']) : null]),
    el('div', { class: 'metric-value num', style: tone ? `color:${tone}` : null, text: value }),
  ]);
  if (delta !== null && delta !== undefined && Number.isFinite(delta) && delta !== 0) {
    const improved = goodWhen === 'up' ? delta > 0 : delta < 0;
    node.append(el('div', {
      class: `metric-delta ${improved ? 'is-good' : 'is-bad'}`,
      text: `${delta > 0 ? '▲' : '▼'} ${fmt.num(Math.abs(delta), 1)}${sub ? ` ${sub}` : ''}`,
    }));
  } else if (sub) {
    node.append(el('div', { class: 'metric-sub dim', text: sub }));
  }
  return node;
}

const PARITY_TONE = { ssr: 'var(--ok)', hybrid: 'var(--warn)', 'csr-only': 'var(--bad)' };
const PARITY_VERDICT_HELP = {
  ssr: 'Server-rendered: the raw HTML already holds the content, so every bot can read it.',
  hybrid: 'Part of the content only appears after JavaScript runs — bots that cannot run it miss that part.',
  'csr-only': 'Client-rendered: the content only exists after JavaScript runs. AI crawlers see an empty page.',
};

/**
 * Raw versus rendered content volume. This single visual communicates the
 * AI-blindness problem faster than any prose.
 */
export function parityBar({ rawWords, renderedWords, parityPct, verdict }) {
  const max = Math.max(rawWords ?? 0, renderedWords ?? 0, 1);
  const row = (label, words, colour) => el('div', { class: 'parity-row' }, [
    el('span', { class: 'parity-label', text: label }),
    el('span', { class: 'parity-track' }, [
      el('i', { style: `width:${Math.max(1, ((words ?? 0) / max) * 100)}%;background:${colour}` }),
    ]),
    el('span', { class: 'parity-value num', text: `${fmt.int(words)} words` }),
  ]);

  return el('div', { class: 'parity-bar' }, [
    row('Raw HTML', rawWords, PARITY_TONE[verdict] ?? 'var(--fg-3)'),
    row('Rendered DOM', renderedWords, 'var(--fg-3)'),
    el('div', { class: 'parity-row parity-summary' }, [
      el('span', { class: 'parity-label' }, [term('Parity', GLOSSARY.parity)]),
      el('span', { class: 'parity-track' }),
      el('span', {
        class: 'parity-value num',
        style: `color:${PARITY_TONE[verdict] ?? 'var(--fg-1)'}`,
        title: PARITY_VERDICT_HELP[verdict] ?? null,
        text: `${fmt.pct(parityPct)} · ${verdict ?? 'not rendered'}`,
      }),
    ]),
  ]);
}

export function progressBar(pct) {
  return el('span', { class: 'progress' }, [el('i', { style: `width:${Math.max(0, Math.min(100, pct ?? 0))}%` })]);
}

/**
 * A finding's plain-English title first, its code small and secondary. Codes
 * like HEAD_CLOSED_EARLY mean nothing to the person deciding what to fix; they
 * are kept for searching and for talking to whoever built the check.
 */
export function problemHeading(problem, { tag = 'span' } = {}) {
  const severity = problem.advisory ? 'low' : (problem.severity ?? 'low');
  return el('div', { class: 'problem-heading' }, [
    el(tag, { class: 'problem-title', text: problem.title ?? problem.code }),
    el('span', { class: 'problem-meta' }, [
      el('span', { class: `sev-tag sev-tag--${severity}`, text: problem.advisory ? 'advisory' : severity }),
      el('span', {
        class: 'problem-code mono',
        title: 'Check code — use it to search the docs or filter the explorer',
        text: problem.code,
      }),
    ]),
  ]);
}

/**
 * Evidence objects as labelled rows. Every value reaches the DOM as text —
 * evidence quotes titles, headers and URLs straight from crawled pages.
 */
export function evidenceList(evidence) {
  const entries = evidenceEntries(evidence);
  if (!entries.length) return null;
  return el('dl', { class: 'deflist evidence-list' }, entries.flatMap(([term, value]) => [
    el('dt', { text: term }),
    el('dd', { class: 'mono', text: value }),
  ]));
}

/** Jargon with its explanation on hover — "parity", "blind", "divergent". */
export function term(text, explanation) {
  return el('abbr', { class: 'term', title: explanation, text });
}

export function notFoundState(message, { href = '#/scans', label = 'All scans' } = {}) {
  return el('div', { class: 'empty-state not-found' }, [
    el('p', { class: 'section-h', text: 'Not found' }),
    el('p', { text: message }),
    el('a', { class: 'btn', href }, [label]),
  ]);
}

export function emptyState(message, action = null) {
  return el('div', { class: 'empty-state' }, [el('p', { text: message }), action]);
}

export function panel(title, children, actions = null) {
  return el('section', { class: 'panel' }, [
    el('header', {}, [el('h2', { class: 'section-h', text: title }), actions]),
    ...[].concat(children),
  ]);
}

export function copyButton(text, label = 'Copy') {
  return el('button', {
    class: 'btn btn--ghost btn--sm',
    onclick: async () => {
      const copied = await copyToClipboard(text);
      if (copied) notify.ok('Copied to clipboard');
      else notify.error('Could not access the clipboard');
    },
  }, [label]);
}

export function severityColor(severity) {
  return SEVERITY_COLORS[severity] ?? 'var(--fg-1)';
}
