import { el, fmt, debounce, createDisposer } from '../util.js';
import { api } from '../api.js';
import { scoreChip, emptyState } from '../components/ui.js';
import { gradeOf, GRADE_COLORS } from '../tokens.js';
import { notify, notifyError } from '../components/toast.js';

/**
 * Scan history as day-grouped cards.
 *
 * A flat table sorted by a relative "3h ago" column is unusable at ten scans a
 * day: every row reads the same and the only way back to this morning's run is
 * to remember its id. Grouping by the calendar day, then leading each card with
 * the clock time and the domain, makes a scan findable by when it was run and
 * what it was run against.
 */
export async function scansScreen({ navigate }) {
  const disposer = createDisposer();
  let scans = [];
  const selection = new Set();

  async function load() {
    try {
      scans = (await api.scans({ limit: 200 })).items;
    } catch (err) {
      notifyError(err, 'Could not load scans');
      scans = [];
    }
  }
  await load();

  const compareBtn = el('button', { class: 'btn', disabled: true }, ['Compare two scans']);
  const searchInput = el('input', { class: 'input', type: 'search', placeholder: 'Find by name, domain or #id…' });
  const list = el('div', { class: 'stack' });
  const countLabel = el('span', { class: 'dim mono' });

  function matches(scan, term) {
    if (!term) return true;
    const haystack = `${scan.name} ${scan.targetDomain ?? ''} #${scan.id}`.toLowerCase();
    return haystack.includes(term.toLowerCase());
  }

  /**
   * Deleting a large scan removes its files and vacuums the database, which
   * takes seconds. Without a busy state the button looked dead and got clicked
   * again.
   */
  async function remove(scan, button, cardNode) {
    if (!confirm(`Delete "${scan.name}" and all of its results?`)) return;
    button.disabled = true;
    button.textContent = 'Deleting…';
    cardNode.classList.add('is-busy');
    cardNode.setAttribute('aria-busy', 'true');
    try {
      await api.deleteScan(scan.id);
      notify.ok(`Scan #${scan.id} deleted`);
      selection.delete(scan.id);
      compareBtn.disabled = selection.size !== 2;
      await load();
      render();
    } catch (err) {
      notifyError(err, 'Could not delete the scan');
      button.disabled = false;
      button.textContent = 'Delete';
      cardNode.classList.remove('is-busy');
      cardNode.removeAttribute('aria-busy');
    }
  }

  function toggleCompare(scan, checked) {
    if (checked) selection.add(scan.id);
    else selection.delete(scan.id);
    compareBtn.disabled = selection.size !== 2;
  }

  function card(scan) {
    const finished = scan.status === 'completed';
    const tone = finished && scan.avgScore !== null ? GRADE_COLORS[gradeOf(Math.round(scan.avgScore))] : null;

    const checkbox = el('input', {
      type: 'checkbox',
      class: 'scan-card-check',
      checked: selection.has(scan.id),
      'aria-label': `Select scan ${scan.id} to compare`,
      onclick: event => event.stopPropagation(),
      onchange: event => toggleCompare(scan, event.target.checked),
    });

    // A paused scan is resumed from its progress page, so that is where it opens.
    const live = scan.status === 'running' || scan.status === 'paused';
    const open = () => navigate(live ? `/scans/${scan.id}/progress` : `/scans/${scan.id}`);

    // The server refuses to delete a scan its runner still holds, paused included.
    const deletable = !live && !scan.running;
    const deleteBtn = el('button', {
      class: 'btn btn--ghost btn--sm',
      disabled: !deletable,
      title: deletable ? 'Delete this scan and all of its results' : 'Cancel the scan first — a running or paused scan cannot be deleted',
      'aria-label': deletable ? `Delete scan ${scan.id}` : `Delete scan ${scan.id} (cancel the scan first)`,
    }, ['Delete']);

    const node = el('article', {
      class: `scan-card scan-card--${scan.status}`,
      style: tone ? `--scan-tone:${tone}` : null,
      tabindex: '0',
      role: 'link',
      onclick: open,
      onkeydown: event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open();
        }
      },
    }, [
      el('time', { class: 'scan-card-time num', datetime: scan.createdAt, text: fmt.time(scan.createdAt) }),

      el('div', { class: 'scan-card-main' }, [
        el('div', { class: 'scan-card-title' }, [
          el('span', { class: 'scan-card-name', text: scan.name }),
          el('span', { class: `status-pill status-pill--${scan.status}`, text: scan.status }),
        ]),
        el('div', { class: 'scan-card-meta mono dim' }, [
          el('span', { class: 'scan-card-domain', text: scan.targetDomain ?? 'mixed domains' }),
          el('span', { text: `${fmt.int(scan.urlDone)} / ${fmt.int(scan.urlTotal)} URLs` }),
          el('span', { text: scan.mode }),
          el('span', { text: `#${scan.id}` }),
        ]),
      ]),

      el('div', { class: 'scan-card-score' }, [
        scan.avgScore === null
          ? el('span', { class: 'dim mono micro', text: 'no score' })
          : scoreChip(Math.round(scan.avgScore), false, { size: 36 }),
      ]),

      el('div', { class: 'scan-card-actions' }, [
        checkbox,
        deletable ? null : el('span', { class: 'dim micro', text: 'cancel to delete' }),
        deleteBtn,
      ]),
    ]);

    deleteBtn.addEventListener('click', event => {
      event.stopPropagation();
      remove(scan, deleteBtn, node);
    });
    return node;
  }

  function render() {
    const term = searchInput.value.trim();
    const visible = scans.filter(scan => matches(scan, term));
    list.replaceChildren();
    countLabel.textContent = term
      ? `${fmt.int(visible.length)} of ${fmt.int(scans.length)} scans`
      : `${fmt.int(scans.length)} scans`;

    if (!visible.length) {
      list.append(emptyState(
        term ? `Nothing matches "${term}".` : 'No scans yet.',
        term ? null : el('a', { class: 'btn btn--primary', href: '#/new' }, ['New scan']),
      ));
      return;
    }

    let currentDay = null;
    let group = null;
    for (const scan of visible) {
      const day = fmt.dayKey(scan.createdAt);
      if (day !== currentDay) {
        currentDay = day;
        const ofDay = visible.filter(other => fmt.dayKey(other.createdAt) === day);
        group = el('div', { class: 'scan-day' });
        list.append(
          el('div', { class: 'scan-day-head' }, [
            el('h2', { class: 'section-h', text: fmt.dayLabel(scan.createdAt) }),
            el('span', { class: 'dim mono micro', text: `${ofDay.length} scan${ofDay.length === 1 ? '' : 's'}` }),
          ]),
          group,
        );
      }
      group.append(card(scan));
    }
  }

  disposer.listen(searchInput, 'input', debounce(render, 150));
  disposer.listen(compareBtn, 'click', () => {
    const [a, b] = [...selection];
    navigate(`/compare?a=${a}&b=${b}`);
  });

  const root = el('div', { class: 'screen stack' }, [
    el('div', { class: 'screen-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'Scans' }),
        countLabel,
      ]),
      el('div', { class: 'row' }, [compareBtn, el('a', { class: 'btn btn--primary', href: '#/new' }, ['New scan'])]),
    ]),
    el('div', { class: 'filter-bar' }, [searchInput]),
    list,
  ]);

  render();
  return { el: root, destroy: () => disposer.dispose(), title: 'Scans' };
}

