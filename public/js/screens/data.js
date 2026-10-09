import { el, fmt, debounce, createDisposer } from '../util.js';
import { api } from '../api.js';
import { createTable } from '../components/table.js';
import { emptyState, notFoundState } from '../components/ui.js';
import { openUrlDrawer } from './urlDetail.js';
import { notify, notifyError } from '../components/toast.js';
import { setActiveScan } from '../store.js';
import { buildHash } from '../hashQuery.js';
import { columnsFor } from './dataColumns.js';
import { createPager } from '../components/pager.js';
import {
  DATA_DEFAULTS, SEARCH_PLACEHOLDER, BULK_EXPORTS, resolveDataState, dataPath, columnsExportQuery, emptyMessage, rangeLabel,
} from '../dataTabs.js';

/**
 * Same reasoning as the URL explorer: the table only virtualises above 200
 * rows, so a 1000-row window lets a typical crawl scroll without paging.
 */
const PAGE_SIZE = 1000;

/** Columns differ per tab, and Titles adds an H1 column for its "Same as H1" filter. */
const tableShape = (tab, filter) => `${tab}|${tab === 'titles' && filter === 'same-as-h1' ? 'h1' : ''}`;

/**
 * S4b — Data. One field across every crawled page, Screaming Frog-style: pick a
 * tab (titles, canonicals…), pick a filter with its count ("Missing (12)"),
 * and export exactly what is on screen.
 */
