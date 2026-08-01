import { getDb } from '../db/index.js';
import { getScan } from '../db/queries/scans.js';

/**
 * Groups a scan's URLs into the site's own folder structure so a section can be
 * judged as a section. "The whole /blog tree averages 41 and is nine clicks
 * deep" is a different, more useful statement than a thousand individual rows,
 * and it is the level at which a team actually assigns work.
 *
 * The tree is built in memory from one query rather than in SQL: path splitting
 * in SQLite means recursive CTEs and string arithmetic, and a scan is bounded at
 * 100k rows, which groups in milliseconds.
 */
const ROW_SQL = `
  SELECT u.id        AS urlId,
         u.normalized_url AS url,
         r.score, r.grade, r.blocked, r.parity_verdict AS parityVerdict,
         r.http_status AS status, r.raw_word_count AS rawWords,
         g.inlinks, g.crawl_depth AS crawlDepth, g.link_score AS linkScore,
         g.duplicate_of AS duplicateOf,
         (SELECT COUNT(*) FROM problems p
           WHERE p.url_id = u.id AND p.severity IN ('critical','high')) AS blockingIssues,
         (SELECT COUNT(*) FROM problems p WHERE p.url_id = u.id) AS issues
  FROM urls u
  JOIN url_results r ON r.url_id = u.id
  LEFT JOIN url_graph g ON g.url_id = u.id
  WHERE u.scan_id = ?`;

function pathSegments(url) {
  try {
    return segmentsOf(new URL(url).pathname);
  } catch {
    return [];
  }
}

/** The `path` argument is a bare pathname, which `new URL()` cannot parse alone. */
function segmentsOf(pathname) {
  return decodeURIComponent(pathname).split('/').filter(Boolean);
}

function emptyAggregate() {
  return {
    urls: 0,
    scoreSum: 0,
    scored: 0,
    blocked: 0,
    csrOnly: 0,
    orphans: 0,
    duplicates: 0,
    issues: 0,
    blockingIssues: 0,
    depthSum: 0,
    depthCount: 0,
    worstScore: null,
  };
}

function accumulate(target, row) {
  target.urls++;
  if (row.score !== null) {
    target.scoreSum += row.score;
    target.scored++;
    target.worstScore = target.worstScore === null ? row.score : Math.min(target.worstScore, row.score);
  }
  if (row.blocked) target.blocked++;
  if (row.parityVerdict === 'csr-only') target.csrOnly++;
  if (row.inlinks === 0) target.orphans++;
  if (row.duplicateOf !== null && row.duplicateOf !== undefined) target.duplicates++;
  target.issues += row.issues ?? 0;
  target.blockingIssues += row.blockingIssues ?? 0;
  if (row.crawlDepth !== null && row.crawlDepth !== undefined) {
    target.depthSum += row.crawlDepth;
    target.depthCount++;
  }
}

function finalise(aggregate, name, path) {
  return {
    name,
    path,
    urls: aggregate.urls,
    avgScore: aggregate.scored ? Number((aggregate.scoreSum / aggregate.scored).toFixed(1)) : null,
    worstScore: aggregate.worstScore,
    blocked: aggregate.blocked,
    csrOnly: aggregate.csrOnly,
    orphans: aggregate.orphans,
    duplicates: aggregate.duplicates,
    issues: aggregate.issues,
    blockingIssues: aggregate.blockingIssues,
    avgDepth: aggregate.depthCount ? Number((aggregate.depthSum / aggregate.depthCount).toFixed(1)) : null,
    issuesPerUrl: aggregate.urls ? Number((aggregate.issues / aggregate.urls).toFixed(1)) : 0,
  };
}

/**
 * One level of the tree at `path`, plus the pages that live directly in it.
 * Drilling in is another call with a longer path — the client never has to hold
 * the whole tree.
 */
