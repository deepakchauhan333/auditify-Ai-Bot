import { el, fmt, createDisposer } from '../util.js';
import { api } from '../api.js';
import { emptyState, panel } from '../components/ui.js';
import { logVerdict, logFinding } from '../components/logFindings.js';
import { notify, notifyError } from '../components/toast.js';

const VERDICT_TONE = {
  verified: 'var(--ok)',
  spoofed: 'var(--bad)',
  unverified: 'var(--warn)',
  'n/a': 'var(--fg-3)',
};

/**
 * S9 — Log analyzer. The simulator says what a bot *would* get; the log says
 * what bots *actually took*. The never-crawled join closes that loop.
 */
export async function logsScreen({ query, navigate }) {
  const disposer = createDisposer();
  const root = el('div', { class: 'screen stack' });

  let analyses = [];
  try {
    analyses = (await api.logs()).items;
  } catch (err) {
    notifyError(err, 'Could not load log analyses');
  }

  const detailHost = el('div', { class: 'stack' });

  const fileInput = el('input', { class: 'input', type: 'file', accept: '.log,.txt,.gz' });
  const pathInput = el('input', { class: 'input', type: 'text', placeholder: 'C:\\logs\\access.log' });
  const uploadStatus = el('p', { class: 'dim mono' });

  async function runAnalysis(promise, label) {
    uploadStatus.textContent = `Analysing ${label}… this streams the file, so large logs are fine.`;
    try {
      const result = await promise;
      notify.ok(`Parsed ${fmt.int(result.parsed)} lines`, `${fmt.int(result.botHits)} bot hits`);
      analyses = (await api.logs()).items;
      renderList();
      await showDetail(result.analysisId);
      uploadStatus.textContent = '';
    } catch (err) {
      notifyError(err, 'Log analysis failed');
      uploadStatus.textContent = '';
    }
  }

  disposer.listen(fileInput, 'change', () => {
    const file = fileInput.files?.[0];
    if (file) runAnalysis(api.uploadLog(file), file.name);
  });

  const pathBtn = el('button', { class: 'btn' }, ['Analyse file on this machine']);
  disposer.listen(pathBtn, 'click', () => {
    const path = pathInput.value.trim();
    if (path) runAnalysis(api.analyzeLogPath(path), path);
  });

  const list = el('div', { class: 'log-list' });
  function renderList() {
    list.replaceChildren();
    if (!analyses.length) {
      list.append(emptyState('No logs analysed yet.'));
      return;
    }
    for (const analysis of analyses) {
      list.append(el('button', { class: 'log-item', onclick: () => showDetail(analysis.id) }, [
        el('span', { class: 'log-item-name', text: analysis.name }),
        el('span', { class: 'dim mono', text: `${fmt.int(analysis.line_count)} lines · ${fmt.relative(analysis.created_at)}` }),
      ]));
    }
  }

  async function showDetail(id) {
    detailHost.replaceChildren(el('p', { class: 'dim', text: 'Loading…' }));
    let analysis;
    try {
      analysis = await api.log(id);
    } catch (err) {
      notifyError(err);
      detailHost.replaceChildren(emptyState('That analysis could not be loaded.'));
      return;
    }

    const { summary } = analysis;
    const perBot = summary.perBot ?? [];

    const botRows = perBot.map(row => el('tr', {}, [
      el('td', { class: 'mono', text: row.name ?? row.botKey }),
      el('td', { class: 'ta-right num', text: fmt.int(row.hits) }),
      el('td', { class: 'ta-right num', style: `color:${VERDICT_TONE.verified}`, text: fmt.int(row.verified) }),
      el('td', { class: 'ta-right num', style: `color:${VERDICT_TONE.spoofed}`, text: fmt.int(row.spoofed) }),
      el('td', { class: 'ta-right num', style: `color:${VERDICT_TONE.unverified}`, text: fmt.int(row.unverified) }),
      el('td', { class: 'ta-right num', text: fmt.int(row.distinctPaths) }),
    ]));

    const scanSelect = el('select', { class: 'input input--sm' }, [el('option', { value: '' }, ['Choose a scan…'])]);
    try {
      for (const scan of (await api.scans({ limit: 50 })).items) {
        if (scan.urlDone > 0) scanSelect.append(el('option', { value: String(scan.id) }, [`#${scan.id} ${scan.name}`]));
      }
    } catch {
      // The join is optional; the rest of the report still works.
    }

    const neverHost = el('div');
    disposer.listen(scanSelect, 'change', async () => {
      if (!scanSelect.value) return;
      neverHost.replaceChildren(el('p', { class: 'dim', text: 'Joining…' }));
      try {
        const result = await api.neverCrawled(id, Number(scanSelect.value), 200);
        neverHost.replaceChildren(
          el('p', { class: 'mono', text: `${fmt.int(result.neverCrawled)} of ${fmt.int(result.totalUrls)} scanned URLs never appear in this log.` }),
          el('table', { class: 'dt dt--compact' }, [
            el('thead', {}, [el('tr', {}, ['URL', 'Score', 'Parity'].map(header => el('th', { scope: 'col' }, [header])))]),
            el('tbody', {}, result.items.slice(0, 200).map(item => el('tr', {}, [
              el('td', { class: 'mono ellipsis', title: item.url, text: item.url }),
              el('td', { class: 'ta-right num', text: item.score === null ? '—' : String(item.score) }),
              el('td', { class: 'mono dim', text: item.parityVerdict ?? '—' }),
            ]))),
          ]),
        );
      } catch (err) {
        notifyError(err, 'Never-crawled join failed');
        neverHost.replaceChildren();
      }
    });

    let verdict = null;
    try {
      verdict = await api.logFindings(id);
    } catch (err) {
      notifyError(err, 'Could not read the log findings');
    }

    detailHost.replaceChildren(
      panel(analysis.name, el('div', { class: 'stack' }, [
        el('p', { class: 'dim mono', text: `${fmt.int(analysis.lineCount)} lines · ${analysis.dateFrom ?? '—'} → ${analysis.dateTo ?? '—'}` }),
        verdict ? logVerdict(verdict) : null,
      ])),

      ...(verdict?.findings.length ? [panel(
        `What this means (${verdict.findings.length})`,
        el('div', { class: 'stack' }, verdict.findings.map(logFinding)),
      )] : []),

      ...(verdict && !verdict.findings.length && verdict.score !== null ? [panel(
        'What this means',
        el('p', { text: 'Nothing is wrong. Bots are reaching this site, getting real pages, and nobody is impersonating them.' }),
      )] : []),

      panel('The numbers behind it', el('div', { class: 'grid-metrics' }, [
        metricTile('Bot visits', fmt.int(summary.totals?.hits)),
        metricTile('Fake bots', fmt.int(summary.totals?.spoofed), summary.totals?.spoofed ? 'var(--bad)' : null),
        metricTile('Distinct addresses', fmt.int(summary.totals?.distinctIps)),
        metricTile('Bots seen', fmt.int(perBot.length)),
      ])),

      panel('Per bot', perBot.length
        ? el('table', { class: 'dt dt--compact' }, [
          el('thead', {}, [el('tr', {}, ['Bot', 'Hits', 'Verified', 'Spoofed', 'Unverified', 'Paths'].map(header =>
            el('th', { scope: 'col', class: header === 'Bot' ? null : 'ta-right' }, [header])))]),
          el('tbody', {}, botRows),
        ])
        : emptyState('No recognised bot traffic in this log.')),

      panel('Never crawled', el('div', { class: 'stack' }, [
        el('p', { class: 'dim micro', text: 'URLs a scan covered that no bot in this log has ever requested. This is the most actionable output in the tool.' }),
        scanSelect,
        neverHost,
      ])),
    );
  }

  renderList();
  if (query.id) await showDetail(Number(query.id));

  root.append(
    el('h1', { class: 'page-title', text: 'Log analyzer' }),
    panel('Analyse an access log', el('div', { class: 'stack' }, [
      el('p', { class: 'dim micro', text: 'Apache or Nginx combined format, plain or gzipped. Claimed Googlebot, Bingbot, Yandex and Applebot hits are reverse-DNS verified and forward-confirmed.' }),
      fileInput,
      el('div', { class: 'row' }, [pathInput, pathBtn]),
      uploadStatus,
    ])),
    panel('Analyses', list),
    detailHost,
  );

  return { el: root, destroy: () => disposer.dispose(), title: 'Log analyzer' };
}

function metricTile(label, value, tone = null) {
  return el('div', { class: 'metric-card' }, [
    el('div', { class: 'metric-label card-label', text: label }),
    el('div', { class: 'metric-value num', style: tone ? `color:${tone}` : null, text: value }),
  ]);
}
