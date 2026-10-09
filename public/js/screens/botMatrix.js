import { el, fmt, createDisposer } from '../util.js';
import { api } from '../api.js';
import { createBotMatrix, createMatrixGrid } from '../components/matrix.js';
import { emptyState, panel } from '../components/ui.js';
import { notifyError } from '../components/toast.js';
import { prefs, setActiveScan } from '../store.js';
import { openUrlDrawer } from './urlDetail.js';

/** URLs per bot drawn in the grid; beyond this the grid is wider than it is useful. */
const GRID_URL_LIMIT = 2000;

/** S6 — Bot matrix, with a summary view and a bots × URLs heatmap. */
export async function botMatrixScreen({ params, navigate }) {
  const disposer = createDisposer();
  const scanId = Number(params.id);
  setActiveScan(scanId);

  let summary;
  try {
    summary = await api.summary(scanId);
  } catch (err) {
    notifyError(err, 'Could not load the matrix');
    return { el: emptyState('That scan could not be loaded.'), destroy: () => disposer.dispose(), title: 'Bot matrix' };
  }

  const body = el('div', { class: 'stack' });
  let mode = prefs.get('matrixMode', 'summary');
  let view = null;

  const summaryBtn = el('button', { class: 'btn btn--sm' }, ['Summary']);
  const gridBtn = el('button', { class: 'btn btn--sm' }, ['Grid']);

  function setMode(next) {
    mode = next;
    prefs.set('matrixMode', next);
    summaryBtn.classList.toggle('is-active', next === 'summary');
    gridBtn.classList.toggle('is-active', next === 'grid');
    render();
  }

  async function render() {
    view?.destroy?.();
    body.replaceChildren();

    if (!summary.botMatrix.length) {
      body.append(emptyState('No bot results yet.'));
      return;
    }

    if (mode === 'summary') {
      view = createBotMatrix({
        rows: summary.botMatrix,
        onSegmentClick: (botKey, outcome) => navigate(`/scans/${scanId}/urls?botKey=${botKey}&outcome=${outcome}`),
      });
      body.append(view.el);
      body.append(invariantNote(summary.botMatrix));
      return;
    }

    body.append(el('p', { class: 'dim micro', text: 'Loading per-URL outcomes…' }));
    try {
      const cells = new Map();
      // Sequential rather than parallel: 38 concurrent queries would stall the
      // orchestrator's writes on a running scan.
      for (const row of summary.botMatrix) {
        const result = await api.matrix(scanId, { botKey: row.botKey, limit: GRID_URL_LIMIT });
        cells.set(row.botKey, result.items);
      }
      view = createMatrixGrid({
        bots: summary.botMatrix,
        cells,
        // The cell is one URL, so it opens that URL — searching the explorer for
        // a numeric id matched nothing.
        onCellClick: urlId => openUrlDrawer(scanId, urlId),
      });
      body.replaceChildren(view.el);
    } catch (err) {
      notifyError(err, 'Could not build the grid');
      body.replaceChildren(emptyState('The grid could not be built.'));
    }
  }

  const root = el('div', { class: 'screen stack' }, [
    el('div', { class: 'screen-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'Bot matrix' }),
        el('p', { class: 'dim mono', text: `${summary.botMatrix.length} bots · ${fmt.int(summary.urlDone)} URLs probed` }),
      ]),
      el('div', { class: 'row' }, [summaryBtn, gridBtn, el('a', { class: 'btn', href: `#/scans/${scanId}` }, ['Dashboard'])]),
    ]),
    panel('Outcomes by bot', body),
  ]);

  disposer.listen(summaryBtn, 'click', () => setMode('summary'));
  disposer.listen(gridBtn, 'click', () => setMode('grid'));
  disposer.add(() => view?.destroy?.());

  setMode(mode);
  return { el: root, destroy: () => disposer.dispose(), title: 'Bot matrix' };
}

/** Surfaces the invariant rather than hiding it — a broken bar means a broken scan. */
function invariantNote(matrix) {
  const broken = matrix.filter(row => row.ok + row.blocked + row.blind + row.divergent + row.error !== row.probedCount);
  if (!broken.length) {
    return el('p', { class: 'dim micro', text: 'Every bar sums to its bot\'s probed count. Skipped rows are excluded — they were never probed.' });
  }
  return el('p', {
    class: 'micro',
    style: 'color:var(--bad)',
    text: `Matrix invariant broken for: ${broken.map(row => row.botKey).join(', ')}`,
  });
}
