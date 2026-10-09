import { el, fmt, debounce, createDisposer, copyToClipboard } from '../util.js';
import { api } from '../api.js';
import { createTable } from '../components/table.js';
import { scoreChip, problemBadges, notFoundState } from '../components/ui.js';
import { openUrlDrawer } from './urlDetail.js';
import { notify, notifyError } from '../components/toast.js';
import { setActiveScan } from '../store.js';
import { replaceHashQuery } from '../hashQuery.js';
import { GLOSSARY } from '../present.js';

const GRADES = ['excellent', 'good', 'needs-work', 'poor', 'critical'];
const OUTCOMES = ['ok', 'blocked', 'blind', 'divergent', 'error'];
/**
 * The table virtualises above 200 rows, so paging at 200 meant it never did.
 * Loading a 1000-row window instead lets the user scroll a whole typical scan
 * without paging, which is what the virtualised renderer exists for.
 */
const PAGE_SIZE = 1000;
const FILTER_DEFAULTS = { search: '', grade: '', code: '', botKey: '', outcome: '', sort: 'score', dir: 'asc', page: 1 };
/** Characters of badge text the Problems column holds before it overflows into `+n`. */
const PROBLEM_BADGE_BUDGET = 38;

/** S4 — URL explorer. */
export async function explorerScreen({ params, query, navigate }) {
  const disposer = createDisposer();
  const scanId = Number(params.id);
  setActiveScan(scanId);

  const filters = {
    search: query.search ?? '',
    grade: query.grade ?? '',
    code: query.code ?? '',
    botKey: query.botKey ?? '',
    outcome: query.outcome ?? '',
    sort: query.sort ?? FILTER_DEFAULTS.sort,
    dir: query.dir ?? FILTER_DEFAULTS.dir,
    page: Math.max(1, Number(query.page) || 1),
  };

  let total = 0;
  let selected = [];

  const countLabel = el('span', { class: 'dim mono' });
  const chipRow = el('div', { class: 'filter-chips' });
  const bulkBar = el('div', { class: 'bulk-bar', hidden: true });

  let scanMissing = false;
  const [problems, bots] = await Promise.all([
    api.problems(scanId).then(result => result.items).catch(() => []),
    api.bots({ enabled: 'true' }).then(result => result.items).catch(() => []),
    api.scan(scanId).catch(err => {
      if (err.status === 404) scanMissing = true;
      else notifyError(err, 'Could not load this scan');
    }),
  ]);

  // "No URLs match these filters" for a scan that does not exist sends people
  // off adjusting filters that were never the problem.
  if (scanMissing) {
    return {
      el: el('div', { class: 'screen stack' }, [
        el('h1', { class: 'page-title', text: 'URL explorer' }),
        notFoundState(`There is no scan #${scanId}. It may have been deleted.`),
      ]),
      destroy: () => disposer.dispose(),
      title: 'Scan not found',
    };
  }

  const problemTitles = new Map(problems.map(problem => [problem.code, problem.title]));

  const searchInput = el('input', { class: 'input', type: 'search', placeholder: 'Filter by URL…', value: filters.search, id: 'explorer-search' });
  const gradeSelect = select('Any grade', GRADES.map(grade => ({ value: grade, label: grade })), filters.grade);
  const codeSelect = select('Any problem', problems.map(p => ({ value: p.code, label: `${p.title ?? p.code} (${p.urlCount})` })), filters.code);
  const botSelect = select('Any bot', bots.map(bot => ({ value: bot.key, label: bot.name })), filters.botKey);
  const outcomeSelect = select('Any outcome', OUTCOMES.map(outcome => ({ value: outcome, label: outcome })), filters.outcome);
  outcomeSelect.title = 'Filter by what a bot saw. ' + OUTCOMES.map(outcome => `${outcome}: ${GLOSSARY[outcome]}`).join(' ');
  const resetBtn = el('button', { class: 'btn btn--ghost btn--sm' }, ['Reset']);

  function select(placeholder, options, value) {
    return el('select', { class: 'input input--sm' }, [
      el('option', { value: '' }, [placeholder]),
      ...options.map(option => el('option', { value: option.value, selected: option.value === value }, [option.label])),
    ]);
  }

  const table = createTable({
    caption: 'Scanned URLs',
    selectable: true,
    sort: { key: filters.sort, dir: filters.dir },
    onSort: (key, dir) => {
      filters.sort = key;
      filters.dir = dir;
      load();
    },
    onSelectionChange: keys => {
      selected = keys;
      bulkBar.hidden = keys.length === 0;
      bulkLabel.textContent = `${keys.length} selected`;
    },
    onRowClick: row => openUrlDrawer(scanId, row.urlId),
    columns: [
      { key: 'score', label: 'Score', width: '72px', sortable: true, render: row => scoreChip(row.score, row.blocked) },
      { key: 'url', label: 'URL', minWidth: 280, class: 'url mono ellipsis', sortable: true, title: row => row.url, render: row => row.url },
      { key: 'httpStatus', label: 'Status', width: '76px', align: 'right', render: row => (row.httpStatus ?? (row.error ?? '—')) },
      { key: 'ttfb', label: 'TTFB', width: '86px', align: 'right', sortable: true, render: row => fmt.ms(row.ttfbMs) },
      {
        key: 'words',
        label: 'Raw / rendered',
        width: '130px',
        headerTitle: GLOSSARY.rawRendered,
        align: 'right',
        sortable: true,
        render: row => `${fmt.int(row.rawWords)} / ${fmt.int(row.renderedWords)}`,
      },
      {
        key: 'parity',
        label: 'Parity',
        width: '100px',
        headerTitle: GLOSSARY.parity,
        align: 'right',
        sortable: true,
        render: row => el('span', {
          style: row.parityVerdict === 'csr-only' ? 'color:var(--bad)' : row.parityVerdict === 'hybrid' ? 'color:var(--warn)' : null,
          text: row.parityVerdict ? fmt.pct(row.parityPct) : '—',
        }),
      },
      {
        key: 'inlinks',
        label: 'Inlinks',
        width: '84px',
        headerTitle: GLOSSARY.inlinks,
        align: 'right',
        sortable: true,
        title: row => (row.inlinks === 0 ? 'Orphan — nothing links here' : `${row.inlinksRaw} of them in raw HTML`),
        render: row => el('span', {
          style: row.inlinks === 0 ? 'color:var(--bad)' : null,
          text: row.inlinks === null || row.inlinks === undefined ? '—' : fmt.int(row.inlinks),
        }),
      },
      {
        key: 'depth',
        label: 'Depth',
        width: '70px',
        headerTitle: GLOSSARY.depth,
        align: 'right',
        sortable: true,
        title: () => 'Clicks from an entry point',
        render: row => (row.crawlDepth === null || row.crawlDepth === undefined ? '—' : String(row.crawlDepth)),
      },
      {
        key: 'problems',
        label: 'Problems',
        width: '280px',
        render: row => problemBadges(row.problems, { budget: PROBLEM_BADGE_BUDGET, titles: problemTitles }),
      },
      { key: 'botsOk', label: 'Bots ok', width: '80px', align: 'right', headerTitle: GLOSSARY.botsOk, render: row => fmt.int(row.botsOk) },
    ],
    rows: [],
    emptyMessage: 'No URLs match these filters.',
  });
  disposer.add(() => table.destroy());

  const bulkLabel = el('span', { class: 'mono', text: '0 selected' });
  bulkBar.append(
    bulkLabel,
    el('button', {
      class: 'btn btn--sm',
      onclick: async () => {
        const urls = table.rows().filter(row => selected.includes(row.urlId)).map(row => row.url);
        notify[(await copyToClipboard(urls.join('\n'))) ? 'ok' : 'error'](`${urls.length} URLs copied`);
      },
    }, ['Copy URLs']),
    el('button', { class: 'btn btn--ghost btn--sm', onclick: () => table.clearSelection() }, ['Clear']),
  );

  function renderChips() {
    chipRow.replaceChildren();
    const active = [
      filters.search && ['search', filters.search],
      filters.grade && ['grade', filters.grade],
      filters.code && ['code', problemTitles.get(filters.code) ?? filters.code],
      filters.botKey && ['bot', filters.botKey],
      filters.outcome && ['outcome', filters.outcome],
    ].filter(Boolean);

    for (const [key, value] of active) {
      chipRow.append(el('button', {
        class: 'filter-chip',
        type: 'button',
        onclick: () => {
          filters[key === 'bot' ? 'botKey' : key] = '';
          syncInputs();
          load();
        },
      }, [`${key}: ${value} ×`]));
    }
  }

  function syncInputs() {
    searchInput.value = filters.search;
    gradeSelect.value = filters.grade;
    codeSelect.value = filters.code;
    botSelect.value = filters.botKey;
    outcomeSelect.value = filters.outcome;
  }

  async function load() {
    // Reload, Back and a pasted link all reopen this exact view.
    replaceHashQuery({ ...filters }, FILTER_DEFAULTS);
    try {
      const result = await api.urls(scanId, {
        page: filters.page,
        limit: PAGE_SIZE,
        sort: filters.sort,
        dir: filters.dir,
        grade: filters.grade || null,
        code: filters.code || null,
        botKey: filters.botKey || null,
        outcome: filters.outcome || null,
        search: filters.search || null,
      });
      total = result.total;
      table.update(result.items, { key: filters.sort, dir: filters.dir });
      countLabel.textContent = `${fmt.int(result.items.length)} of ${fmt.int(total)} URLs`;
      renderChips();
      pager.update(result);
    } catch (err) {
      notifyError(err, 'Could not load URLs');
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
  // A keystroke just before navigating away must not fire into the next screen
  // and rewrite its URL with this screen's filters.
  disposer.add(() => searchChanged.cancel());

  for (const [node, key] of [[gradeSelect, 'grade'], [codeSelect, 'code'], [botSelect, 'botKey'], [outcomeSelect, 'outcome']]) {
    disposer.listen(node, 'change', () => {
      filters[key] = node.value;
      filters.page = 1;
      load();
    });
  }

  disposer.listen(resetBtn, 'click', () => {
    Object.assign(filters, { search: '', grade: '', code: '', botKey: '', outcome: '', page: 1 });
    syncInputs();
    load();
  });

  disposer.listen(document, 'keydown', event => {
    if (event.key === '/' && document.activeElement !== searchInput) {
      event.preventDefault();
      searchInput.focus();
    }
  });

  const root = el('div', { class: 'screen stack' }, [
    el('div', { class: 'screen-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'URL explorer' }),
        countLabel,
      ]),
      el('a', { class: 'btn', href: `#/scans/${scanId}` }, ['Dashboard']),
    ]),
    el('div', { class: 'filter-bar' }, [searchInput, gradeSelect, codeSelect, botSelect, outcomeSelect, resetBtn]),
    chipRow,
    bulkBar,
    table.el,
    pager.el,
  ]);

  await load();
  return { el: root, destroy: () => disposer.dispose(), title: 'URL explorer' };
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
