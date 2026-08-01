import { el, fmt, createDisposer } from '../util.js';
import { api } from '../api.js';
import { problemBadge, emptyState } from '../components/ui.js';
import { notifyError } from '../components/toast.js';
import { setActiveScan } from '../store.js';

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low'];

/** S7 — Problems, grouped by code and sorted by severity then count. */
export async function problemsScreen({ params }) {
  const disposer = createDisposer();
  const scanId = Number(params.id);
  setActiveScan(scanId);

  let problems = [];
  try {
    problems = (await api.problems(scanId)).items;
  } catch (err) {
    notifyError(err, 'Could not load problems');
  }

  const root = el('div', { class: 'screen stack' }, [
    el('div', { class: 'screen-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'Problems' }),
        el('p', { class: 'dim mono', text: `${problems.length} distinct problem types` }),
      ]),
      el('a', { class: 'btn', href: `#/scans/${scanId}` }, ['Dashboard']),
    ]),
  ]);

  if (!problems.length) {
    root.append(emptyState('No problems found in this scan.'));
    return { el: root, destroy: () => disposer.dispose(), title: 'Problems' };
  }

  for (const severity of SEVERITY_ORDER) {
    const group = problems.filter(problem => problem.severity === severity);
    if (!group.length) continue;

    root.append(el('h2', { class: 'section-h', text: `${severity} (${group.length})` }));
    for (const problem of group) {
      root.append(el('article', { class: 'problem-card problem-card--wide' }, [
        el('div', { class: 'problem-head' }, [
          problemBadge(problem.code, problem.advisory ? 'low' : problem.severity),
          el('span', { class: 'problem-title', text: problem.title }),
          el('span', { class: 'problem-count mono num', text: `${fmt.int(problem.urlCount)} URLs` }),
        ]),
        el('p', { class: 'problem-why', text: problem.why }),
        problem.cause ? el('p', { class: 'problem-cause dim' }, [el('strong', { text: 'Why it happens. ' }), problem.cause]) : null,
        problem.how?.length
          ? el('div', { class: 'task-section' }, [
            el('div', { class: 'card-label', text: 'How to fix' }),
            el('ol', { class: 'task-steps' }, problem.how.map(step => el('li', { text: step }))),
          ])
          : el('p', { class: 'problem-fix', text: problem.fix }),
        problem.verify
          ? el('div', { class: 'task-section' }, [
            el('div', { class: 'card-label', text: 'How to verify' }),
            el('code', { class: 'task-verify', text: problem.verify }),
          ])
          : null,
        el('ul', { class: 'sample-urls mono' }, problem.sampleUrls.map(sample =>
          el('li', { title: sample.url, text: sample.url }))),
        el('div', { class: 'task-actions' }, [
          el('a', {
            class: 'btn btn--sm',
            href: `#/scans/${scanId}/urls?code=${encodeURIComponent(problem.code)}`,
          }, [`View all ${fmt.int(problem.urlCount)}`]),
          problem.searchUrl
            ? el('a', { class: 'btn btn--sm btn--ghost', href: problem.searchUrl, target: '_blank', rel: 'noreferrer noopener' }, ['Search for guidance ↗'])
            : null,
        ]),
      ]));
    }
  }

  return { el: root, destroy: () => disposer.dispose(), title: 'Problems' };
}
