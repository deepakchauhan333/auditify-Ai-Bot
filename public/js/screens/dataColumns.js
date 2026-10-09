import { el, fmt } from '../util.js';
import { GLOSSARY } from '../present.js';
import {
  statusClass, lengthState, isThin, changedTitle, canonicalLabel, parityLabel, blockReasonLabel, directiveTone,
} from '../dataTabs.js';

/**
 * Column sets for each Data tab, in the shape `createTable` takes. Every value
 * here comes from a crawled page and reaches the DOM through `el()` text or
 * `textContent` — never markup.
 *
 * A column is sortable only when the server lists its key for the tab, so a
 * header can never send a sort the API would reject.
 */

const dim = text => el('span', { class: 'dim', text });

function pill(text, tone, title = null) {
  return el('span', { class: `data-pill data-pill--${tone}`, title, text });
}

const urlColumn = { key: 'url', label: 'URL', minWidth: 260, class: 'url mono ellipsis', title: row => row.url, render: row => row.url };

function textColumn(key, label, { minWidth = 240, width = null, mono = false, headerTitle = null, value = row => row[key] } = {}) {
  return {
    key,
    label,
    width,
    minWidth,
    headerTitle,
    class: `ellipsis${mono ? ' mono' : ''}`,
    title: row => value(row) || null,
    render: row => value(row) || dim('—'),
  };
}

const LENGTH_FLAG = { over: { tone: 'bad', mark: '▲' }, under: { tone: 'warn', mark: '▼' } };

/** Character count, flagged against the scan's own limits so the flag agrees with the filter counts. */
function lengthColumn(key, label, { valueKey, min, max, noun }) {
  return {
    key,
    label,
    width: '96px',
    align: 'right',
    headerTitle: `Characters. Flagged outside ${min ?? '?'}–${max ?? '?'}, the limits this scan ran with.`,
    title: row => {
      const state = lengthState(row[valueKey], { min, max });
      if (state === 'over') return `Longer than the ${max}-character maximum — search results will cut the ${noun} off.`;
      if (state === 'under') return `Shorter than the ${min}-character minimum.`;
      return null;
    },
    render: row => {
      const length = row[valueKey];
      const flag = LENGTH_FLAG[lengthState(length, { min, max })];
      if (length === null || length === undefined) return dim('—');
      if (!flag) return fmt.int(length);
      return el('span', { class: `len-flag len-flag--${flag.tone}`, text: `${fmt.int(length)} ${flag.mark}` });
    },
  };
}

function numberColumn(key, label, { width = '96px', value = row => row[key], tone = () => null, headerTitle = null } = {}) {
  return {
    key,
    label,
    width,
    align: 'right',
    headerTitle,
    render: row => {
      const number = value(row);
      if (number === null || number === undefined) return dim('—');
      const colour = tone(row);
      return colour ? el('span', { class: `text-${colour}`, text: fmt.int(number) }) : fmt.int(number);
    },
  };
}

function responseCodeColumns() {
  return [
    {
      key: 'status',
      label: 'Status',
      width: '92px',
      headerTitle: 'Final HTTP status, after any redirects',
      title: row => (row.redirectHops ? `Final status after ${row.redirectHops} redirect${row.redirectHops === 1 ? '' : 's'}` : null),
      render: row => {
        const bucket = statusClass(row.status);
        return pill(row.status === null || row.status === undefined ? 'None' : String(row.status), `status-${bucket}`);
      },
    },
    urlColumn,
    {
      key: 'finalUrl',
      label: 'Redirects to',
      minWidth: 220,
      class: 'url mono ellipsis',
      headerTitle: 'Where the URL ended up, when it redirected',
      title: row => (row.redirectHops ? row.finalUrl : null),
      render: row => (row.redirectHops && row.finalUrl ? row.finalUrl : dim('—')),
    },
    numberColumn('hops', 'Hops', { width: '76px', value: row => row.redirectHops, tone: row => (row.redirectHops >= 2 ? 'warn' : null), headerTitle: 'Redirects followed before the final response' }),
    {
      key: 'ttfb',
      label: 'TTFB',
      width: '86px',
      align: 'right',
      headerTitle: 'Time to first byte',
      render: row => fmt.ms(row.ttfbMs),
    },
    textColumn('contentType', 'Content type', { width: '170px', minWidth: null, mono: true }),
    {
      key: 'blockReason',
      label: 'Indexable',
      width: '170px',
      headerTitle: 'Whether a search engine may index the page, and why not',
      title: row => blockReasonLabel(row.blockReason),
      render: row => (row.blockReason ? pill(blockReasonLabel(row.blockReason), 'bad') : dim('Yes')),
    },
  ];
}

function titleColumns(limits, filter) {
  const columns = [
    urlColumn,
    textColumn('title', 'Title', { minWidth: 260 }),
    lengthColumn('length', 'Length', { valueKey: 'titleLength', min: limits.titleMinChars, max: limits.titleMaxChars, noun: 'title' }),
    textColumn('titleRendered', 'Title after JS', {
      minWidth: 200,
      headerTitle: 'Shown only when JavaScript changed the title — bots that do not run it see the original',
      value: row => changedTitle(row.title, row.titleRendered),
    }),
  ];
  // The H1 only matters next to the title when the question is whether they repeat each other.
  if (filter === 'same-as-h1') columns.push(textColumn('h1', 'H1', { minWidth: 200 }));
  return columns;
}

