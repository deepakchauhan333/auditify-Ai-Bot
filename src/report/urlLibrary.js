import { sites, siteUrls, totals } from '../db/queries/urlLibrary.js';

/**
 * The URL library: everything crawled, per site, split into folders.
 *
 * Folders are derived here rather than in SQL. Extracting a path segment in
 * SQLite means nested `instr`/`substr` that is unreadable and wrong at the
 * edges; a site holds tens of thousands of URLs at most, and splitting those in
 * JavaScript takes single-digit milliseconds.
 */

/** First path segment, or `/` for a root-level URL. */
function folderOf(url) {
  try {
    const segments = new URL(url).pathname.split('/').filter(Boolean);
    return segments.length ? `/${segments[0]}` : '/';
  } catch {
    return '/';
  }
}

export function librarySites() {
  return { sites: sites(), totals: totals() };
}

/**
 * One site's URLs, grouped into folders, biggest folder first.
 *
 * Every level also carries the URLs as a plain newline-joined string, because
 * the point of this screen is pasting them somewhere else and building that
 * string in the browser from a 20,000-item array is work done twice.
 */
export function libraryUrls(domain, { limit = 20000 } = {}) {
  const rows = siteUrls(domain, { limit });
  if (!rows.length) return null;

  const folders = new Map();
  for (const row of rows) {
    const name = folderOf(row.url);
    if (!folders.has(name)) folders.set(name, []);
    folders.get(name).push(row);
  }

  return {
    domain,
    urlCount: rows.length,
    truncated: rows.length >= limit,
    plain: rows.map(row => row.url).join('\n'),
    folders: [...folders.entries()]
      .map(([name, urls]) => ({
        name,
        count: urls.length,
        plain: urls.map(row => row.url).join('\n'),
        urls,
      }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}

/** Plain text for the copy-everything and download buttons. */
export function libraryPlainText(domain, { limit = 20000 } = {}) {
  return siteUrls(domain, { limit }).map(row => row.url).join('\n');
}

export { folderOf };
