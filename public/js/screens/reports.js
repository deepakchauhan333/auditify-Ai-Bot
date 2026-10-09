import { el, fmt, createDisposer } from '../util.js';
import { api } from '../api.js';
import { emptyState, panel } from '../components/ui.js';
import { notify, notifyError } from '../components/toast.js';
import { setActiveScan } from '../store.js';

// No size estimates: per-URL guesses ran 2-8x under the real files, and a
// wrong number is worse than none.
const EXPORTS = [
  {
    kind: 'pdf', label: 'PDF report', badge: 'For sharing',
    detail: 'Printed from the HTML report — scores, bot matrix and the full action plan',
  },
  {
    kind: 'issues.csv', label: 'Every issue (CSV)', badge: 'One row per finding',
    detail: 'Severity, URL, what we found and the numbered fix — the list you hand over',
  },
  {
    kind: 'tasks.csv', label: 'Action plan (CSV)', badge: 'For your devs',
    detail: 'One row per task: what, why, numbered fix, affected URLs, search link',
  },
  {
    kind: 'md', label: 'Action plan (Markdown)', badge: 'For Jira / Slack',
    detail: 'Paste straight into a ticket or a PR description',
  },
  {
    kind: 'html', label: 'Standalone HTML', detail: 'Self-contained, opens offline with no server',
  },
  { kind: 'csv', label: 'URLs (CSV)', detail: 'One row per URL, 36 columns' },
  { kind: 'bots.csv', label: 'Bot matrix (CSV)', detail: 'One row per URL × bot' },
  { kind: 'json', label: 'Full JSON', detail: 'Every detail payload, nested' },
];

/** S8 — Reports and exports. */
export async function reportsScreen({ params }) {
  const disposer = createDisposer();
  const scanId = Number(params.id);
  setActiveScan(scanId);

  let scan;
  let settings = null;
  try {
    [scan, settings] = await Promise.all([
      api.scan(scanId),
      api.settings().catch(err => {
        notifyError(err, 'Could not read whether PageSpeed is enabled');
        return null;
      }),
    ]);
  } catch (err) {
    notifyError(err, 'Could not load this scan');
    return { el: emptyState('That scan could not be loaded.'), destroy: () => disposer.dispose(), title: 'Reports' };
  }

  const urlCount = scan.urlDone || scan.urlTotal || 0;

  const exportCards = EXPORTS.map(entry => el('a', {
    class: 'export-card',
    href: api.exportUrl(scanId, entry.kind),
    download: '',
  }, [
    el('span', { class: 'export-head' }, [
      el('span', { class: 'export-label', text: entry.label }),
      entry.badge ? el('em', { class: 'export-badge', text: entry.badge }) : null,
    ]),
    el('span', { class: 'export-detail dim', text: entry.detail }),
  ]));

  const rescoreBtn = el('button', { class: 'btn' }, ['Rescore with current weights']);
  disposer.listen(rescoreBtn, 'click', async () => {
    rescoreBtn.disabled = true;
    try {
      const result = await api.rescoreScan(scanId);
      notify.ok(
        `Rescored ${fmt.int(result.updated)} URLs`,
        `average ${fmt.num(result.avgScoreBefore, 1)} → ${fmt.num(result.avgScoreAfter, 1)}`,
      );
    } catch (err) {
      notifyError(err, 'Rescore failed');
    } finally {
      rescoreBtn.disabled = false;
    }
  });

  // Off is the default. Offering the button anyway just produced a server error.
  const psiEnabled = settings?.config?.psi?.enabled === true;
  const psiBtn = el('button', {
    class: 'btn btn--ghost',
    disabled: !psiEnabled,
    title: psiEnabled ? 'Fetch Core Web Vitals for up to 25 URLs' : 'Enable PageSpeed in Settings → Safety first',
  }, ['Fetch Core Web Vitals (PageSpeed)']);
  const psiHint = psiEnabled
    ? null
    : el('span', { class: 'dim micro' }, ['PageSpeed is off. ', el('a', { href: '#/settings' }, ['Enable PageSpeed in Settings']), ' to fetch Core Web Vitals.']);
  disposer.listen(psiBtn, 'click', async () => {
    psiBtn.disabled = true;
    try {
      const result = await api.psiScan(scanId, 25);
      notify.ok(`PageSpeed: ${result.updated} updated`, result.stoppedEarly ?? `${result.skipped} still fresh`);
    } catch (err) {
      notifyError(err, 'PageSpeed enrichment is off or unavailable');
    } finally {
      psiBtn.disabled = !psiEnabled;
    }
  });

  const root = el('div', { class: 'screen stack' }, [
    el('div', { class: 'screen-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'Reports' }),
        el('p', { class: 'dim mono', text: `${scan.name} · ${fmt.int(urlCount)} URLs` }),
      ]),
      el('a', { class: 'btn', href: `#/scans/${scanId}` }, ['Dashboard']),
    ]),

    panel('Export', el('div', { class: 'export-grid' }, exportCards)),

    panel('Actions', el('div', { class: 'row row-gap-4 report-actions' }, [rescoreBtn, psiBtn, psiHint])),

    panel('About these exports', el('div', { class: 'stack' }, [
      el('p', { class: 'dim', text: 'The standalone HTML report inlines its CSS, its charting library and its data. It opens from the filesystem with the network disabled — nothing in it reaches out.' }),
      el('p', { class: 'dim', text: 'Rescoring recomputes every score from the facts already stored, using the current weights. It never re-crawls.' }),
      el('p', { class: 'dim', text: 'PageSpeed Insights is the one optional feature that contacts an external service. It is off by default and never affects the score.' }),
    ])),
  ]);

  return { el: root, destroy: () => disposer.dispose(), title: 'Reports' };
}
