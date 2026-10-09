import { el, fmt, copyToClipboard } from '../util.js';
import { api } from '../api.js';
import { prefs } from '../store.js';
import { openDrawer, collapsible } from '../components/drawer.js';
import { scoreChip, botPill, parityBar, emptyState, problemHeading, evidenceList } from '../components/ui.js';
import { notify, notifyError } from '../components/toast.js';
import { GLOSSARY } from '../present.js';

const OUTCOME_TONE = {
  ok: 'var(--ok)', divergent: 'var(--warn)', blind: 'var(--tier-raw)',
  blocked: 'var(--bad)', error: 'var(--fg-3)', skipped: 'var(--fg-3)',
};

function categoryBars(categories) {
  return el('div', { class: 'category-bars' }, categories.map(category => {
    const ratio = category.max > 0 ? category.earned / category.max : 0;
    const tone = ratio >= 0.9 ? 'var(--ok)' : ratio >= 0.6 ? 'var(--warn)' : 'var(--bad)';
    return el('div', { class: 'category-bar' }, [
      el('span', { class: 'category-name', text: category.label ?? category.id }),
      el('span', { class: 'category-track' }, [
        category.max > 0 ? el('i', { style: `width:${ratio * 100}%;background:${tone}` }) : null,
      ]),
      el('span', {
        class: 'category-value num',
        text: category.max > 0 ? `${fmt.num(category.earned, 1)} / ${category.max}` : 'not measured',
      }),
    ]);
  }));
}

const VERIFY_LABEL = {
  confirmed: { text: 'confirmed ×3', tone: 'var(--ok)', title: 'Re-checked with fresh requests and reproduced every time' },
  flaky: { text: 'intermittent', tone: 'var(--warn)', title: 'Reproduced on some re-checks but not all — likely intermittent' },
  'not-reproduced': { text: 'not reproduced', tone: 'var(--fg-2)', title: 'Seen during the crawl but did not reproduce on re-check' },
  unchecked: { text: 'unverified', tone: 'var(--fg-3)', title: 'Re-check was inconclusive — the server did not respond' },
};

function verificationBadge(verdict) {
  const entry = VERIFY_LABEL[verdict];
  if (!entry) return null;
  return el('span', {
    class: 'verify-badge mono',
    style: `color:${entry.tone};border-color:${entry.tone}`,
    title: entry.title,
    text: entry.text,
  });
}

