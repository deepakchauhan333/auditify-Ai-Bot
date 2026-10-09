import { el, fmt, createDisposer } from '../util.js';
import { OUTCOME_COLORS, OUTCOME_ORDER, ENGINE_COLORS } from '../tokens.js';
import { GLOSSARY } from '../present.js';

const OUTCOME_LABEL = {
  ok: 'ok',
  divergent: 'divergent',
  blind: 'blind',
  blocked: 'blocked',
  error: 'error',
};

/** Outcome swatches with each term explained on hover — "blind" and "divergent" mean nothing unexplained. */
function outcomeLegendItems() {
  return OUTCOME_ORDER.map(key => el('span', { class: 'term-host', title: GLOSSARY[key] ?? null }, [
    el('i', { style: `background:${OUTCOME_COLORS[key]}` }),
    OUTCOME_LABEL[key],
  ]));
}

/**
 * The signature visual: one horizontal stacked bar per bot. Segments run in a
 * fixed order and always sum to that bot's probedCount — a bar that does not
 * fill its track means the invariant broke, which is visible at a glance.
 */
export function createBotMatrix({ rows, onSegmentClick = null }) {
  const disposer = createDisposer();

  const legend = el('div', { class: 'matrix-legend legend' }, [
    el('span', {}, [el('i', { style: `background:${ENGINE_COLORS.chromium}` }), 'JS renderers']),
    el('span', {}, [el('i', { style: `background:${ENGINE_COLORS.partial}` }), 'Partial JS']),
    el('span', {}, [el('i', { style: `background:${ENGINE_COLORS.none}` }), 'Raw HTML only']),
    el('span', { class: 'legend-sep dim' }, ['·']),
    ...outcomeLegendItems(),
  ]);

  const list = el('div', { class: 'matrix-list' });
  const root = el('div', { class: 'matrix' }, [legend, list]);

  function buildRow(row) {
    const total = row.probedCount || 0;
    const bar = el('div', { class: 'matrix-bar', role: 'img', 'aria-label': ariaFor(row) });

    if (!total) {
      bar.append(el('i', { class: 'matrix-empty', style: 'width:100%' }));
    } else {
      for (const key of OUTCOME_ORDER) {
        const count = row[key];
        if (!count) continue;
        const segment = el('i', {
          style: `width:${(count / total) * 100}%;background:${OUTCOME_COLORS[key]}`,
          title: `${row.name}: ${fmt.int(count)} ${OUTCOME_LABEL[key]} — click to filter`,
          dataset: { botKey: row.botKey, outcome: key },
        });
        if (onSegmentClick) {
          segment.classList.add('is-clickable');
          disposer.listen(segment, 'click', () => onSegmentClick(row.botKey, key));
        }
        bar.append(segment);
      }
    }

    const counts = OUTCOME_ORDER.filter(key => row[key] > 0)
      .map(key => `${fmt.int(row[key])} ${OUTCOME_LABEL[key]}`)
      .join(' · ');

    return el('div', { class: 'matrix-row' }, [
      el('div', { class: 'matrix-name', title: `${row.name} · ${row.tier} · ${row.renderEngine}` }, [
        el('i', { class: 'dot', style: `background:${ENGINE_COLORS[row.renderEngine] ?? 'var(--fg-3)'}` }),
        el('span', { text: row.name }),
        row.probeMode === 'robots-only' ? el('em', { class: 'bot-pill-tag', text: 'ROBOTS' }) : null,
      ]),
      bar,
      el('div', { class: 'matrix-counts num', text: counts || 'not probed' }),
    ]);
  }

  function ariaFor(row) {
    const parts = OUTCOME_ORDER.filter(key => row[key] > 0).map(key => `${row[key]} ${OUTCOME_LABEL[key]}`);
    return `${row.name}: ${parts.join(', ') || 'not probed'} of ${row.probedCount} probed`;
  }

  function paint(nextRows) {
    list.replaceChildren();
    if (!nextRows.length) {
      list.append(el('div', { class: 'empty-state', text: 'No bot results yet.' }));
      return;
    }
    for (const row of nextRows) list.append(buildRow(row));
  }

  paint(rows);

  return {
    el: root,
    update(nextRows) {
      disposer.dispose();
      paint(nextRows);
    },
    destroy() {
      disposer.dispose();
      root.remove();
    },
  };
}

/**
 * Bots × URLs heatmap. Vertical stripes of one colour reveal a whole URL section
 * blocked for every bot, which the summary bars cannot show. Cells are big
 * enough to aim at, every cell names its URL, bot and outcome on hover, and the
 * grid scrolls sideways rather than shrinking cells to slivers.
 */
export function createMatrixGrid({ bots, cells, onCellClick = null }) {
  const disposer = createDisposer();
  const legend = el('div', { class: 'matrix-legend legend' }, [
    ...outcomeLegendItems(),
    el('span', { class: 'dim', text: 'One square per URL, in the same order on every row. Click a square to open that URL.' }),
  ]);
  const grid = el('div', { class: 'matrix-grid' });
  const root = el('div', { class: 'stack' }, [legend, el('div', { class: 'matrix-grid-wrap' }, [grid])]);

  for (const bot of bots) {
    const row = el('div', { class: 'grid-row' }, [
      el('div', { class: 'grid-label', title: bot.name, text: bot.name }),
    ]);
    const strip = el('div', { class: 'grid-strip' });
    for (const cell of cells.get(bot.botKey) ?? []) {
      const label = `${cell.url ?? `URL #${cell.urlId}`} · ${bot.name} · ${cell.outcome}`;
      // Not buttons: 38,000 tab stops would trap keyboard users. The same URLs
      // are reachable by keyboard from the explorer.
      const dot = el('i', {
        class: `grid-cell${onCellClick ? ' is-clickable' : ''}`,
        style: `background:${OUTCOME_COLORS[cell.outcome] ?? 'var(--bg-3)'}`,
        title: label,
        dataset: { urlId: String(cell.urlId), outcome: cell.outcome },
      });
      strip.append(dot);
    }
    row.append(strip);
    grid.append(row);
  }

  // One delegated listener rather than one per cell: 38 bots × 1,000 URLs is
  // 38,000 cells.
  if (onCellClick) {
    disposer.listen(grid, 'click', event => {
      const cell = event.target.closest('.grid-cell');
      if (!cell) return;
      onCellClick(Number(cell.dataset.urlId), cell.dataset.outcome);
    });
  }

  return {
    el: root,
    destroy() {
      disposer.dispose();
      root.remove();
    },
  };
}
