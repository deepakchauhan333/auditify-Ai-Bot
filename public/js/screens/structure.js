import { el, fmt, createDisposer } from '../util.js';
import { api } from '../api.js';
import { setActiveScan } from '../store.js';
import { scoreChip, metricCard, emptyState, panel } from '../components/ui.js';
import { createTable } from '../components/table.js';
import { openUrlDrawer } from './urlDetail.js';
import { notifyError } from '../components/toast.js';
import { TOKENS, GRADE_COLORS, gradeOf } from '../tokens.js';
import { GLOSSARY } from '../present.js';

const VIEWS = [
  { id: 'tree', label: 'Folders' },
  { id: 'orphans', label: 'Orphans' },
  { id: 'depth', label: 'Crawl depth' },
  { id: 'duplicates', label: 'Duplicates' },
  { id: 'broken', label: 'Broken links' },
  { id: 'linked', label: 'Most linked' },
];

/** Paths are what this screen is about — the origin is noise repeated on every row. */
function shortPath(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}` || '/';
  } catch {
    return url ?? '—';
  }
}

/**
 * S12 — Site structure. The site as its own folder tree, plus the reports that
 * only exist once the whole link graph is known.
 *
 * The URL explorer answers "which pages are bad". This answers "which *part of
 * the site* is bad", which is the level work actually gets assigned at. Each
 * drill-down is a fresh request for one level, so a 100k-URL scan never has to
 * put the whole tree in the browser.
 */
export async function structureScreen({ params, query, navigate }) {
  const disposer = createDisposer();
  const scanId = Number(params.id);
  setActiveScan(scanId);

  const view = VIEWS.some(entry => entry.id === query.view) ? query.view : 'tree';
  const path = query.path || '/';

  let scan = null;
  try {
    scan = await api.scan(scanId);
  } catch (err) {
    notifyError(err, 'Could not load this scan');
  }
  // Without link following every supplied URL is its own entry point, so every
  // depth is 0 — a number that reads as "perfectly shallow" but measured nothing.
  const followedLinks = scan?.configJson?.crawl?.followLinks !== false;
  const DEPTH_OFF_NOTE = 'Depth is measured when link following is on. This scan only checked the URLs it was given, so every page counts as an entry point and shows depth 0.';
  const depthUnmeasured = depths => !followedLinks || (depths.length > 0 && depths.every(depth => depth === 0 || depth === null));

  // Tables own listeners and a scroll handler; every one built here has to be
  // released when the screen unmounts, not just the last one.
  const tables = [];
  const track = table => {
    tables.push(table);
    return table.el;
  };
  disposer.add(() => {
    for (const table of tables) table.destroy();
    tables.length = 0;
  });

  const metrics = el('div', { class: 'grid-metrics' });
  const crumbs = el('nav', { class: 'path-crumbs', 'aria-label': 'Folder path' });
  const body = el('div', { class: 'stack' });

  const go = (nextView, nextPath = '/') =>
    navigate(`/scans/${scanId}/structure?view=${encodeURIComponent(nextView)}&path=${encodeURIComponent(nextPath)}`);

  const pathColumn = {
    key: 'url',
    label: 'Path',
    class: 'mono ellipsis',
    title: row => row.url,
    render: row => shortPath(row.url),
  };
  const scoreColumn = {
    key: 'score',
    label: 'Score',
    width: '72px',
    render: row => scoreChip(row.score, row.blocked),
  };
  const openRow = row => {
    if (row.urlId) openUrlDrawer(scanId, row.urlId);
  };

  function urlTable(caption, rows, columns, emptyMessage) {
    return track(createTable({ caption, rows, columns, emptyMessage, onRowClick: openRow }));
  }

  function note(text) {
    return el('p', { class: 'dim micro', text });
  }

  // ---- Folders -------------------------------------------------------------

  async function renderTree() {
    let structure;
    try {
      structure = await api.structure(scanId, path);
    } catch (err) {
      notifyError(err, 'Could not load the site structure');
      body.replaceChildren(emptyState('This section could not be loaded.'));
      return;
    }

    const totals = structure.totals;
    metrics.replaceChildren(
      metricCard({ label: 'URLs in section', value: fmt.int(totals.urls), sub: structure.path }),
      metricCard({
        label: 'Average score',
        value: totals.avgScore === null ? '—' : String(Math.round(totals.avgScore)),
        sub: `worst ${totals.worstScore ?? '—'}`,
        tone: totals.avgScore === null ? null : GRADE_COLORS[gradeOf(totals.avgScore)],
      }),
      metricCard({
        label: 'Blocking issues',
        value: fmt.int(totals.blockingIssues),
        sub: `${fmt.num(totals.issuesPerUrl, 1)} issues per URL`,
        tone: totals.blockingIssues ? TOKENS.bad : null,
      }),
      metricCard({
        label: 'Orphans',
        value: fmt.int(totals.orphans),
        sub: 'nothing links to them',
        tone: totals.orphans ? TOKENS.warnHot : null,
      }),
      followedLinks
        ? metricCard({
          label: 'Average depth',
          value: totals.avgDepth === null ? '—' : fmt.num(totals.avgDepth, 1),
          sub: 'clicks from an entry point',
        })
        : metricCard({ label: 'Average depth', value: '—', sub: 'not measured — link following was off', hint: DEPTH_OFF_NOTE }),
    );

    crumbs.replaceChildren(...structure.breadcrumbs.flatMap((crumb, index) => {
      const last = index === structure.breadcrumbs.length - 1;
      const button = el('button', {
        class: `path-crumb${last ? ' is-current' : ''}`,
        'aria-current': last ? 'page' : null,
        onclick: () => go('tree', crumb.path),
      }, [crumb.name]);
      return index === 0 ? [button] : [el('span', { class: 'crumb-sep dim', text: '/' }), button];
    }));

    const sections = [];

    if (structure.folders.length) {
      sections.push(panel(`Folders (${fmt.int(structure.folders.length)})`, track(createTable({
        caption: 'Folders in this section',
        rowKey: row => row.path,
        maxHeight: '38vh',
        onRowClick: row => go('tree', row.path),
        rows: structure.folders,
        emptyMessage: 'No sub-folders here.',
        columns: [
          {
            key: 'name',
            label: 'Folder',
            render: row => el('span', { class: 'folder-cell' }, [
              el('i', { class: 'folder-icon', 'aria-hidden': 'true', text: '▸' }),
              el('span', { class: 'mono', text: `${row.name}/` }),
            ]),
          },
          { key: 'urls', label: 'URLs', width: '78px', align: 'right', render: row => fmt.int(row.urls) },
          {
            key: 'avgScore',
            label: 'Avg score',
            width: '94px',
            render: row => (row.avgScore === null ? el('span', { class: 'dim', text: '—' }) : scoreChip(Math.round(row.avgScore), false)),
          },
          {
            key: 'blockingIssues',
            label: 'Blocking',
            width: '88px',
            align: 'right',
            render: row => el('span', { style: row.blockingIssues ? `color:${TOKENS.bad}` : null, text: fmt.int(row.blockingIssues) }),
          },
          { key: 'issuesPerUrl', label: 'Issues / URL', width: '104px', align: 'right', render: row => fmt.num(row.issuesPerUrl, 1) },
          {
            key: 'orphans',
            label: 'Orphans',
            width: '82px',
            align: 'right',
            render: row => el('span', { style: row.orphans ? `color:${TOKENS.warnHot}` : null, text: fmt.int(row.orphans) }),
          },
          {
            key: 'csrOnly',
            label: 'AI-blind',
            headerTitle: 'Pages whose content only appears after JavaScript runs — AI crawlers see them as empty.',
            width: '84px',
            align: 'right',
            render: row => el('span', { style: row.csrOnly ? `color:${TOKENS.tierRaw}` : null, text: fmt.int(row.csrOnly) }),
          },
          followedLinks
            ? { key: 'avgDepth', label: 'Depth', width: '70px', align: 'right', headerTitle: GLOSSARY.depth, render: row => (row.avgDepth === null ? '—' : fmt.num(row.avgDepth, 1)) }
            : null,
        ].filter(Boolean),
      }))));
    }

    const shown = structure.pages.length;
    const label = structure.pageCount > shown
      ? `Pages (showing ${fmt.int(shown)} of ${fmt.int(structure.pageCount)}, worst first)`
      : `Pages (${fmt.int(structure.pageCount)})`;

    sections.push(panel(label, track(createTable({
      caption: 'Pages in this folder',
      maxHeight: '50vh',
      onRowClick: openRow,
      rows: structure.pages,
      emptyMessage: 'No pages directly in this folder — open a sub-folder.',
      columns: [
        scoreColumn,
        pathColumn,
        { key: 'status', label: 'Status', width: '74px', align: 'right', render: row => row.status ?? '—' },
        {
          key: 'inlinks',
          label: 'Inlinks',
          width: '78px',
          align: 'right',
          render: row => el('span', { style: row.inlinks === 0 ? `color:${TOKENS.warnHot}` : null, text: row.inlinks ?? '—' }),
        },
        followedLinks
          ? { key: 'crawlDepth', label: 'Depth', width: '70px', align: 'right', headerTitle: GLOSSARY.depth, render: row => row.crawlDepth ?? '—' }
          : null,
        {
          key: 'linkScore',
          label: 'Link score',
          width: '92px',
          align: 'right',
          headerTitle: GLOSSARY.linkScore,
          render: row => (row.linkScore === null || row.linkScore === undefined ? '—' : fmt.num(row.linkScore, 1)),
        },
        { key: 'issues', label: 'Issues', width: '74px', align: 'right', render: row => fmt.int(row.issues) },
      ].filter(Boolean),
    }))));

    body.replaceChildren(...sections);
  }

  // ---- Structural reports --------------------------------------------------

  function renderReportMetrics(totals) {
    metrics.replaceChildren(
      metricCard({ label: 'Crawled URLs', value: fmt.int(totals.urls) }),
      metricCard({ label: 'Orphans', value: fmt.int(totals.orphans), sub: 'no inbound links', tone: totals.orphans ? TOKENS.warnHot : null }),
      metricCard({ label: 'Unreachable', value: fmt.int(totals.unreachable), sub: 'no path from an entry point', tone: totals.unreachable ? TOKENS.bad : null }),
      metricCard({ label: 'Duplicate URLs', value: fmt.int(totals.duplicateUrls), sub: 'identical readable text' }),
      followedLinks
        ? metricCard({ label: 'Deepest page', value: totals.maxDepth === null ? '—' : String(totals.maxDepth), sub: 'clicks from an entry point' })
        : metricCard({ label: 'Deepest page', value: '—', sub: 'not measured — link following was off', hint: DEPTH_OFF_NOTE }),
    );
  }

  function depthOffPanel() {
    return panel('Crawl depth was not measured', el('div', { class: 'stack' }, [
      note(DEPTH_OFF_NOTE),
      note('Turn on link following (crawl.followLinks) and re-run the scan to see how many clicks each page sits from the home page.'),
    ]));
  }

  function renderOrphans(data) {
    const depthKnown = !depthUnmeasured(data.orphans.map(row => row.crawlDepth));
    body.replaceChildren(panel(`Orphan pages (${fmt.int(data.orphans.length)})`, el('div', { class: 'stack' }, [
      note('Nothing on the site links to these. A crawler that follows links never arrives, and they receive no internal link signal — being in the sitemap is not a substitute.'),
      followedLinks
        ? null
        : note('Link following was off, so only links between the URLs you supplied were seen. A page listed here may still be linked from a page this scan never fetched.'),
      urlTable('Orphan pages', data.orphans, [
        scoreColumn,
        pathColumn,
        depthKnown ? { key: 'crawlDepth', label: 'Depth', width: '70px', align: 'right', render: row => row.crawlDepth ?? '—' } : null,
        { key: 'issues', label: 'Issues', width: '74px', align: 'right', render: row => fmt.int(row.issues) },
      ].filter(Boolean), 'No orphans — every crawled page is linked from somewhere.'),
    ].filter(Boolean))));
  }

  function renderDepth(data) {
    if (depthUnmeasured(data.depthDistribution.flatMap(row => (row.urls ? [row.depth] : [])))) {
      body.replaceChildren(depthOffPanel());
      return;
    }
    const max = Math.max(1, ...data.depthDistribution.map(row => row.urls));
    const histogram = el('div', { class: 'depth-histogram' }, data.depthDistribution.map(row => el('div', { class: 'depth-row' }, [
      el('span', { class: 'depth-label mono', text: `${row.depth} click${row.depth === 1 ? '' : 's'}` }),
      el('span', { class: 'depth-track' }, [el('i', { style: `width:${(row.urls / max) * 100}%` })]),
      el('span', { class: 'depth-count mono num', text: fmt.int(row.urls) }),
    ])));

    const sections = [
      panel('How deep the site goes', el('div', { class: 'stack' }, [
        note('Crawl depth is the fewest link hops between an entry point and the page. Pages further out are crawled less often and receive less internal link weight.'),
        data.depthDistribution.length ? histogram : emptyState('No depth data — run a scan with link following enabled.'),
      ])),
      panel(`Deepest pages (${fmt.int(data.deepest.length)})`, urlTable('Deepest pages', data.deepest, [
        { key: 'crawlDepth', label: 'Depth', width: '74px', align: 'right', render: row => row.crawlDepth },
        scoreColumn,
        pathColumn,
        { key: 'inlinks', label: 'Inlinks', width: '78px', align: 'right', render: row => row.inlinks ?? '—' },
      ], 'No page has a depth yet.')),
      data.unreachable.length
        ? panel(`Not reachable by links (${fmt.int(data.unreachable.length)})`, el('div', { class: 'stack' }, [
          note('These were scanned because you supplied them or a sitemap listed them, but no chain of links leads to them from any entry point.'),
          urlTable('Unreachable pages', data.unreachable, [
            scoreColumn,
            pathColumn,
            { key: 'inlinks', label: 'Inlinks', width: '78px', align: 'right', render: row => row.inlinks ?? '—' },
          ], 'Everything is reachable.'),
        ]))
        : null,
    ];

    // replaceChildren() stringifies anything that is not a Node, so a `null`
    // section would render the literal text "null".
    body.replaceChildren(...sections.filter(Boolean));
  }

  function renderDuplicates(data) {
    const groups = data.duplicates.map(group => el('article', { class: 'dupe-group' }, [
      el('header', { class: 'dupe-head' }, [
        el('span', { class: 'badge badge--medium', text: `${group.count} identical` }),
        el('span', { class: 'mono ellipsis', title: group.canonical ?? '', text: shortPath(group.canonical) }),
      ]),
      el('ul', { class: 'task-urls mono' }, group.urls.map(row => el('li', {}, [
        el('button', { class: 'chip-link', onclick: () => openRow(row) }, [shortPath(row.url)]),
      ]))),
    ]));

    body.replaceChildren(panel(`Duplicate content clusters (${fmt.int(data.duplicates.length)})`, el('div', { class: 'stack' }, [
      note('These URLs return identical readable text. A search engine picks one of them and discards the rest — pick it yourself with a canonical tag, or the choice is made for you.'),
      groups.length ? el('div', { class: 'stack' }, groups) : emptyState('No duplicate content found.'),
    ])));
  }

  async function renderBroken() {
    let items = [];
    try {
      items = (await api.brokenLinks(scanId)).items;
    } catch (err) {
      notifyError(err, 'Could not load broken links');
    }

    body.replaceChildren(panel(`Broken internal links (${fmt.int(items.length)})`, el('div', { class: 'stack' }, [
      note('Links on your pages pointing at internal URLs that returned an error. Both ends were crawled in this scan, so these are confirmed, not inferred.'),
      track(createTable({
        caption: 'Broken internal links',
        rows: items,
        emptyMessage: 'No broken internal links.',
        rowKey: row => `${row.fromUrl} → ${row.toUrl}`,
        columns: [
          { key: 'fromUrl', label: 'On page', class: 'mono ellipsis', title: row => row.fromUrl, render: row => shortPath(row.fromUrl) },
          { key: 'toUrl', label: 'Links to', class: 'mono ellipsis', title: row => row.toUrl, render: row => shortPath(row.toUrl) },
          { key: 'anchor', label: 'Anchor text', width: '200px', class: 'ellipsis', render: row => row.anchor || '—' },
          {
            key: 'status',
            label: 'Status',
            width: '92px',
            align: 'right',
            render: row => el('span', { style: `color:${TOKENS.bad}`, text: row.status ?? row.error ?? '—' }),
          },
        ],
      })),
    ])));
  }

  function renderMostLinked(data) {
    body.replaceChildren(panel('Strongest pages by internal link score', el('div', { class: 'stack' }, [
      note('PageRank over your own internal links, 0–100 relative to your strongest page. This is which pages your site promotes — it says nothing about external authority, which no free source provides.'),
      urlTable('Most linked pages', data.mostLinked, [
        { key: 'linkScore', label: 'Link score', width: '100px', align: 'right', headerTitle: GLOSSARY.linkScore, render: row => fmt.num(row.linkScore, 1) },
        scoreColumn,
        pathColumn,
        { key: 'inlinks', label: 'Inlinks', width: '78px', align: 'right', render: row => row.inlinks ?? '—' },
        { key: 'crawlDepth', label: 'Depth', width: '70px', align: 'right', render: row => row.crawlDepth ?? '—' },
      ], 'No link data.'),
    ])));
  }

  async function renderReport() {
    let data;
    try {
      data = await api.structureReports(scanId);
    } catch (err) {
      notifyError(err, 'Could not load the structural reports');
      body.replaceChildren(emptyState('The structural reports could not be loaded.'));
      return;
    }

    // Without a graph every one of these numbers is "not measured", and an
    // "Orphans 0" card would read as a clean bill of health for a check that
    // never ran.
    if (!data.totals.graphed) {
      metrics.replaceChildren(metricCard({ label: 'Crawled URLs', value: fmt.int(data.totals.urls) }));
      body.replaceChildren(panel('No link graph for this scan', el('div', { class: 'stack' }, [
        note('These reports are built from the internal link graph, and this scan has none — it predates graph building, or every URL failed before its links could be read.'),
        note('Re-run the scan to get orphans, crawl depth, duplicate clusters, broken links and internal link scores. The Folders tab works either way.'),
        el('a', { class: 'btn', href: '#/new' }, ['New scan']),
      ])));
      return;
    }

    renderReportMetrics(data.totals);

    if (view === 'orphans') renderOrphans(data);
    else if (view === 'depth') renderDepth(data);
    else if (view === 'duplicates') renderDuplicates(data);
    else if (view === 'broken') await renderBroken();
    else renderMostLinked(data);
  }

  const root = el('div', { class: 'screen stack' }, [
    el('div', { class: 'screen-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'Site structure' }),
        el('p', { class: 'dim micro', text: 'Every folder judged as a folder. Click one to go deeper.' }),
      ]),
      el('a', { class: 'btn btn--sm', href: `#/scans/${scanId}/plan` }, ['Action plan']),
    ]),
    el('div', { class: 'tabs', role: 'tablist' }, VIEWS.map(entry => el('button', {
      class: `tab${entry.id === view ? ' is-active' : ''}`,
      role: 'tab',
      'aria-selected': String(entry.id === view),
      onclick: () => go(entry.id, entry.id === 'tree' ? path : '/'),
    }, [entry.label]))),
    crumbs,
    metrics,
    body,
  ]);

  if (view === 'tree') await renderTree();
  else await renderReport();

  return { el: root, destroy: () => disposer.dispose(), title: 'Site structure' };
}