function problemCard(problem) {
  const evidence = Object.keys(problem.evidence ?? {}).length
    ? el('div', { class: 'task-section' }, [
      el('div', { class: 'card-label', text: 'What we observed' }),
      evidenceList(problem.evidence),
    ])
    : null;

  return el('article', { class: `problem-card problem-card--${problem.advisory ? 'low' : problem.severity}` }, [
    el('div', { class: 'problem-head' }, [
      problemHeading(problem),
      problem.verifyVerdict ? verificationBadge(problem.verifyVerdict) : null,
      el('span', {
        class: 'problem-points num dim',
        text: problem.advisory ? 'advisory' : (problem.pointsLost ? `−${fmt.num(problem.pointsLost, 1)} pts` : ''),
      }),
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

    evidence,

    problem.affectedBots?.length
      ? el('div', { class: 'problem-bots' }, [
        el('span', { class: 'micro dim', text: 'Affects' }),
        ...problem.affectedBots.slice(0, 12).map(key => el('span', { class: 'badge badge--low', text: key })),
        problem.affectedBots.length > 12
          ? el('span', { class: 'dim', text: `+${problem.affectedBots.length - 12}` })
          : null,
      ])
      : null,

    problem.searchUrl
      ? el('a', {
        class: 'btn btn--sm btn--ghost',
        href: problem.searchUrl,
        target: '_blank',
        rel: 'noreferrer noopener',
      }, ['Search for guidance ↗'])
      : null,
  ]);
}

function botTable(bots) {
  const rows = bots.map(bot => el('tr', {}, [
    el('td', {}, [botPill(bot)]),
    el('td', { class: 'mono' }, [
      el('span', {
        style: bot.robotsVerdict === 'disallowed' ? 'color:var(--bad)' : null,
        text: bot.robotsVerdict,
      }),
    ]),
    el('td', { class: 'ta-right num', text: bot.httpStatus === null ? '—' : String(bot.httpStatus) }),
    el('td', {}, [el('span', {
      class: 'outcome',
      style: `color:${OUTCOME_TONE[bot.outcome]}`,
      title: GLOSSARY[bot.outcome] ?? null,
      text: bot.outcome,
    })]),
    el('td', { class: 'mono dim', text: bot.flags?.join(' ') || '—' }),
  ]));

  return el('table', { class: 'dt dt--compact' }, [
    el('caption', { class: 'visually-hidden', text: 'Per-bot results for this URL' }),
    el('thead', {}, [el('tr', {}, [
      el('th', { scope: 'col' }, ['Bot']),
      el('th', { scope: 'col', title: 'What robots.txt says this bot may do with this URL' }, ['robots.txt']),
      el('th', { scope: 'col', class: 'ta-right' }, ['Status']),
      el('th', { scope: 'col', title: 'ok · blocked · blind · divergent · error — hover a value for its meaning' }, ['Outcome']),
      el('th', { scope: 'col' }, ['Flags']),
    ])]),
    el('tbody', {}, rows),
  ]);
}

function blockedResourceTable(resources) {
  if (!resources.blockedList.length) {
    return el('p', { class: 'dim', text: `All ${resources.cssTotal + resources.jsTotal} stylesheets and scripts are reachable.` });
  }
  return el('table', { class: 'dt dt--compact' }, [
    el('caption', { class: 'visually-hidden', text: 'Resources Googlebot cannot fetch' }),
    el('thead', {}, [el('tr', {}, [
      el('th', { scope: 'col' }, ['Resource']),
      el('th', { scope: 'col' }, ['Type']),
      el('th', { scope: 'col' }, ['Reason']),
      el('th', { scope: 'col' }, ['Matched rule']),
    ])]),
    el('tbody', {}, resources.blockedList.map(resource => el('tr', {}, [
      el('td', { class: 'mono ellipsis', title: resource.url, text: resource.url }),
      el('td', { class: 'mono', text: resource.type }),
      el('td', { class: 'mono', text: resource.reason ?? '—' }),
      el('td', { class: 'mono dim', text: resource.matchedRule ?? (resource.isThirdParty ? 'third party' : '—') }),
    ]))),
  ]);
}

/**
 * Where this page sits in the site's own link graph. Inbound links are what a
 * link-following crawler uses to find it at all, and the raw-HTML count is what
 * an AI crawler can follow.
 */
function linkSection(detail) {
  const graph = detail.graph;
  const linkRow = (label, value, hint) => el('div', { class: 'category-bar' }, [
    el('span', { class: 'category-name', text: label }),
    el('span', { class: 'dim micro', text: hint ?? '' }),
    el('span', { class: 'category-value num', text: value }),
  ]);

  const table = (title, rows, columns) => el('div', { class: 'task-section' }, [
    el('div', { class: 'card-label', text: title }),
    rows.length
      ? el('table', { class: 'dt dt--compact' }, [
        el('thead', {}, [el('tr', {}, columns.map(c => el('th', { scope: 'col' }, [c.label])))]),
        el('tbody', {}, rows.map(row => el('tr', {}, columns.map(c => c.render(row))))),
      ])
      : el('p', { class: 'dim micro', text: 'None.' }),
  ]);

  return el('div', { class: 'stack' }, [
    el('div', { class: 'category-bars' }, [
      linkRow('Inbound links', fmt.int(graph.inlinks), 'pages linking here'),
      linkRow('…in raw HTML', fmt.int(graph.inlinksRaw), graph.inlinksRaw === 0 && graph.inlinks > 0
        ? 'no AI crawler can follow any of them' : 'followable without JavaScript'),
      linkRow('Outbound links', fmt.int(graph.outlinks), 'internal links from this page'),
      linkRow('Unique anchor texts', fmt.int(graph.uniqueAnchors), 'how this page is described'),
      linkRow('Crawl depth', graph.crawlDepth === null ? 'unreachable' : String(graph.crawlDepth), 'clicks from an entry point'),
      linkRow('Internal link score', fmt.num(graph.linkScore, 1), GLOSSARY.linkScore),
    ]),

    table('Linked from', detail.inlinks.slice(0, 20), [
      { label: 'Page', render: row => el('td', { class: 'mono ellipsis', title: row.fromUrl, text: row.fromUrl }) },
      { label: 'Anchor text', render: row => el('td', { class: 'ellipsis', text: row.anchor || '—' }) },
      { label: 'In raw HTML', render: row => el('td', { class: 'mono', text: row.inRaw ? 'yes' : 'JS only' }) },
    ]),

    table('Links to', detail.outlinks.slice(0, 20), [
      { label: 'Target', render: row => el('td', { class: 'mono ellipsis', title: row.toUrl, text: row.toUrl }) },
      { label: 'Anchor text', render: row => el('td', { class: 'ellipsis', text: row.anchor || '—' }) },
      { label: 'Status', render: row => el('td', { class: 'mono', text: row.toStatus === null || row.toStatus === undefined ? 'not crawled' : String(row.toStatus) }) },
    ]),
  ]);
}

function definitionList(entries) {
  return el('dl', { class: 'deflist' }, entries.flatMap(([term, value]) => [
    el('dt', { text: term }),
    el('dd', { class: 'mono', text: value === null || value === undefined || value === '' ? '—' : String(value) }),
  ]));
}

function technicalSection(detail) {
  const headers = Object.entries(detail.http.headers ?? {})
    .filter(([key]) => ['content-type', 'x-robots-tag', 'cache-control', 'server', 'cf-ray', 'content-encoding'].includes(key));

  return el('div', { class: 'stack' }, [
    definitionList([
      ['Title', detail.meta.title],
      ['Title (rendered)', detail.meta.titleRendered],
      ['H1', detail.meta.h1],
      ['Meta description', detail.meta.metaDescription],
      ['Meta robots', detail.meta.metaRobots],
      ['Canonical', detail.meta.canonical],
      ['Canonical state', detail.meta.canonicalState],
      ['In sitemap', detail.meta.inSitemap ? 'yes' : 'no'],
      ['Final URL', detail.finalUrl],
      ['Status', detail.http.status],
      ['Redirect hops', detail.http.hops],
      ['TTFB', fmt.ms(detail.timing.ttfbMs)],
      ['DOM ready', fmt.ms(detail.timing.domReadyMs)],
      ['Load', fmt.ms(detail.timing.loadMs)],
      ['Console errors', detail.render.consoleErrors],
      ['Uncaught JS errors', detail.render.pageErrors],
      ['Render fallback used', detail.render.fallbackUsed ? 'yes' : 'no'],
      ...(detail.psi
        ? [['LCP (PSI)', fmt.ms(detail.psi.lcpMs)], ['CLS (PSI)', detail.psi.cls], ['INP (PSI)', fmt.ms(detail.psi.inpMs)]]
        : []),
    ]),
    detail.http.redirectChain?.length
      ? el('div', {}, [
        el('div', { class: 'card-label', text: 'Redirect chain' }),
        el('ol', { class: 'chain mono' }, detail.http.redirectChain.map(hop =>
          el('li', { text: `${hop.status} → ${hop.to}` }))),
      ])
      : null,
    headers.length
      ? el('div', {}, [
        el('div', { class: 'card-label', text: 'Response headers' }),
        definitionList(headers),
      ])
      : null,
    detail.render.errorSamples?.length
      ? el('div', {}, [
        el('div', { class: 'card-label', text: 'JavaScript errors' }),
        el('ul', { class: 'chain mono' }, detail.render.errorSamples.map(sample => el('li', { text: sample }))),
      ])
      : null,
    detail.meta.jsonld?.length
      ? el('div', {}, [
        el('div', { class: 'card-label', text: 'Structured data' }),
        el('ul', { class: 'chain mono' }, detail.meta.jsonld.map(block =>
          el('li', { text: `${block.valid ? '✓' : '✗'} ${block.types?.join(', ') || 'no @type'}` }))),
      ])
      : null,
  ]);
}

async function showDiff(scanId, urlId, closeParent) {
  let diff;
  try {
    diff = await api.urlDiff(scanId, urlId);
  } catch (err) {
    notifyError(err, 'Diff is unavailable');
    return;
  }

  // Opening on top of the URL drawer would stack two dialogs, two backdrops and
  // two focus traps.
  closeParent?.();

  const added = diff.hunks.filter(hunk => hunk.type === 'added');
  const renderedPane = el('pre', { class: 'mono' });
  if (diff.parts?.length) {
    // Full rendered text with the JS-injected runs tinted — showing only the
    // added fragments leaves the pane blank whenever nothing differs.
    for (const part of diff.parts) {
      if (part.type === 'removed') continue;
      renderedPane.append(part.type === 'added'
        ? el('span', { class: 'diff-added', text: part.text })
        : document.createTextNode(part.text));
    }
  } else {
    renderedPane.textContent = diff.rendered.text;
  }

  const summary = added.length
    ? `${added.reduce((sum, hunk) => sum + hunk.words, 0)} words appear only after JavaScript runs`
    : 'No difference — the raw HTML already contains everything the browser renders';

  openDrawer({
    title: 'Raw HTML vs rendered DOM',
    subtitle: `${fmt.int(diff.raw.words)} raw words · ${fmt.int(diff.rendered.words)} rendered words`,
    body: [
      el('p', { class: 'dim', text: summary }),
      el('div', { class: 'diff-panes' }, [
        el('div', { class: 'diff-pane' }, [
          el('div', { class: 'card-label', text: 'Raw HTML — what AI crawlers see' }),
          el('pre', { class: 'mono', text: diff.raw.text || '(nothing — this page is empty without JavaScript)' }),
        ]),
        el('div', { class: 'diff-pane' }, [
          el('div', { class: 'card-label', text: 'Rendered DOM — what Googlebot sees' }),
          renderedPane,
        ]),
      ]),
    ],
  });
}

/** S5 — the URL detail drawer. Sections remember their open state. */
export async function openUrlDrawer(scanId, urlId) {
  const openedFrom = location.hash.split('?')[0];
  let detail;
  try {
    detail = await api.urlDetail(scanId, urlId);
  } catch (err) {
    notifyError(err, 'Could not load that URL');
    return null;
  }
  // Navigated away while the detail loaded: a drawer now would cover a screen
  // it has nothing to do with.
  if (location.hash.split('?')[0] !== openedFrom) return null;

  const header = el('div', { class: 'row' }, [
    scoreChip(detail.score, detail.blocked, { size: 36 }),
    el('button', {
      class: 'btn btn--ghost btn--sm',
      onclick: async () => {
        notify[(await copyToClipboard(detail.url)) ? 'ok' : 'error']('URL copied');
      },
    }, ['Copy']),
    el('a', { class: 'btn btn--ghost btn--sm', href: detail.url, target: '_blank', rel: 'noreferrer noopener' }, ['Open ↗']),
  ]);

  // Assigned below; the diff button needs a handle to close this drawer before
  // opening its own.
  let drawer = null;

  const sections = [
    detail.blocked
      ? el('div', { class: 'block-reason' }, [
        el('strong', { text: 'Blocked: ' }),
        el('span', { text: `${detail.blockReason} — this page cannot be indexed as-is. It would score ${detail.rawScore} without this.` }),
      ])
      : null,
    collapsible({ id: 'categories', title: 'Score breakdown', prefs, children: categoryBars(detail.categories) }),
    collapsible({
      id: 'problems',
      title: `Problems (${detail.problems.length})`,
      prefs,
      children: detail.problems.length
        ? detail.problems.map(problemCard)
        : el('p', { class: 'dim', text: 'No problems found on this URL.' }),
    }),
    collapsible({
      id: 'parity',
      title: 'Content parity — raw HTML vs rendered page',
      prefs,
      children: [
        parityBar(detail.parity),
        detail.diff?.available
          ? el('button', { class: 'btn btn--sm', onclick: () => showDiff(scanId, urlId, () => drawer?.close()) }, ['View diff'])
          : el('p', { class: 'dim micro', text: 'Enable capture.rawHtml and capture.renderedHtml in Settings to diff this URL.' }),
      ],
    }),
    collapsible({ id: 'resources', title: 'Resource accessibility', prefs, children: blockedResourceTable(detail.resources) }),
    collapsible({ id: 'bots', title: `Bots (${detail.bots.length})`, prefs, children: botTable(detail.bots) }),
    detail.graph
      ? collapsible({
        id: 'links',
        title: `Internal links (${fmt.int(detail.graph.inlinks)} in · ${fmt.int(detail.graph.outlinks)} out)`,
        prefs,
        open: false,
        children: linkSection(detail),
      })
      : null,
    collapsible({ id: 'technical', title: 'Technical', prefs, open: false, children: technicalSection(detail) }),
  ].filter(Boolean);

  drawer = openDrawer({
    title: el('div', { class: 'drawer-url mono', title: detail.url, text: detail.url }),
    subtitle: `${detail.grade} · ${fmt.int(detail.parity.rawWords)} raw / ${fmt.int(detail.parity.renderedWords)} rendered words`,
    header,
    body: sections.length ? sections : emptyState('No detail recorded for this URL.'),
  });
  return drawer;
}