/** Two-scan comparison view. */
export async function compareScreen({ query }) {
  const disposer = createDisposer();
  const root = el('div', { class: 'screen stack' });

  let result;
  let scanA;
  let scanB;
  let titles = new Map();
  try {
    let problemsA;
    let problemsB;
    [result, scanA, scanB, problemsA, problemsB] = await Promise.all([
      api.compare(Number(query.a), Number(query.b)),
      api.scan(Number(query.a)),
      api.scan(Number(query.b)),
      // Titles only — a missing list just leaves the codes showing.
      api.problems(Number(query.a)).then(r => r.items).catch(() => []),
      api.problems(Number(query.b)).then(r => r.items).catch(() => []),
    ]);
    titles = new Map([...problemsA, ...problemsB].map(problem => [problem.code, problem.title]));
  } catch (err) {
    notifyError(err, 'Could not compare those scans');
    root.append(emptyState(err.message ?? 'Comparison failed.'));
    return { el: root, destroy: () => disposer.dispose(), title: 'Compare' };
  }

  const delta = result.avgScoreDelta;
  const modeA = result.scanA.mode ?? scanA.mode;
  const modeB = result.scanB.mode ?? scanB.mode;
  root.append(
    el('h1', { class: 'page-title', text: 'Comparison' }),
    el('p', { class: 'dim mono', text: `#${result.scanA.id} ${result.scanA.name} (${modeA}) → #${result.scanB.id} ${result.scanB.name} (${modeB})` }),
    // Quick mode probes fewer bots than standard or deep, so the same site
    // scores differently by mode alone — the deltas below would be mostly noise.
    modeA === modeB
      ? null
      : el('div', { class: 'warning-banner', role: 'alert' }, [
        el('strong', { text: 'These scans used different modes, so their scores are not comparable. ' }),
        el('span', { text: `#${result.scanA.id} ran in ${modeA} mode and #${result.scanB.id} in ${modeB} mode. Each mode probes a different set of bots, so score and bot-access changes below partly reflect the mode, not the site. Re-run both in the same mode for a fair comparison.` }),
      ]),

    el('div', { class: 'grid-metrics' }, [
      metric('Average score', delta === null ? '—' : `${fmt.num(result.scanB.avgScore, 1)}`, delta, 'up'),
      metric('Improved', fmt.int(result.urls.improved), null),
      metric('Regressed', fmt.int(result.urls.regressed), null, 'down'),
      metric('Added', fmt.int(result.urls.added), null),
      metric('Removed', fmt.int(result.urls.removed), null),
    ]),

    section('Problem changes', result.problemDelta.length
      ? simpleTable(['Problem', 'Before', 'After', 'Change'], result.problemDelta.map(row => [
        titles.get(row.code) ? `${titles.get(row.code)} (${row.code})` : row.code, fmt.int(row.before), fmt.int(row.after), signed(row.delta),
      ]))
      : emptyState('No problem counts changed.')),

    section('Bot access changes', result.botDelta.length
      ? simpleTable(['Bot', 'ok before', 'ok after', 'Change'], result.botDelta.map(row => [
        row.name ?? row.botKey, fmt.int(row.okBefore), fmt.int(row.okAfter), signed(row.delta),
      ]))
      : emptyState('No bot outcomes changed.')),

    section('Biggest regressions', result.topRegressions.length
      ? simpleTable(['URL', 'Before', 'After', 'New problems'], result.topRegressions.map(row => [
        row.url, String(row.scoreBefore), String(row.scoreAfter), row.newProblems.map(code => titles.get(code) ?? code).join(' · ') || '—',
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