export async function dataScreen({ params, query }) {
  const disposer = createDisposer();
  const scanId = Number(params.id);
  setActiveScan(scanId);

  let scanMissing = false;
  let loadFailed = false;
  const [scan, tabsResult, settings] = await Promise.all([
    api.scan(scanId).catch(err => {
      if (err.status === 404) scanMissing = true;
      return null;
    }),
    api.columnTabs(scanId).catch(err => {
      if (err.status !== 404) {
        loadFailed = true;
        notifyError(err, 'Could not load the data tabs');
      }
      return null;
    }),
    // Only for the length limits; the scan's own config overrides it below.
    api.settings().catch(() => null),
  ]);

  if (scanMissing || loadFailed || !tabsResult?.tabs?.length) {
    return {
      el: el('div', { class: 'screen stack' }, [
        el('h1', { class: 'page-title', text: 'Data' }),
        scanMissing
          ? notFoundState(`There is no scan #${scanId}. It may have been deleted.`)
          : emptyState('The data tabs could not be loaded. Try again in a moment.', el('a', { class: 'btn', href: `#/scans/${scanId}` }, ['Dashboard'])),
      ]),
      destroy: () => disposer.dispose(),
      title: scanMissing ? 'Scan not found' : 'Data',
    };
  }

  const tabs = tabsResult.tabs;
  // The same merge the server does, so a flagged length always agrees with the filter count.
  const limits = { ...(settings?.config?.scoring ?? {}), ...(scan?.configJson?.scoring ?? {}) };
  const state = resolveDataState(tabs, params.tab, query);
  if (params.tab && !state.tabRecognised) notify.warn(`There is no “${params.tab}” tab — showing ${tabOf(state.tab).label}.`);

  let destroyed = false;
  let controller = null;
  let loadToken = 0;

  function tabOf(id) {
    return tabs.find(tab => tab.id === id);
  }

  const countLabel = el('span', { class: 'dim mono' });
  const searchNote = el('p', { class: 'dim micro', hidden: true, text: 'Filter counts cover the whole scan; the search narrows the rows below.' });
  const tabBar = el('nav', { class: 'tabs data-tabs', 'aria-label': 'Data tabs' }, tabs.map(tab => el('a', {
    class: 'tab',
    href: `#${dataPath(scanId, tab.id)}`,
    dataset: { tab: tab.id },
  }, [tab.label])));
  const filterRow = el('div', { class: 'data-filters', role: 'group', 'aria-label': 'Filters' });
  const searchInput = el('input', { class: 'input', type: 'search', value: state.search, 'aria-label': 'Search this tab' });
  const exportLink = el('a', { class: 'btn btn--primary btn--sm', download: '' }, ['Export this view (CSV)']);
  const bulkMenu = bulkExportMenu(scanId, disposer);
  const tableHost = el('div', { class: 'data-table' });

  let table = null;
  let shape = null;

  function ensureTable() {
    const nextShape = tableShape(state.tab, state.filter);
    if (table && nextShape === shape) return;
    table?.destroy();
    shape = nextShape;
    table = createTable({
      caption: `${tabOf(state.tab).label} for every crawled page`,
      columns: columnsFor(state.tab, { sorts: tabOf(state.tab).sorts, limits, filter: state.filter }),
      sort: { key: state.sort, dir: state.dir },
      onSort: (key, dir) => {
        Object.assign(state, { sort: key, dir, page: 1 });
        load();
      },
      onRowClick: row => openUrlDrawer(scanId, row.urlId),
      maxHeight: '64vh',
      rows: [],
      emptyMessage: 'Loading…',
    });
    tableHost.replaceChildren(table.el);
  }
  disposer.add(() => table?.destroy());

  function renderTabs() {
    for (const link of tabBar.children) {
      const active = link.dataset.tab === state.tab;
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    searchInput.placeholder = SEARCH_PLACEHOLDER[state.tab] ?? 'Search URL…';
    document.title = `${tabOf(state.tab).label} · Data · Rillex Bot Vision`;
  }

  function renderFilters(filters) {
    filterRow.replaceChildren(...filters.map(filter => {
      const active = filter.id === state.filter;
      return el('button', {
        type: 'button',
        class: `data-filter${active ? ' is-active' : ''}${filter.count === 0 ? ' is-empty' : ''}`,
        'aria-pressed': String(active),
        dataset: { filter: filter.id },
      }, [
        el('span', { text: filter.label }),
        el('span', { class: 'data-filter-count num', text: `(${fmt.int(filter.count)})` }),
      ]);
    }));
  }

  function syncExportLink(total) {
    exportLink.href = `${api.exportUrl(scanId, 'columns.csv')}?${columnsExportQuery(state)}`;
    exportLink.title = total
      ? `Every row of this tab, filter and search — ${fmt.int(total)} page${total === 1 ? '' : 's'}, not just this page of results`
      : 'Nothing to export — no pages match this view';
    // An empty view would download a header-only file; say so instead.
    exportLink.classList.toggle('is-disabled', !total);
    exportLink.setAttribute('aria-disabled', String(!total));
    exportLink.tabIndex = total ? 0 : -1;
  }

  function emptyAction() {
    if (state.search) return el('button', { class: 'btn btn--sm', type: 'button', onclick: () => setSearch('') }, ['Clear search']);
    if (state.filter !== 'all') return el('button', { class: 'btn btn--sm', type: 'button', onclick: () => setFilter('all') }, ['Show all pages']);
    return null;
  }

  /**
   * Tab changes push a history entry so Back returns to the previous tab;
   * filter, sort, page and search replace it so Back does not replay every
   * keystroke. Back fires hashchange and the router rebuilds from the URL.
   */
  function writeHash({ push = false } = {}) {
    if (destroyed) return;
    const { filter, sort, dir, search, page } = state;
    const hash = buildHash(dataPath(scanId, state.tab), { filter, sort, dir, search, page }, DATA_DEFAULTS);
    if (hash === location.hash) return;
    history[push ? 'pushState' : 'replaceState'](history.state, '', hash);
  }

  async function load({ push = false } = {}) {
    writeHash({ push });
    ensureTable();
    renderTabs();
    controller?.abort();
    controller = new AbortController();
    const token = ++loadToken;
    tableHost.classList.add('is-loading');
    try {
      const result = await api.columns(scanId, state.tab, {
        filter: state.filter,
        sort: state.sort,
        dir: state.dir,
        search: state.search || null,
        page: state.page,
        limit: PAGE_SIZE,
      }, { signal: controller.signal });
      // A slower response for an earlier filter must not overwrite a newer one.
      if (destroyed || token !== loadToken) return;
      // A stale link can point past the last page; land on the last real one.
      if (!result.items.length && result.total > 0 && state.page > 1) {
        state.page = result.totalPages;
        load();
        return;
      }
      render(result);
    } catch (err) {
      if (destroyed || err.name === 'AbortError') return;
      notifyError(err, 'Could not load this tab');
    } finally {
      if (token === loadToken) tableHost.classList.remove('is-loading');
    }
  }

  function render(result) {
    const filterLabel = result.filters.find(filter => filter.id === state.filter)?.label ?? state.filter;
    renderFilters(result.filters);
    table.setEmpty(emptyMessage({ tab: state.tab, filter: state.filter, filterLabel, search: state.search, limits }), emptyAction());
    table.update(result.items, { key: state.sort, dir: state.dir });
    const scope = state.filter === 'all' ? 'pages' : `pages · ${filterLabel}`;
    countLabel.textContent = `${rangeLabel({ page: result.page, limit: result.limit, total: result.total, shown: result.items.length })} ${scope}`;
    searchNote.hidden = !state.search;
    syncExportLink(result.total);
    pager.update(result);
  }

  function setFilter(filter) {
    Object.assign(state, { filter, page: 1 });
    load();
  }

  function setSearch(value) {
    searchInput.value = value;
    Object.assign(state, { search: value.trim(), page: 1 });
    load();
  }

  function switchTab(tab) {
    if (tab === state.tab) return;
    // The search stays: following one section of the site across tabs is the common case.
    Object.assign(state, { tab, filter: 'all', sort: 'url', dir: 'asc', page: 1 });
    load({ push: true });
  }

  disposer.listen(tabBar, 'click', event => {
    const link = event.target.closest('a[data-tab]');
    // Modified clicks open the tab in a new browser tab as a normal link would.
    if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    switchTab(link.dataset.tab);
  });

  disposer.listen(filterRow, 'click', event => {
    const button = event.target.closest('button[data-filter]');
    if (button && button.dataset.filter !== state.filter) setFilter(button.dataset.filter);
  });

  const searchChanged = debounce(() => setSearch(searchInput.value), 250);
  disposer.listen(searchInput, 'input', searchChanged);
  // A keystroke just before navigating away must not rewrite the next screen's URL.
  disposer.add(() => searchChanged.cancel());

  disposer.listen(document, 'keydown', event => {
    const tag = document.activeElement?.tagName;
    if (event.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA' && !document.querySelector('.drawer')) {
      event.preventDefault();
      searchInput.focus();
    }
  });

  const pager = createPager(disposer, page => {
    state.page = page;
    load();
  });

  disposer.add(() => {
    destroyed = true;
    controller?.abort();
  });

  const root = el('div', { class: 'screen stack data-screen' }, [
    el('div', { class: 'screen-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'Data' }),
        countLabel,
      ]),
      el('div', { class: 'row data-actions' }, [exportLink, bulkMenu]),
    ]),
    tabBar,
    filterRow,
    el('div', { class: 'filter-bar' }, [searchInput]),
    searchNote,
    tableHost,
    pager.el,
  ]);

  await load();
  return {
    el: root,
    destroy: () => disposer.dispose(),
    title: `${tabOf(state.tab).label} · Data`,
  };
}

/** A dropdown of whole-scan downloads. `<details>` gives keyboard and screen-reader support for free. */
function bulkExportMenu(scanId, disposer) {
  const menu = el('details', { class: 'data-menu' }, [
    el('summary', { class: 'btn btn--sm' }, ['Bulk exports ▾']),
    el('div', { class: 'data-menu-list', role: 'menu' }, BULK_EXPORTS.map(entry => el('a', {
      class: 'data-menu-item',
      role: 'menuitem',
      href: api.exportUrl(scanId, entry.kind),
      download: '',
    }, [
      el('span', { class: 'data-menu-label', text: `${entry.label} (CSV)` }),
      el('span', { class: 'data-menu-detail dim', text: entry.detail }),
    ]))),
  ]);
  disposer.listen(document, 'click', event => {
    if (menu.open && (!menu.contains(event.target) || event.target.closest('.data-menu-item'))) menu.open = false;
  });
  disposer.listen(document, 'keydown', event => {
    if (event.key === 'Escape' && menu.open) {
      menu.open = false;
      menu.querySelector('summary').focus();
    }
  });
  return menu;
}
