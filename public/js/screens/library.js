import { el, fmt, debounce, createDisposer, copyToClipboard } from '../util.js';
import { api } from '../api.js';
import { emptyState, panel, metricCard } from '../components/ui.js';
import { notify, notifyError } from '../components/toast.js';
import { replaceHashQuery } from '../hashQuery.js';

/**
 * S13 — URL library. Every URL ever crawled, per site, split into folders, with
 * a copy button on each level.
 *
 * The site-structure screen answers "how is this scan's site organised". This
 * one answers "give me the URLs" — the thing you want when the list has to go
 * into a spreadsheet, a ticket, or another tool. Everything here is plain text
 * by design: one URL per line, no numbering, no bullets, nothing to strip out.
 */
export async function libraryScreen({ params, query }) {
  const disposer = createDisposer();
  const selected = params.domain ? decodeURIComponent(params.domain) : null;
  const initialFilter = (query.q ?? '').trim().toLowerCase();

  let index;
  try {
    index = await api.library();
  } catch (err) {
    notifyError(err, 'Could not load the URL library');
    return { el: emptyState('The URL library could not be loaded.'), destroy: () => disposer.dispose(), title: 'URL library' };
  }

  if (!index.sites.length) {
    return {
      el: el('div', { class: 'screen stack' }, [
        el('h1', { class: 'page-title', text: 'URL library' }),
        emptyState('Nothing crawled yet. Run a scan and every URL it touches collects here.',
          el('a', { class: 'btn btn--primary', href: '#/new' }, ['New scan'])),
      ]),
      destroy: () => disposer.dispose(),
      title: 'URL library',
    };
  }

  const domain = selected ?? index.sites[0].domain;

  /** Copies text and says how much, because a silent copy is indistinguishable from a broken one. */
  async function copy(text, label) {
    const lines = text ? text.split('\n').length : 0;
    if (!lines) {
      notify.warn('Nothing to copy');
      return;
    }
    if (await copyToClipboard(text)) notify.ok(`${fmt.int(lines)} URL${lines === 1 ? '' : 's'} copied — ${label}`);
    else notify.warn('Could not reach the clipboard. Use the .txt link instead.');
  }

  const copyButton = (text, label, { primary = false } = {}) => el('button', {
    class: `btn btn--sm${primary ? ' btn--primary' : ''}`,
    onclick: () => copy(text, label),
  }, ['Copy']);

  const siteList = el('nav', { class: 'library-sites', 'aria-label': 'Crawled sites' },
    index.sites.map(site => el('a', {
      class: `library-site${site.domain === domain ? ' is-active' : ''}`,
      href: `#/library/${encodeURIComponent(site.domain)}`,
    }, [
      el('span', { class: 'library-site-name mono ellipsis', title: site.domain, text: site.domain }),
      el('span', { class: 'library-site-count mono', text: fmt.int(site.urls) }),
    ])));

  const body = el('div', { class: 'stack library-body' });

  let library;
  try {
    library = await api.libraryUrls(domain);
  } catch (err) {
    notifyError(err, `Could not load URLs for ${domain}`);
    body.append(emptyState('Those URLs could not be loaded.'));
  }

  if (library) {
    let filter = initialFilter;
    const search = el('input', {
      class: 'input input--sm',
      type: 'search',
      placeholder: 'Filter these URLs…',
      value: filter,
      'aria-label': `Filter ${domain} URLs`,
    });
    const results = el('div', { class: 'stack' });

    const visibleFolders = () => {
      const matching = folder => (filter
        ? folder.urls.filter(row => row.url.toLowerCase().includes(filter))
        : folder.urls);
      return library.folders
        .map(folder => ({ ...folder, urls: matching(folder) }))
        .filter(folder => folder.urls.length)
        .map(folder => ({ ...folder, plain: folder.urls.map(row => row.url).join('\n'), count: folder.urls.length }));
    };

    const copyAllButton = el('button', {
      class: 'btn btn--sm btn--primary',
      onclick: () => copy(
        visibleFolders().flatMap(folder => folder.urls.map(row => row.url)).join('\n'),
        filter ? `${domain}, filtered` : domain,
      ),
    }, ['Copy']);

    function renderResults() {
      const visible = visibleFolders();
      const shown = visible.reduce((sum, folder) => sum + folder.count, 0);
      results.replaceChildren(el('div', { class: 'grid-metrics' }, [
        metricCard({ label: 'URLs held', value: fmt.int(library.urlCount), sub: domain }),
        metricCard({ label: 'Folders', value: fmt.int(library.folders.length) }),
        metricCard({
          label: filter ? 'Matching the filter' : 'Ready to copy',
          value: fmt.int(shown),
          sub: filter ? `filtered by "${filter}"` : 'one URL per line',
        }),
      ]));

      if (library.truncated) {
        results.append(el('p', { class: 'dim micro', text: `Showing the first ${fmt.int(library.urlCount)} URLs. Use the .txt link for the rest.` }));
      }
      if (!visible.length) results.append(emptyState(`No URL here contains "${filter}".`));

      for (const folder of visible) {
        const list = el('ul', { class: 'library-urls mono' }, folder.urls.map(row => el('li', {}, [
          el('a', { class: 'library-url', href: row.url, target: '_blank', rel: 'noopener' }, [row.url]),
        ])));

        results.append(panel(
          `${folder.name}  ·  ${fmt.int(folder.count)}`,
          // Collapsed by default. A site with sixty folders is a wall of links
          // otherwise, and the count is what you scan for first.
          el('details', { class: 'library-folder', open: visible.length <= 3 }, [
            el('summary', { class: 'library-folder-summary' }, [`Show ${fmt.int(folder.count)} URL${folder.count === 1 ? '' : 's'}`]),
            list,
          ]),
          copyButton(folder.plain, folder.name),
        ));
      }
    }

    // Filtered in place: navigating on every keystroke rebuilt the screen and
    // took focus out of the box after the first character.
    const filterChanged = debounce(() => {
      filter = search.value.trim().toLowerCase();
      // In the hash so the filter survives a reload and can be shared.
      replaceHashQuery({ q: filter });
      renderResults();
    }, 120);
    disposer.listen(search, 'input', filterChanged);
    disposer.add(() => filterChanged.cancel());

    body.append(
      el('div', { class: 'row library-actions' }, [
        search,
        copyAllButton,
        el('a', {
          class: 'btn btn--sm',
          href: `/api/library/${encodeURIComponent(domain)}/urls.txt?download=1`,
        }, ['Download .txt']),
        el('a', {
          class: 'btn btn--sm',
          href: `/api/library/${encodeURIComponent(domain)}/urls.txt`,
          target: '_blank',
          rel: 'noopener',
        }, ['Open as text']),
      ]),
      results,
    );
    renderResults();
  }

  const root = el('div', { class: 'screen stack' }, [
    el('div', { class: 'screen-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'URL library' }),
        el('p', { class: 'dim micro', text: `${fmt.int(index.totals.urls)} URLs across ${index.totals.sites} sites, from ${index.totals.scans} scans. Plain text, one per line.` }),
      ]),
      el('a', { class: 'btn btn--sm', href: '#/new' }, ['New scan']),
    ]),
    el('div', { class: 'library-layout' }, [siteList, body]),
  ]);

  return { el: root, destroy: () => disposer.dispose(), title: 'URL library' };
}