export function buildStructure(scanId, { path = '/', pageLimit = 500 } = {}) {
  const scan = getScan(scanId);
  if (!scan) return null;

  const prefix = segmentsOf(path);
  const rows = getDb().prepare(ROW_SQL).all(scanId);

  const inScope = [];
  for (const row of rows) {
    const segments = pathSegments(row.url);
    // Only rows inside the current path participate in this level.
    if (segments.length < prefix.length) continue;
    if (prefix.some((segment, index) => segments[index] !== segment)) continue;
    inScope.push({ row, rest: segments.slice(prefix.length) });
  }

  // A name is a folder only if something lives beneath it. `/about` on its own
  // is a page; `/blog` is a folder because `/blog/post` exists — and once it is
  // one, `/blog` itself belongs to it, so the folder's counts match what you see
  // after drilling in.
  const folderNames = new Set(inScope.filter(entry => entry.rest.length > 1).map(entry => entry.rest[0]));

  const folders = new Map();
  const pages = [];
  const here = emptyAggregate();

  for (const { row, rest } of inScope) {
    accumulate(here, row);

    const name = rest[0];
    if (rest.length === 0 || !folderNames.has(name)) {
      pages.push(row);
      continue;
    }

    if (!folders.has(name)) folders.set(name, emptyAggregate());
    accumulate(folders.get(name), row);
  }

  const basePath = prefix.length ? `/${prefix.join('/')}` : '';
  const children = [...folders.entries()]
    .map(([name, aggregate]) => finalise(aggregate, name, `${basePath}/${name}`))
    // Worst sections first — this screen exists to find where the problems live.
    .sort((a, b) => b.blockingIssues - a.blockingIssues || (a.avgScore ?? 101) - (b.avgScore ?? 101) || b.urls - a.urls);

  const breadcrumbs = [{ name: '/', path: '/' }];
  prefix.forEach((segment, index) => {
    breadcrumbs.push({ name: segment, path: `/${prefix.slice(0, index + 1).join('/')}` });
  });

  return {
    scanId,
    scanName: scan.name,
    path: basePath || '/',
    breadcrumbs,
    totals: finalise(here, basePath || '/', basePath || '/'),
    folders: children,
    pages: pages
      .sort((a, b) => (a.score ?? 101) - (b.score ?? 101))
      .slice(0, pageLimit)
      .map(row => ({
        urlId: row.urlId,
        url: row.url,
        score: row.score,
        grade: row.grade,
        blocked: !!row.blocked,
        status: row.status,
        parityVerdict: row.parityVerdict,
        rawWords: row.rawWords,
        inlinks: row.inlinks,
        crawlDepth: row.crawlDepth,
        linkScore: row.linkScore,
        issues: row.issues,
        blockingIssues: row.blockingIssues,
      })),
    pageCount: pages.length,
  };
}

/**
 * The structural reports a crawler is expected to produce, in one payload so the
 * screen can switch views without another round trip.
 */
export function buildStructureReports(scanId, { limit = 200 } = {}) {
  const db = getDb();
  const rows = db.prepare(ROW_SQL).all(scanId);
  if (!rows.length) return null;

  // A URL only has a url_graph row once the graph has been built. Without one,
  // "0 orphans" would mean "not measured", and reporting that as "every page is
  // linked" is exactly the confident-but-wrong claim this tool must not make.
  const graphed = rows.filter(row => row.linkScore !== null && row.linkScore !== undefined).length;

  const withDepth = rows.filter(row => row.crawlDepth !== null && row.crawlDepth !== undefined);
  const depthBuckets = new Map();
  for (const row of withDepth) depthBuckets.set(row.crawlDepth, (depthBuckets.get(row.crawlDepth) ?? 0) + 1);

  const duplicateGroups = new Map();
  for (const row of rows) {
    if (row.duplicateOf === null || row.duplicateOf === undefined) continue;
    if (!duplicateGroups.has(row.duplicateOf)) duplicateGroups.set(row.duplicateOf, []);
    duplicateGroups.get(row.duplicateOf).push(row);
  }
  const canonicalById = new Map(rows.map(row => [row.urlId, row.url]));

  return {
    orphans: rows
      .filter(row => row.inlinks === 0)
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
      .slice(0, limit)
      .map(pick),

    deepest: withDepth
      .sort((a, b) => b.crawlDepth - a.crawlDepth)
      .slice(0, limit)
      .map(pick),

    unreachable: rows
      .filter(row => row.crawlDepth === null || row.crawlDepth === undefined)
      .slice(0, limit)
      .map(pick),

    mostLinked: rows
      .filter(row => row.linkScore !== null && row.linkScore !== undefined)
      .sort((a, b) => b.linkScore - a.linkScore)
      .slice(0, 50)
      .map(pick),

    duplicates: [...duplicateGroups.entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, limit)
      .map(([canonicalId, members]) => ({
        canonical: canonicalById.get(canonicalId) ?? null,
        count: members.length + 1,
        urls: members.slice(0, 10).map(pick),
      })),

    depthDistribution: [...depthBuckets.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([depth, urls]) => ({ depth, urls })),

    totals: {
      urls: rows.length,
      graphed,
      orphans: rows.filter(row => row.inlinks === 0).length,
      unreachable: rows.length - withDepth.length,
      duplicateUrls: [...duplicateGroups.values()].reduce((sum, group) => sum + group.length, 0),
      maxDepth: withDepth.length ? Math.max(...withDepth.map(row => row.crawlDepth)) : null,
    },
  };
}

function pick(row) {
  return {
    urlId: row.urlId,
    url: row.url,
    score: row.score,
    blocked: !!row.blocked,
    inlinks: row.inlinks,
    crawlDepth: row.crawlDepth,
    linkScore: row.linkScore,
    issues: row.issues,
  };
}
