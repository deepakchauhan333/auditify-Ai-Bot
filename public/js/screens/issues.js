import { el, fmt, debounce, createDisposer, copyToClipboard } from '../util.js';
import { api } from '../api.js';
import { createTable } from '../components/table.js';
import { emptyState, notFoundState } from '../components/ui.js';
import { openUrlDrawer } from './urlDetail.js';
import { notify, notifyError } from '../components/toast.js';
import { setActiveScan } from '../store.js';
import { replaceHashQuery } from '../hashQuery.js';
import { GLOSSARY } from '../present.js';

const SEVERITIES = ['critical', 'high', 'medium', 'low'];
const FILTER_DEFAULTS = { severity: '', code: '', search: '', sort: 'severity', dir: 'asc', page: 1 };

/**
 * Every finding on its own line, rather than the per-code cards on `/problems`.
 *
 * A 900-URL scan produces thousands of findings. Grouped by code they answer
 * "what is wrong with this site"; one per line they answer "what do I hand to
 * the developer", which is the list that gets filtered, exported and worked
 * down.
 */
export async function issuesScreen({ params, query }) {
  const disposer = createDisposer();
  const scanId = Number(params.id);
  setActiveScan(scanId);

  const filters = {
    severity: query.severity ?? '',
    code: query.code ?? '',
    search: query.search ?? '',
    sort: query.sort ?? FILTER_DEFAULTS.sort,
    dir: query.dir ?? FILTER_DEFAULTS.dir,
    page: Math.max(1, Number(query.page) || 1),
  };

  let totals = { critical: 0, high: 0, medium: 0, low: 0, all: 0 };
  let loaded = [];

  let scanMissing = false;
  const [problems] = await Promise.all([
    api.problems(scanId).then(result => result.items).catch(() => []),
    api.scan(scanId).catch(err => {
      if (err.status === 404) scanMissing = true;
      else notifyError(err, 'Could not load this scan');
    }),
  ]);
  if (scanMissing) {
    return {
      el: el('div', { class: 'screen stack' }, [
        el('h1', { class: 'page-title', text: 'All issues' }),
        notFoundState(`There is no scan #${scanId}. It may have been deleted.`),
      ]),
      destroy: () => disposer.dispose(),
      title: 'Scan not found',
    };
  }

  const searchInput = el('input', { class: 'input', type: 'search', placeholder: 'Filter by URL…', value: filters.search });
  const severitySelect = el('select', { class: 'input input--sm' }, [
    el('option', { value: '' }, ['Any severity']),
    ...SEVERITIES.map(severity => el('option', { value: severity, selected: severity === filters.severity }, [severity])),
  ]);
  const codeSelect = el('select', { class: 'input input--sm' }, [
    el('option', { value: '' }, ['Any problem']),
    ...problems.map(problem => el('option', {
      value: problem.code,
      selected: problem.code === filters.code,
    }, [`${problem.title} (${problem.urlCount})`])),
  ]);
  const resetBtn = el('button', { class: 'btn btn--ghost btn--sm' }, ['Reset']);

  const countLabel = el('span', { class: 'dim mono' });
  const tallyRow = el('div', { class: 'issue-tally' });
  const cleanBanner = el('div', { hidden: true }, [
    emptyState('No findings in this scan — every page passed every check.'),
  ]);

  const table = createTable({
    caption: 'Every finding, one per line',
    rowKey: row => row.id,
    sort: { key: filters.sort, dir: filters.dir },
    onSort: (key, dir) => {
      filters.sort = key;
      filters.dir = dir;
      filters.page = 1;
      load();
    },
    onRowClick: row => openUrlDrawer(scanId, row.urlId),
    maxHeight: '68vh',
    columns: [
      {
        key: 'severity',
        label: 'Severity',
        width: '96px',
        sortable: true,
        render: row => el('span', { class: `sev-tag sev-tag--${row.severity}`, text: row.severity }),
      },
      // The title leads; the code is kept, small, for searching and sorting.
      { key: 'title', label: 'Problem', width: '260px', class: 'ellipsis', title: row => `${row.title} (${row.code})`, render: row => row.title },
      {
        key: 'code',
        label: 'Code',
        width: '170px',
        sortable: true,
        class: 'mono micro dim ellipsis',
        headerTitle: 'Check code — use it to search the docs or filter the URL explorer',
        title: row => row.code,
        render: row => row.code,
      },
      { key: 'url', label: 'URL', class: 'url mono ellipsis', sortable: true, title: row => row.url, render: row => row.url },
      {
        key: 'evidence',
        label: 'What we found',
        width: '260px',
        class: 'mono micro ellipsis',
        title: row => row.evidence || 'No measurement recorded for this finding.',
        render: row => row.evidence || '—',
      },
      {
        key: 'score',
        label: 'Page',
        width: '70px',
        align: 'right',
        sortable: true,
        headerTitle: 'The page’s overall score, out of 100',
        title: row => (row.blocked ? GLOSSARY.blockedScore : `Page scores ${row.score} / 100`),
        render: row => (row.blocked ? el('span', { style: 'color:var(--bad)', text: 'Blocked' }) : String(row.score ?? '—')),
      },
    ],
    rows: [],
    emptyMessage: 'No findings match these filters.',
  });
  disposer.add(() => table.destroy());

  function renderTally() {
    tallyRow.replaceChildren();
    for (const severity of SEVERITIES) {
      const count = totals[severity] ?? 0;
      const active = filters.severity === severity;
      tallyRow.append(el('button', {
        class: `issue-tally-chip issue-tally-chip--${severity}${active ? ' is-active' : ''}`,
        type: 'button',
        'aria-pressed': String(active),
        onclick: () => {
          filters.severity = active ? '' : severity;
          filters.page = 1;
          severitySelect.value = filters.severity;
          load();
        },
      }, [
        el('strong', { class: 'num', text: fmt.int(count) }),
        el('span', { text: severity }),
      ]));
    }
  }

  async function load() {
    replaceHashQuery({ ...filters }, FILTER_DEFAULTS);
    try {
      const result = await api.issues(scanId, {
        page: filters.page,
        limit: 1000,
        sort: filters.sort,
        dir: filters.dir,
        severity: filters.severity || null,
        code: filters.code || null,
        search: filters.search || null,
      });
      totals = result.totals ?? totals;
      loaded = result.items;
      table.update(result.items, { key: filters.sort, dir: filters.dir });
      countLabel.textContent = `showing ${fmt.int(result.items.length)} of ${fmt.int(result.total)} findings`;
      renderTally();
      syncCsvLink(result.total);
      pager.update(result);
      // A clean scan and a filter that matched nothing are different answers.
      cleanBanner.hidden = totals.all > 0;
      table.el.hidden = totals.all === 0;
      tallyRow.hidden = totals.all === 0;
    } catch (err) {
      notifyError(err, 'Could not load the findings');
    }
  }

  const pager = createPager(page => {
    filters.page = page;
    load();
  });

  const searchChanged = debounce(() => {
    filters.search = searchInput.value.trim();
    filters.page = 1;
    load();
  }, 200);
  disposer.listen(searchInput, 'input', searchChanged);
  // A keystroke just before navigating away must not rewrite the next screen's URL.
  disposer.add(() => searchChanged.cancel());

  for (const [node, key] of [[severitySelect, 'severity'], [codeSelect, 'code']]) {
    disposer.listen(node, 'change', () => {
      filters[key] = node.value;
      filters.page = 1;
      load();
    });
  }

  disposer.listen(resetBtn, 'click', () => {
    Object.assign(filters, { severity: '', code: '', search: '', page: 1 });
    searchInput.value = '';
    severitySelect.value = '';
    codeSelect.value = '';
    load();
  });

  /**
   * The download follows the filters. Handing over the whole scan from a screen
   * filtered to nine critical findings is a different list from the one that was
   * reviewed, and nothing on the file says which.
   */
  const csvLink = el('a', {
    class: 'btn btn--primary btn--sm',
    download: '',
    title: 'One row per finding, with the fix steps already in the row',
  }, ['Download CSV']);

  function syncCsvLink(shown) {
    const params = new URLSearchParams();
    for (const key of ['severity', 'code', 'search']) {
      if (filters[key]) params.set(key, filters[key]);
    }
    const search = params.toString();
    csvLink.href = `${api.exportUrl(scanId, 'issues.csv')}${search ? `?${search}` : ''}`;
    csvLink.textContent = search ? `Download these ${fmt.int(shown)}` : 'Download CSV';
  }

  /** Plain text, because this gets pasted into a chat or a ticket far more often than opened in Excel. */
  const copyBtn = el('button', { class: 'btn btn--sm' }, ['Copy this list']);
  disposer.listen(copyBtn, 'click', async () => {
    if (!loaded.length) return notify.error('Nothing to copy');
    const text = loaded
      .map(issue => `[${issue.severity.toUpperCase()}] ${issue.title}\n${issue.url}${issue.evidence ? `\nFound: ${issue.evidence}` : ''}\nFix: ${issue.how?.[0] ?? issue.fix}`)
      .join('\n\n');
    notify[(await copyToClipboard(text)) ? 'ok' : 'error'](`${loaded.length} findings copied`);
  });

  const root = el('div', { class: 'screen stack' }, [
    el('div', { class: 'screen-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'All issues' }),
        countLabel,
      ]),
      el('div', { class: 'row' }, [
        copyBtn,
        csvLink,
        el('a', { class: 'btn btn--sm', href: `#/scans/${scanId}/problems` }, ['Group by problem']),
      ]),
    ]),
    tallyRow,
    cleanBanner,
    el('div', { class: 'filter-bar' }, [searchInput, severitySelect, codeSelect, resetBtn]),
    table.el,
    pager.el,
  ]);

  await load();
  return { el: root, destroy: () => disposer.dispose(), title: 'All issues' };
}

function createPager(onPage) {
  const label = el('span', { class: 'dim mono' });
  const prev = el('button', { class: 'btn btn--sm', disabled: true }, ['Previous']);
  const next = el('button', { class: 'btn btn--sm', disabled: true }, ['Next']);
  let state = { page: 1, totalPages: 1 };

  prev.addEventListener('click', () => onPage(Math.max(1, state.page - 1)));
  next.addEventListener('click', () => onPage(Math.min(state.totalPages, state.page + 1)));

  const root = el('div', { class: 'pager' }, [prev, label, next]);
  return {
    el: root,
    update(result) {
      state = { page: result.page, totalPages: result.totalPages };
      label.textContent = `page ${result.page} of ${result.totalPages}`;
      prev.disabled = result.page <= 1;
      next.disabled = result.page >= result.totalPages;
      root.hidden = result.totalPages <= 1;
    },
  };
}
