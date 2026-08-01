import { el, fmt, createDisposer } from '../util.js';
import { api } from '../api.js';
import { createTable } from '../components/table.js';
import { scoreChip, emptyState } from '../components/ui.js';
import { notify, notifyError } from '../components/toast.js';

/** Scan history list, with delete and a two-row compare selection. */
export async function scansScreen({ navigate }) {
  const disposer = createDisposer();
  let scans = [];

  async function load() {
    try {
      scans = (await api.scans({ limit: 100 })).items;
    } catch (err) {
      notifyError(err, 'Could not load scans');
      scans = [];
    }
  }
  await load();

  const compareBtn = el('button', { class: 'btn', disabled: true }, ['Compare two scans']);
  let selection = [];

  const table = createTable({
    caption: 'Scan history',
    selectable: true,
    rowKey: row => row.id,
    onSelectionChange: keys => {
      selection = keys;
      compareBtn.disabled = keys.length !== 2;
    },
    onRowClick: row => navigate(row.status === 'running' ? `/scans/${row.id}/progress` : `/scans/${row.id}`),
    columns: [
      { key: 'id', label: '#', width: '60px', align: 'right', render: row => row.id },
      { key: 'name', label: 'Name', render: row => row.name },
      {
        key: 'status',
        label: 'Status',
        width: '110px',
        render: row => el('span', { class: `status-pill status-pill--${row.status}`, text: row.status }),
      },
      { key: 'mode', label: 'Mode', width: '90px', render: row => row.mode },
      {
        key: 'progress',
        label: 'URLs',
        width: '120px',
        align: 'right',
        render: row => `${fmt.int(row.urlDone)} / ${fmt.int(row.urlTotal)}`,
      },
      {
        key: 'avgScore',
        label: 'Avg',
        width: '70px',
        render: row => (row.avgScore === null ? el('span', { class: 'dim' }, ['—']) : scoreChip(Math.round(row.avgScore), false)),
      },
      { key: 'createdAt', label: 'Created', width: '140px', render: row => fmt.relative(row.createdAt) },
      {
        key: 'actions',
        label: '',
        width: '90px',
        render: row => el('button', {
          class: 'btn btn--ghost btn--sm',
          disabled: row.status === 'running',
          onclick: async event => {
            event.stopPropagation();
            if (!confirm(`Delete "${row.name}" and all of its results?`)) return;
            try {
              await api.deleteScan(row.id);
              notify.ok(`Scan #${row.id} deleted`);
              await load();
              table.update(scans);
            } catch (err) {
              notifyError(err);
            }
          },
        }, ['Delete']),
      },
    ],
    rows: scans,
    emptyMessage: 'No scans yet.',
    emptyAction: el('a', { class: 'btn btn--primary', href: '#/new' }, ['New scan']),
  });
  disposer.add(() => table.destroy());

  disposer.listen(compareBtn, 'click', () => {
    navigate(`/compare?a=${selection[0]}&b=${selection[1]}`);
  });

  const root = el('div', { class: 'screen stack' }, [
    el('div', { class: 'screen-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'Scans' }),
        el('p', { class: 'dim micro', text: 'Ctrl-click or shift-click two rows to compare them.' }),
      ]),
      el('div', { class: 'row' }, [compareBtn, el('a', { class: 'btn btn--primary', href: '#/new' }, ['New scan'])]),
    ]),
    table.el,
  ]);

  return { el: root, destroy: () => disposer.dispose(), title: 'Scans' };
}

/** Two-scan comparison view. */
export async function compareScreen({ query }) {
  const disposer = createDisposer();
  const root = el('div', { class: 'screen stack' });

  let result;
  try {
    result = await api.compare(Number(query.a), Number(query.b));
  } catch (err) {
    notifyError(err, 'Could not compare those scans');
    root.append(emptyState(err.message ?? 'Comparison failed.'));
    return { el: root, destroy: () => disposer.dispose(), title: 'Compare' };
  }

  const delta = result.avgScoreDelta;
  root.append(
    el('h1', { class: 'page-title', text: 'Comparison' }),
    el('p', { class: 'dim mono', text: `#${result.scanA.id} ${result.scanA.name} → #${result.scanB.id} ${result.scanB.name}` }),

    el('div', { class: 'grid-metrics' }, [
      metric('Average score', delta === null ? '—' : `${fmt.num(result.scanB.avgScore, 1)}`, delta, 'up'),
      metric('Improved', fmt.int(result.urls.improved), null),
      metric('Regressed', fmt.int(result.urls.regressed), null, 'down'),
      metric('Added', fmt.int(result.urls.added), null),
      metric('Removed', fmt.int(result.urls.removed), null),
    ]),

    section('Problem changes', result.problemDelta.length
      ? simpleTable(['Problem', 'Before', 'After', 'Change'], result.problemDelta.map(row => [
        row.code, fmt.int(row.before), fmt.int(row.after), signed(row.delta),
      ]))
      : emptyState('No problem counts changed.')),

    section('Bot access changes', result.botDelta.length
      ? simpleTable(['Bot', 'ok before', 'ok after', 'Change'], result.botDelta.map(row => [
        row.name ?? row.botKey, fmt.int(row.okBefore), fmt.int(row.okAfter), signed(row.delta),
      ]))
      : emptyState('No bot outcomes changed.')),

    section('Biggest regressions', result.topRegressions.length
      ? simpleTable(['URL', 'Before', 'After', 'New problems'], result.topRegressions.map(row => [
        row.url, String(row.scoreBefore), String(row.scoreAfter), row.newProblems.join(' ') || '—',
      ]))
      : emptyState('Nothing regressed.')),
  );

  return { el: root, destroy: () => disposer.dispose(), title: 'Compare' };
}

function metric(label, value, delta, goodWhen = 'up') {
  const node = el('div', { class: 'metric-card' }, [
    el('div', { class: 'metric-label card-label', text: label }),
    el('div', { class: 'metric-value num', text: value }),
  ]);
  if (delta !== null && delta !== undefined && delta !== 0) {
    const improved = goodWhen === 'up' ? delta > 0 : delta < 0;
    node.append(el('div', { class: `metric-delta ${improved ? 'is-good' : 'is-bad'}`, text: `${delta > 0 ? '▲' : '▼'} ${fmt.num(Math.abs(delta), 1)}` }));
  }
  return node;
}

function section(title, body) {
  return el('section', { class: 'panel' }, [el('header', {}, [el('h2', { class: 'section-h', text: title })]), body]);
}

function signed(value) {
  return `${value > 0 ? '+' : ''}${value}`;
}

function simpleTable(headers, rows) {
  return el('table', { class: 'dt dt--compact' }, [
    el('thead', {}, [el('tr', {}, headers.map(header => el('th', { scope: 'col' }, [header])))]),
    el('tbody', {}, rows.map(cells => el('tr', {}, cells.map((cell, index) =>
      el('td', { class: index === 0 ? 'mono ellipsis' : 'mono ta-right', title: index === 0 ? cell : null, text: cell }))))),
  ]);
}
