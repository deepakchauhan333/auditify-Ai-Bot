import { el, fmt, createDisposer, copyToClipboard } from '../util.js';
import { api } from '../api.js';
import { prefs, setActiveScan } from '../store.js';
import { emptyState, panel, evidenceList } from '../components/ui.js';
import { notify, notifyError } from '../components/toast.js';

const FILTERS = [
  { id: 'all', label: 'Everything' },
  { id: 'blocking', label: 'Blocking only' },
  { id: 'scored', label: 'Affects score' },
  { id: 'advisory', label: 'Advisory' },
  { id: 'structure', label: 'Site structure' },
  { id: 'open', label: 'Not done' },
];

const EFFORT_ORDER = { low: 0, medium: 1, high: 2 };

/**
 * S11 — Action plan. The list a team works from: what to fix, why, the numbered
 * steps, how to check it worked, and a search link that will still resolve later.
 * Completion ticks are local to this browser, so it is a working checklist
 * without pretending to be a project tracker.
 */
export async function actionPlanScreen({ params }) {
  const disposer = createDisposer();
  const scanId = Number(params.id);
  setActiveScan(scanId);

  let plan;
  try {
    plan = await api.actionPlan(scanId);
  } catch (err) {
    notifyError(err, 'Could not build the action plan');
    return { el: emptyState('The action plan could not be built.'), destroy: () => disposer.dispose(), title: 'Action plan' };
  }

  if (!plan || !plan.tasks.length) {
    return {
      el: el('div', { class: 'screen stack' }, [
        el('h1', { class: 'page-title', text: 'Action plan' }),
        emptyState('Nothing to fix — every check passed on every URL.'),
      ]),
      destroy: () => disposer.dispose(),
      title: 'Action plan',
    };
  }

  const doneKey = `plan.done.${scanId}`;
  const done = new Set(prefs.get(doneKey, []));
  const setDone = (code, isDone) => {
    if (isDone) done.add(code);
    else done.delete(code);
    prefs.set(doneKey, [...done]);
    renderProgress();
  };

  let filter = 'all';
  let sort = 'priority';
  // Collapsed by default: every task expanded made a ~38,000px page where the
  // list of *what* to fix was lost under the detail of *how*.
  const expanded = new Set();

  const list = el('div', { class: 'task-list' });
  const progressLine = el('p', { class: 'dim mono' });
  const t = plan.totals;

  function renderProgress() {
    const completed = plan.tasks.filter(task => done.has(task.code)).length;
    progressLine.textContent =
      `${completed} of ${plan.tasks.length} marked done · fixing everything raises the average score by about `
      + `${t.avgScoreGain} points · ${fmt.int(t.critical)} critical, ${fmt.int(t.high)} high, `
      + `${fmt.int(t.advisories)} advisory`;
  }

  function visibleTasks() {
    let tasks = [...plan.tasks];
    if (filter === 'scored') tasks = tasks.filter(task => task.scoreImpact);
    if (filter === 'advisory') tasks = tasks.filter(task => task.advisory && !task.siteFinding);
    if (filter === 'structure') tasks = tasks.filter(task => task.siteFinding);
    if (filter === 'blocking') tasks = tasks.filter(task => ['critical', 'high'].includes(task.severity));
    if (filter === 'open') tasks = tasks.filter(task => !done.has(task.code));

    if (sort === 'urls') tasks.sort((a, b) => b.urlCount - a.urlCount);
    if (sort === 'points') tasks.sort((a, b) => b.scoreGain - a.scoreGain);
    if (sort === 'effort') tasks.sort((a, b) => EFFORT_ORDER[a.effort] - EFFORT_ORDER[b.effort] || a.rank - b.rank);
    return tasks;
  }

  function taskCard(task) {
    const isDone = done.has(task.code);
    const checkbox = el('input', {
      type: 'checkbox',
      checked: isDone,
      'aria-label': `Mark ${task.title} as done`,
      onchange: event => {
        setDone(task.code, event.target.checked);
        card.classList.toggle('is-done', event.target.checked);
        if (filter === 'open' && event.target.checked) render();
      },
    });

    const tags = [
      task.scoreImpact ? `${task.severity} · +${task.scoreGain} avg score`
        : `${task.severity} · ${task.siteFinding ? 'site structure' : 'advisory'} · no score impact`,
      task.effortLabel,
      task.siteWide ? 'every URL' : `${fmt.int(task.urlCount)} of ${fmt.int(plan.urlTotal)} URLs`,
    ];

    const bodyId = `task-body-${task.rank}`;
    const isOpen = expanded.has(task.code);
    const arrow = el('i', { class: 'collapsible-arrow', 'aria-hidden': 'true', text: isOpen ? '▾' : '▸' });
    // The checkbox sits outside the toggle: a control nested in a button is
    // unreachable for keyboard and screen-reader users.
    const toggle = el('button', {
      class: 'task-toggle',
      type: 'button',
      'aria-expanded': String(isOpen),
      'aria-controls': bodyId,
    }, [
      arrow,
      el('span', { class: 'task-rank', text: String(task.rank) }),
      el('span', { class: 'task-title', text: task.title }),
      el('span', { class: 'task-tags dim mono', text: tags.join(' · ') }),
      el('span', { class: 'task-code mono dim', title: 'Check code', text: task.code }),
    ]);

    const body = el('div', { class: 'task-body', id: bodyId, hidden: !isOpen }, [
      section('Why it matters', el('p', { text: task.why })),
      task.cause ? section('Why it happens', el('p', { text: task.cause })) : null,
      task.how.length
        ? section('How to fix', el('ol', { class: 'task-steps' }, task.how.map(step => el('li', { text: step }))))
        : section('How to fix', el('p', { text: task.fix })),
      task.verify ? section('How to verify', el('code', { class: 'task-verify', text: task.verify })) : null,

      task.sampleUrls.length
        ? section('Affected URLs', el('ul', { class: 'task-urls mono' }, [
          ...task.sampleUrls.map(sample => el('li', {}, [
            el('a', { href: sample.url, target: '_blank', rel: 'noreferrer noopener', text: sample.url }),
          ])),
          task.urlCount > task.sampleUrls.length
            ? el('li', { class: 'dim', text: `…and ${fmt.int(task.urlCount - task.sampleUrls.length)} more` })
            : null,
        ]))
        : null,

      Object.keys(task.evidence ?? {}).length
        ? section('What we observed', evidenceList(task.evidence))
        : null,

      el('div', { class: 'task-actions' }, [
        el('a', { class: 'btn btn--sm', href: task.searchUrl, target: '_blank', rel: 'noreferrer noopener' }, ['Search for guidance ↗']),
        el('a', { class: 'btn btn--sm btn--ghost', href: `#/scans/${scanId}/urls?code=${encodeURIComponent(task.code)}` }, ['See all affected URLs']),
        el('button', {
          class: 'btn btn--sm btn--ghost',
          onclick: async () => {
            const copied = await copyToClipboard(taskMarkdown(task));
            notify[copied ? 'ok' : 'error'](copied ? 'Task copied as Markdown' : 'Could not access the clipboard');
          },
        }, ['Copy this task']),
      ]),
    ]);

    toggle.addEventListener('click', () => {
      const nowOpen = body.hidden;
      body.hidden = !nowOpen;
      toggle.setAttribute('aria-expanded', String(nowOpen));
      arrow.textContent = nowOpen ? '▾' : '▸';
      card.classList.toggle('is-open', nowOpen);
      if (nowOpen) expanded.add(task.code);
      else expanded.delete(task.code);
    });

    const card = el('article', {
      class: `task-card task-card--${task.advisory ? 'low' : task.severity}${isDone ? ' is-done' : ''}${isOpen ? ' is-open' : ''}`,
    }, [
      // Accordion pattern: the heading holds the button, so the task list
      // still reads as a list of headings to a screen reader.
      el('header', {}, [checkbox, el('h3', { class: 'task-heading' }, [toggle])]),
      body,
    ]);
    return card;
  }

  function section(label, body) {
    return el('div', { class: 'task-section' }, [el('div', { class: 'card-label', text: label }), body]);
  }

  function taskMarkdown(task) {
    const lines = [
      `## ${task.title}`,
      '',
      `\`${task.code}\` · ${task.advisory ? 'advisory' : task.severity} · ${task.effortLabel} · ${task.urlCount} URLs`,
      '',
      `**Why it matters** — ${task.why}`,
    ];
    if (task.cause) lines.push('', `**Why it happens** — ${task.cause}`);
    if (task.how.length) {
      lines.push('', '**How to fix**', '');
      task.how.forEach((step, index) => lines.push(`${index + 1}. ${step}`));
    }
    if (task.verify) lines.push('', `**Verify** — \`${task.verify}\``);
    if (task.sampleUrls.length) {
      lines.push('', '**Affected URLs**', '');
      task.sampleUrls.forEach(sample => lines.push(`- ${sample.url}`));
    }
    lines.push('', task.searchUrl);
    return lines.join('\n');
  }

  function render() {
    const tasks = visibleTasks();
    list.replaceChildren();
    if (!tasks.length) {
      list.append(emptyState('No tasks match this filter.'));
      return;
    }
    for (const task of tasks) list.append(taskCard(task));
  }

  const filterButtons = FILTERS.map(entry => el('button', {
    class: `btn btn--sm${entry.id === filter ? ' is-active' : ''}`,
    dataset: { filter: entry.id },
    onclick: () => {
      filter = entry.id;
      for (const button of filterButtons) button.classList.toggle('is-active', button.dataset.filter === filter);
      render();
    },
  }, [entry.label]));

  const expandAll = el('button', {
    class: 'btn btn--sm btn--ghost',
    type: 'button',
    onclick: () => {
      const tasks = visibleTasks();
      const allOpen = tasks.every(task => expanded.has(task.code));
      for (const task of tasks) {
        if (allOpen) expanded.delete(task.code);
        else expanded.add(task.code);
      }
      expandAll.textContent = allOpen ? 'Expand all' : 'Collapse all';
      render();
    },
  }, ['Expand all']);

  const filterBar = el('div', { class: 'filter-bar' }, [
    ...filterButtons,
    el('span', { class: 'spacer' }),
    expandAll,
    el('select', {
      class: 'input input--sm',
      onchange: event => {
        sort = event.target.value;
        render();
      },
    }, [
      el('option', { value: 'priority' }, ['Sort: priority']),
      el('option', { value: 'points' }, ['Sort: biggest score gain']),
      el('option', { value: 'urls' }, ['Sort: URLs affected']),
      el('option', { value: 'effort' }, ['Sort: quickest first']),
    ]),
  ]);

  const copyAll = el('button', { class: 'btn btn--primary' }, ['Copy plan as Markdown']);
  disposer.listen(copyAll, 'click', async () => {
    try {
      const markdown = await api.actionPlanMarkdown(scanId);
      const copied = await copyToClipboard(markdown);
      notify[copied ? 'ok' : 'error'](
        copied ? 'Action plan copied' : 'Could not access the clipboard',
        copied ? 'Paste it into Jira, Notion, a PR or Slack' : null,
      );
    } catch (err) {
      notifyError(err, 'Could not build the Markdown');
    }
  });

  const root = el('div', { class: 'screen stack' }, [
    el('div', { class: 'screen-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'Action plan' }),
        progressLine,
      ]),
      el('div', { class: 'row' }, [
        copyAll,
        el('a', { class: 'btn', href: api.exportUrl(scanId, 'tasks.csv'), download: '' }, ['Tasks CSV']),
        el('a', { class: 'btn', href: api.exportUrl(scanId, 'pdf'), download: '' }, ['PDF']),
      ]),
    ]),
    el('p', { class: 'dim', text: 'Ordered by severity, then by how many points fixing it recovers, then by how many URLs it affects. Advisory items are worth doing but do not change the score.' }),
    filterBar,
    list,
  ]);

  renderProgress();
  render();
  return { el: root, destroy: () => disposer.dispose(), title: 'Action plan' };
}

/** Compact "top fixes" panel for the dashboard. */
export function topFixesPanel(scanId, plan, { limit = 5 } = {}) {
  if (!plan?.tasks.length) return panel('Top fixes', emptyState('Nothing to fix.'));

  const rows = plan.tasks.slice(0, limit).map(task => el('a', {
    class: 'fix-row',
    href: `#/scans/${scanId}/plan`,
  }, [
    el('span', { class: 'task-rank', text: String(task.rank) }),
    el('span', { class: `sev-tag sev-tag--${task.advisory ? 'low' : task.severity}`, text: task.advisory ? 'advisory' : task.severity }),
    el('span', { class: 'fix-title', title: `${task.title} (${task.code})`, text: task.title }),
    el('span', { class: 'fix-meta dim mono', text: task.siteWide ? 'every URL' : `${fmt.int(task.urlCount)} URLs` }),
    el('span', {
      class: 'fix-points mono num',
      text: task.scoreGain ? `+${task.scoreGain}` : '—',
    }),
  ]));

  return panel(
    'Top fixes',
    el('div', { class: 'fix-list' }, rows),
    el('a', { class: 'btn btn--sm', href: `#/scans/${scanId}/plan` }, [`All ${plan.totals.tasks} tasks`]),
  );
}
