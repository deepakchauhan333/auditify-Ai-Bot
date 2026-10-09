import { el, fmt, createDisposer } from '../util.js';
import { api } from '../api.js';
import { setActiveScan } from '../store.js';
import { metricCard, scoreChip, problemBadge, emptyState, panel } from '../components/ui.js';
import { distributionChart, problemsChart } from '../components/chart.js';
import { createBotMatrix } from '../components/matrix.js';
import { createTable } from '../components/table.js';
import { openUrlDrawer } from './urlDetail.js';
import { topFixesPanel } from './actionPlan.js';
import { TOKENS, GRADE_COLORS, gradeOf } from '../tokens.js';
import { notifyError } from '../components/toast.js';

/** S1 — Dashboard. Metric row, distribution, top problems, bot matrix, worst 20. */
export async function dashboardScreen({ params, navigate }) {
  const disposer = createDisposer();
  const scanId = Number(params.id);
  setActiveScan(scanId);

  const root = el('div', { class: 'screen stack' });

  let scan;
  let summary;
  try {
    [scan, summary] = await Promise.all([api.scan(scanId), api.summary(scanId)]);
  } catch (err) {
    notifyError(err, 'Could not load this scan');
    root.append(emptyState('That scan could not be loaded.', el('a', { class: 'btn', href: '#/scans' }, ['All scans'])));
    return { el: root, destroy: () => disposer.dispose(), title: 'Dashboard' };
  }

  if (!summary || scan.urlDone === 0) {
    root.append(
      el('h1', { class: 'page-title', text: scan.name }),
      emptyState(
        scan.status === 'created'
          ? 'This scan has not started yet.'
          : 'No results yet — the scan is still working through its first URLs.',
        scan.status === 'created'
          ? el('button', {
            class: 'btn btn--primary',
            onclick: async () => {
              try {
                await api.startScan(scanId);
                navigate(`/scans/${scanId}/progress`);
              } catch (err) {
                notifyError(err);
              }
            },
          }, ['Start scan'])
          : el('a', { class: 'btn', href: `#/scans/${scanId}/progress` }, ['Watch progress']),
      ),
    );
    return { el: root, destroy: () => disposer.dispose(), title: scan.name };
  }

  const avgTone = summary.avgScore === null ? null : GRADE_COLORS[gradeOf(summary.avgScore)];

  root.append(
    el('div', { class: 'screen-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: scan.name }),
        el('p', { class: 'dim mono', text: `${scan.mode} mode · ${fmt.int(scan.urlDone)} of ${fmt.int(scan.urlTotal)} URLs · weights v${scan.weightsVersion}` }),
      ]),
      el('div', { class: 'row' }, [
        el('a', { class: 'btn', href: `#/scans/${scanId}/urls` }, ['URL explorer']),
        el('a', {
          class: 'btn',
          href: `#/scans/${scanId}/data`,
          title: 'Titles, meta descriptions, H1s, canonicals, status codes and more — one tab per field, with CSV export',
        }, ['Data']),
        el('a', { class: 'btn', href: `#/scans/${scanId}/ai` }, ['AI visibility']),
        el('a', { class: 'btn', href: `#/scans/${scanId}/structure` }, ['Site structure']),
        el('a', { class: 'btn', href: `#/scans/${scanId}/reports` }, ['Export']),
      ]),
    ]),

    el('div', { class: 'grid-metrics' }, [
      metricCard({
        label: 'Average score',
        value: summary.avgScore === null ? '—' : String(Math.round(summary.avgScore)),
        sub: `median ${fmt.int(summary.medianScore)}`,
        tone: avgTone,
      }),
      metricCard({
        label: 'Blocked',
        value: fmt.int(summary.blockedCount),
        sub: 'cannot be indexed',
        tone: summary.blockedCount ? TOKENS.bad : null,
        hint: 'robots.txt disallow, noindex, or a 4xx status',
      }),
      metricCard({
        label: 'AI-blind',
        value: fmt.int(summary.aiBlindCount),
        sub: 'parity under 30%',
        tone: summary.aiBlindCount ? TOKENS.tierRaw : null,
        hint: 'No AI crawler executes JavaScript — these pages read as empty to all of them',
      }),
      metricCard({
        label: 'Cloaking',
        value: fmt.int(summary.cloakingCount),
        sub: 'differ from baseline',
        tone: summary.cloakingCount ? TOKENS.crit : null,
      }),
      metricCard({
        label: 'Duration',
        value: fmt.duration(summary.timing?.durationMs),
        sub: scan.status,
      }),
    ]),
  );

  const distribution = distributionChart(summary.distribution);
  const problems = problemsChart(summary.topProblems);
  disposer.add(() => distribution.destroy());
  disposer.add(() => problems.destroy());

  root.append(el('div', { class: 'grid-2' }, [
    panel('Score distribution', distribution.el),
    panel('Top problems', summary.topProblems.length ? problems.el : emptyState('No problems found.')),
  ]));

  // The fix list goes above the diagnostics: most people open this screen to
  // find out what to do, not to admire the distribution chart.
  // Plain-English titles for the codes in the worst-URLs table below.
  const titles = new Map();
  try {
    const plan = await api.actionPlan(scanId);
    for (const task of plan?.tasks ?? []) titles.set(task.code, task.title);
    root.append(topFixesPanel(scanId, plan));
  } catch (err) {
    notifyError(err, 'Could not build the fix list');
  }

  const matrix = createBotMatrix({
    rows: summary.botMatrix,
    onSegmentClick: (botKey, outcome) => navigate(`/scans/${scanId}/urls?botKey=${botKey}&outcome=${outcome}`),
  });
  disposer.add(() => matrix.destroy());
  root.append(panel('Bot matrix', matrix.el, el('a', { class: 'btn btn--sm', href: `#/scans/${scanId}/matrix` }, ['Full view'])));

  const worst = createTable({
    caption: 'Lowest scoring URLs',
    columns: [
      { key: 'score', label: 'Score', width: '72px', render: row => scoreChip(row.score, !!row.blocked) },
      { key: 'url', label: 'URL', class: 'url mono ellipsis', title: row => row.url, render: row => row.url },
      {
        key: 'topProblem',
        label: 'Top problem',
        width: '220px',
        render: row => (row.topProblem
          ? problemBadge(row.topProblem, severityOf(summary.topProblems, row.topProblem), { title: titles.get(row.topProblem) ?? null })
          : el('span', { class: 'dim' }, ['—'])),
      },
    ],
    rows: summary.worstUrls,
    emptyMessage: 'No URLs scored yet.',
    onRowClick: row => openUrlDrawer(scanId, row.urlId),
  });
  disposer.add(() => worst.destroy());
  root.append(panel(`Worst ${summary.worstUrls.length} URLs`, worst.el));

  return {
    el: root,
    mounted() {
      distribution.mount();
      problems.mount();
    },
    destroy: () => disposer.dispose(),
    title: scan.name,
  };
}

function severityOf(topProblems, code) {
  return topProblems.find(problem => problem.code === code)?.severity ?? 'low';
}
