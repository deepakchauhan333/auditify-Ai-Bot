import { el, fmt } from '../util.js';
import { scoreChip } from './ui.js';

/**
 * Renders the plain-language layer over a log analysis.
 *
 * The audience is someone who has never opened an access log and does not want
 * to. Every finding leads with what it means for the site, not with the status
 * code that produced it, and each one carries a line the reader can forward to a
 * client verbatim.
 */

const SEVERITY_LABEL = {
  critical: 'Fix this first',
  high: 'Worth fixing',
  medium: 'Worth a look',
  low: 'Minor',
};

const SEVERITY_TONE = {
  critical: 'var(--crit)',
  high: 'var(--bad)',
  medium: 'var(--warn)',
  low: 'var(--fg-2)',
};

/** The headline: a score, a verdict, and how many of each severity. */
export function logVerdict(verdict) {
  if (verdict.score === null) {
    return el('div', { class: 'log-verdict' }, [
      el('div', { class: 'log-verdict-text' }, [
        el('p', { class: 'log-headline', text: verdict.headline }),
      ]),
    ]);
  }

  const counts = [
    verdict.counts.critical ? `${verdict.counts.critical} to fix first` : null,
    verdict.counts.high ? `${verdict.counts.high} worth fixing` : null,
    verdict.counts.medium ? `${verdict.counts.medium} worth a look` : null,
    verdict.counts.low ? `${verdict.counts.low} minor` : null,
  ].filter(Boolean);

  return el('div', { class: 'log-verdict' }, [
    scoreChip(verdict.score, false, { size: 56 }),
    el('div', { class: 'log-verdict-text' }, [
      el('p', { class: 'log-headline', text: verdict.headline }),
      el('p', {
        class: 'dim micro',
        text: counts.length ? counts.join(' · ') : 'Nothing needs attention.',
      }),
      verdict.stats
        ? el('p', {
          class: 'dim micro',
          text: `${fmt.int(verdict.stats.hits)} visits from ${verdict.stats.bots} bot${verdict.stats.bots === 1 ? '' : 's'}`
            + `${verdict.stats.firstSeen ? ` · ${verdict.stats.firstSeen.slice(0, 10)} to ${verdict.stats.lastSeen.slice(0, 10)}` : ''}`,
        })
        : null,
    ]),
  ]);
}

/**
 * Evidence, rendered per finding rather than as a JSON dump.
 *
 * A reader who does not know what a log is will not learn anything from
 * `{"sharePct": 9.8}`. Each shape gets a sentence and, where it helps, the
 * actual paths or addresses involved.
 */
function evidenceFor(finding) {
  const evidence = finding.evidence ?? {};
  const rows = [];

  if (evidence.sharePct !== undefined) {
    const of = evidence.spoofedHits ?? evidence.errors ?? evidence.notFound ?? evidence.redirects ?? evidence.assetHits ?? evidence.hits;
    rows.push(`${fmt.int(of)} of the visits — ${evidence.sharePct}% of everything in this file`);
  }
  if (evidence.forbidden) rows.push(`${fmt.int(evidence.forbidden)} visits refused`);
  if (evidence.rateLimited) rows.push(`${fmt.int(evidence.rateLimited)} visits told to slow down`);

  const list = [];

  if (evidence.topSources?.length) {
    list.push(['Where it came from', evidence.topSources.map(source =>
      `${source.ip} — claimed to be ${source.claimedToBe} · ${fmt.int(source.hits)} visits`)]);
  }
  if (evidence.worstPaths?.length) {
    list.push(['Pages involved', evidence.worstPaths.map(row => `${row.path} · ${fmt.int(row.hits)} times`)]);
  }
  if (evidence.bots?.length) {
    list.push(['Which bots', evidence.bots.map(row =>
      row.blocked !== undefined
        ? `${row.bot} — ${fmt.int(row.blocked)} of ${fmt.int(row.total)} visits refused`
        : `${row.bot} — ${fmt.int(row.hits)} times`)]);
  }
  if (evidence.bot) {
    list.push(['Which bot', [`${evidence.bot} — ${fmt.int(evidence.hits)} visits, ${evidence.sharePct}% of the total`]]);
  }

  if (!rows.length && !list.length) return null;

  return el('div', { class: 'log-evidence' }, [
    ...rows.map(text => el('p', { class: 'log-evidence-line mono', text })),
    ...list.map(([label, items]) => el('div', { class: 'stack-tight' }, [
      el('p', { class: 'dim micro', text: label }),
      // textContent throughout: paths and user agents come from a log file that
      // anyone on the internet can write into.
      el('ul', { class: 'log-evidence-list mono' }, items.map(text => el('li', { text }))),
    ])),
  ]);
}

/** One finding, written for someone who has never seen a log file. */
export function logFinding(finding) {
  return el('article', { class: `log-finding log-finding--${finding.severity}` }, [
    el('header', { class: 'log-finding-head' }, [
      el('span', {
        class: 'log-severity',
        style: `color:${SEVERITY_TONE[finding.severity]}`,
        text: SEVERITY_LABEL[finding.severity] ?? finding.severity,
      }),
      el('h3', { class: 'log-finding-title', text: finding.title }),
    ]),

    el('p', { class: 'log-plain', text: finding.plain }),
    el('p', { class: 'log-why', text: finding.why }),

    finding.cause ? el('p', { class: 'dim' }, [
      el('strong', { text: 'Usually because: ' }),
      finding.cause,
    ]) : null,

    evidenceFor(finding),

    el('details', { class: 'log-how' }, [
      el('summary', {}, ['How to fix it']),
      el('p', { class: 'log-fix', text: finding.fix }),
      el('ol', { class: 'log-steps' }, finding.how.map(step => el('li', { text: step }))),
      finding.verify ? el('p', { class: 'dim micro' }, [
        el('strong', { text: 'How to check it worked: ' }),
        finding.verify,
      ]) : null,
    ]),

    finding.clientNote ? el('p', { class: 'log-client-note' }, [
      el('span', { class: 'log-client-label', text: 'Send this to the client' }),
      el('span', { text: finding.clientNote }),
    ]) : null,
  ]);
}

export { SEVERITY_LABEL };