function metaDescriptionColumns(limits) {
  return [
    urlColumn,
    textColumn('description', 'Meta description', { minWidth: 320, value: row => row.metaDescription }),
    lengthColumn('length', 'Length', {
      valueKey: 'metaDescriptionLength', min: limits.descMinChars, max: limits.descMaxChars, noun: 'description',
    }),
  ];
}

function h1Columns() {
  return [
    urlColumn,
    textColumn('h1', 'First H1', { minWidth: 280 }),
    {
      key: 'count',
      label: 'H1s',
      width: '76px',
      align: 'right',
      headerTitle: 'How many H1 elements the page has. Exactly one is the norm.',
      render: row => {
        if (row.h1Count === null || row.h1Count === undefined) return dim('—');
        if (row.h1Count === 0) return el('span', { class: 'text-bad', text: '0' });
        if (row.h1Count > 1) return el('span', { class: 'text-warn', title: 'More than one H1', text: fmt.int(row.h1Count) });
        return '1';
      },
    },
    numberColumn('h1Length', 'Length', { width: '86px' }),
  ];
}

function canonicalColumns() {
  return [
    urlColumn,
    textColumn('canonical', 'Canonical URL', { minWidth: 260, mono: true }),
    {
      key: 'state',
      label: 'Canonical',
      width: '200px',
      title: row => canonicalLabel(row.canonicalState).help,
      render: row => {
        const state = canonicalLabel(row.canonicalState);
        return pill(state.label, state.tone);
      },
    },
  ];
}

function directiveCell(value) {
  if (!value) return dim('—');
  const tone = directiveTone(value);
  return tone ? el('span', { class: `text-${tone}`, text: value }) : value;
}

function directiveColumns() {
  return [
    urlColumn,
    { key: 'meta', label: 'Meta robots', minWidth: 240, class: 'mono ellipsis', title: row => row.metaRobots, render: row => directiveCell(row.metaRobots) },
    {
      key: 'header',
      label: 'X-Robots-Tag header',
      minWidth: 200,
      class: 'mono ellipsis',
      title: row => row.xRobotsTag,
      render: row => directiveCell(row.xRobotsTag),
    },
  ];
}

function hreflangColumns() {
  return [
    urlColumn,
    numberColumn('count', 'Alternates', { width: '104px', value: row => row.hreflangCount, headerTitle: 'hreflang alternates declared on the page' }),
    {
      key: 'languages',
      label: 'Languages',
      minWidth: 260,
      class: 'mono ellipsis',
      title: row => (row.hreflang?.length ? row.hreflang.join(', ') : null),
      render: row => (row.hreflang?.length ? row.hreflang.join(', ') : dim('—')),
    },
  ];
}

function imageColumns() {
  return [
    urlColumn,
    numberColumn('images', 'Images', { width: '96px' }),
    numberColumn('missingAlt', 'Missing alt', {
      width: '110px',
      value: row => row.imagesMissingAlt,
      tone: row => (row.imagesMissingAlt > 0 ? 'bad' : null),
      headerTitle: 'Images with no alt attribute — invisible to screen readers and image search',
    }),
    {
      key: 'altShare',
      label: 'With alt',
      width: '96px',
      align: 'right',
      headerTitle: 'Share of the page’s images that have alt text',
      render: row => (row.images ? fmt.pct(((row.images - (row.imagesMissingAlt ?? 0)) / row.images) * 100) : dim('—')),
    },
  ];
}

function contentColumns(limits) {
  return [
    urlColumn,
    {
      key: 'words',
      label: 'Raw / rendered words',
      width: '170px',
      align: 'right',
      headerTitle: `${GLOSSARY.rawRendered} Sorts by the larger of the two.`,
      render: row => `${fmt.int(row.rawWords)} / ${fmt.int(row.renderedWords)}`,
    },
    {
      key: 'thin',
      label: 'Thin',
      width: '76px',
      headerTitle: `Under ${limits.thinContentWords ?? '?'} words before and after JavaScript`,
      render: row => (isThin(row.rawWords, row.renderedWords, limits.thinContentWords) ? pill('Thin', 'warn') : dim('—')),
    },
    {
      key: 'parity',
      label: 'Parity',
      width: '92px',
      align: 'right',
      headerTitle: GLOSSARY.parity,
      render: row => (row.parityVerdict ? fmt.pct(row.parityPct) : dim('—')),
    },
    {
      key: 'parityVerdict',
      label: 'Content is',
      width: '160px',
      title: row => parityLabel(row.parityVerdict).help,
      render: row => {
        const verdict = parityLabel(row.parityVerdict);
        return pill(verdict.label, verdict.tone);
      },
    },
  ];
}

const BUILDERS = {
  'response-codes': responseCodeColumns,
  titles: titleColumns,
  'meta-description': metaDescriptionColumns,
  h1: h1Columns,
  canonicals: canonicalColumns,
  directives: directiveColumns,
  hreflang: hreflangColumns,
  images: imageColumns,
  content: contentColumns,
};

/** Unknown tabs (a server newer than this page) still get a usable URL-only table. */
export function columnsFor(tabId, { sorts = [], limits = {}, filter = 'all' } = {}) {
  const build = BUILDERS[tabId] ?? (() => [urlColumn]);
  return build(limits, filter).map(column => ({ ...column, sortable: sorts.includes(column.key) }));
}
