import { el, clear, createDisposer } from '../util.js';

const ROW_HEIGHT = 32;
const VIRTUALISE_ABOVE = 200;
const WINDOW_ROWS = 60;
const OVERSCAN = 12;

/** Flexible (width-less) columns never shrink below this. */
const FLEX_MIN_WIDTH = 220;

/**
 * Fixed columns keep their width and each flexible one keeps at least
 * `minWidth`. Without a floor, table-layout:fixed hands the flexible URL column
 * whatever is left — nothing at 1024px — and clips the last columns; with one,
 * the scroller scrolls sideways instead.
 */
function minimumWidth(columns) {
  return columns.reduce((sum, column) => {
    const fixed = Number.parseFloat(column.width);
    if (column.width && /px$/.test(column.width) && Number.isFinite(fixed)) return sum + fixed;
    return sum + (column.minWidth ?? FLEX_MIN_WIDTH);
  }, 0);
}

/**
 * Data table. Above 200 rows it virtualises: a naive 1000-row DOM with badges is
 * roughly 15,000 nodes and scrolling stutters. Column widths are fixed so
 * content can never resize a column mid-scan.
 *
 * columns: [{ key, label, width, minWidth, align, sortable, headerTitle, title(row), render(row) → Node|string }]
 */
export function createTable({
  columns,
  rows = [],
  caption = 'Results',
  emptyMessage = 'Nothing to show yet.',
  emptyAction = null,
  sort = null,
  onSort = null,
  onRowClick = null,
  rowKey = row => row.urlId ?? row.id,
  selectable = false,
  onSelectionChange = null,
  maxHeight = '62vh',
}) {
  const disposer = createDisposer();
  const selection = new Set();
  let data = rows;
  let lastClickedIndex = null;
  let focusedIndex = -1;

  const tbody = el('tbody');
  const table = el('table', { class: 'dt', style: `table-layout:fixed;min-width:${minimumWidth(columns)}px` }, [
    el('caption', { class: 'visually-hidden', text: caption }),
    el('colgroup', {}, columns.map(column => el('col', { style: column.width ? `width:${column.width}` : null }))),
    el('thead', {}, [el('tr', {}, columns.map(headerCell))]),
    tbody,
  ]);

  // An empty <tr> collapses to zero height in every browser, which would leave
  // the scroll container the wrong size and make virtualised scrolling jump.
  // The height has to live on a real cell.
  const makeSpacer = () => {
    const cell = el('td', { colspan: String(columns.length), style: 'height:0;padding:0;border:0' });
    const row = el('tr', { class: 'dt-spacer', 'aria-hidden': 'true' }, [cell]);
    return { row, cell };
  };
  const spacerTop = makeSpacer();
  const spacerBottom = makeSpacer();
  const scroller = el('div', { class: 'dt-scroll', style: `max-height:${maxHeight}` }, [table]);
  const root = el('div', { class: 'dt-wrap' }, [scroller]);

  function headerCell(column) {
    const active = sort?.key === column.key;
    const cell = el('th', {
      scope: 'col',
      class: `${column.align === 'right' ? 'ta-right' : ''}${column.sortable ? ' sortable' : ''}`,
      'aria-sort': column.sortable ? (active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none') : null,
      title: column.headerTitle ?? null,
      dataset: column.sortable ? { sortKey: column.key } : {},
    }, [
      column.label,
      column.sortable && active ? el('i', { class: 'sort-arrow', text: sort.dir === 'asc' ? '▲' : '▼' }) : null,
    ]);
    if (column.sortable && onSort) cell.tabIndex = 0;
    return cell;
  }

  /**
   * Delegated, not per-cell: update() rebuilds the header row, and registering
   * listeners on each new cell would grow the disposer list on every reload.
   */
  function bindHeader(thead) {
    const trigger = target => {
      const key = target?.dataset?.sortKey;
      if (!key || !onSort) return;
      onSort(key, sort?.key === key && sort.dir === 'asc' ? 'desc' : 'asc');
    };
    disposer.listen(thead, 'click', event => trigger(event.target.closest('th[data-sort-key]')));
    disposer.listen(thead, 'keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const cell = event.target.closest('th[data-sort-key]');
      if (!cell) return;
      event.preventDefault();
      trigger(cell);
    });
  }

  function buildRow(row, index) {
    const key = rowKey(row);
    const tr = el('tr', {
      dataset: { index: String(index), key: String(key) },
      'aria-selected': selection.has(key) ? 'true' : null,
      tabindex: '-1',
    });

    for (const column of columns) {
      const content = column.render ? column.render(row, index) : row[column.key];
      const td = el('td', {
        class: column.align === 'right' ? 'ta-right num' : (column.class ?? null),
        title: column.title ? column.title(row) : null,
      });
      // Cell content is either a Node built with el() or set as text — never
      // interpolated into innerHTML, because these values come from crawled pages.
      if (content instanceof Node) td.append(content);
      else td.textContent = content === null || content === undefined ? '—' : String(content);
      tr.append(td);
    }
    return tr;
  }

  function toggleSelection(row, index, event) {
    const key = rowKey(row);
    if (event.shiftKey && lastClickedIndex !== null) {
      const [from, to] = [lastClickedIndex, index].sort((a, b) => a - b);
      for (let i = from; i <= to; i++) selection.add(rowKey(data[i]));
    } else if (selection.has(key)) {
      selection.delete(key);
    } else {
      selection.add(key);
    }
    lastClickedIndex = index;
    onSelectionChange?.([...selection]);
    paint();
  }

  function paint() {
    const virtualised = data.length > VIRTUALISE_ABOVE;
    // Read the scroll offset *before* emptying the body: clearing collapses the
    // container's content height and the browser clamps scrollTop to 0, so
    // reading it afterwards always computes the first window and the table
    // snaps back to the top on every scroll.
    const scrollTop = scroller.scrollTop;
    clear(tbody);

    if (!data.length) {
      tbody.append(el('tr', {}, [
        el('td', { colspan: String(columns.length) }, [
          el('div', { class: 'empty-state' }, [el('p', { text: emptyMessage }), emptyAction]),
        ]),
      ]));
      return;
    }

    let start = 0;
    let end = data.length;
    if (virtualised) {
      const first = Math.floor(scrollTop / ROW_HEIGHT);
      start = Math.max(0, first - OVERSCAN);
      end = Math.min(data.length, first + WINDOW_ROWS + OVERSCAN);
      spacerTop.cell.style.height = `${start * ROW_HEIGHT}px`;
      spacerBottom.cell.style.height = `${(data.length - end) * ROW_HEIGHT}px`;
      tbody.append(spacerTop.row);
    }

    for (let index = start; index < end; index++) tbody.append(buildRow(data[index], index));
    if (virtualised) tbody.append(spacerBottom.row);
  }

  disposer.listen(scroller, 'scroll', () => {
    if (data.length > VIRTUALISE_ABOVE) requestAnimationFrame(paint);
  }, { passive: true });

  disposer.listen(tbody, 'click', event => {
    const tr = event.target.closest('tr[data-index]');
    if (!tr) return;
    const index = Number(tr.dataset.index);
    const row = data[index];
    if (!row) return;
    if (selectable && (event.shiftKey || event.metaKey || event.ctrlKey)) {
      toggleSelection(row, index, event);
      return;
    }
    lastClickedIndex = index;
    focusedIndex = index;
    // The drawer restores focus to whatever was focused when it opened, so the
    // row has to take focus here for it to come back to the right place.
    tr.focus();
    onRowClick?.(row, index);
  });

  /** `j` / `k` move between rows, `Enter` opens the focused one — DESIGN.md §9. */
  function moveFocus(delta) {
    if (!data.length) return;
    focusedIndex = Math.max(0, Math.min(data.length - 1, focusedIndex < 0 ? 0 : focusedIndex + delta));
    const target = tbody.querySelector(`tr[data-index="${focusedIndex}"]`);
    if (target) {
      target.focus();
      target.scrollIntoView({ block: 'nearest' });
      return;
    }
    // The row is outside the rendered window — scroll it into range and repaint.
    scroller.scrollTop = Math.max(0, (focusedIndex - Math.floor(WINDOW_ROWS / 2)) * ROW_HEIGHT);
    paint();
    tbody.querySelector(`tr[data-index="${focusedIndex}"]`)?.focus();
  }

  disposer.listen(document, 'keydown', event => {
    if (document.querySelector('.drawer')) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (event.key === 'j') {
      event.preventDefault();
      moveFocus(1);
    } else if (event.key === 'k') {
      event.preventDefault();
      moveFocus(-1);
    } else if (event.key === 'Enter' && focusedIndex >= 0 && data[focusedIndex]) {
      event.preventDefault();
      onRowClick?.(data[focusedIndex], focusedIndex);
    }
  });

  bindHeader(table.querySelector('thead'));
  paint();

  return {
    el: root,
    update(nextRows, nextSort) {
      data = nextRows ?? data;
      if (nextSort !== undefined) sort = nextSort;
      const thead = table.querySelector('thead');
      clear(thead).append(el('tr', {}, columns.map(headerCell)));
      paint();
    },
    selection: () => [...selection],
    clearSelection() {
      selection.clear();
      onSelectionChange?.([]);
      paint();
    },
    focusRow(index) {
      const target = tbody.querySelector(`tr[data-index="${index}"]`);
      target?.focus();
      target?.scrollIntoView({ block: 'nearest' });
    },
    rows: () => data,
    /** Screens whose filters change what an empty result means say so, rather than one fixed line. */
    setEmpty(message, action = null) {
      emptyMessage = message;
      emptyAction = action;
      if (!data.length) paint();
    },
    destroy() {
      disposer.dispose();
      root.remove();
    },
  };
}
