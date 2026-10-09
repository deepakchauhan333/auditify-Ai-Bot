import { el } from '../util.js';

const lines = text => text.split('\n').map(line => line.trim()).filter(Boolean);

/**
 * "Crawl a site" settings for New scan: one start URL, and the rules for which
 * of the links found on it are followed. The inputs start from the server's
 * `crawl` config so a default changed in config.json shows up here.
 */
export function createCrawlOptions({ defaults }) {
  const startUrl = el('input', {
    class: 'input', type: 'url', id: 'crawl-start', placeholder: 'https://example.com/', autocomplete: 'url',
  });
  const depth = el('input', { class: 'input input--sm', type: 'number', min: '1', max: '50', value: String(defaults.maxDepth) });
  const maxUrls = el('input', {
    class: 'input input--sm', type: 'number', min: '1', max: '100000', value: String(defaults.maxDiscovered),
  });
  const subdomains = el('input', { type: 'checkbox', checked: defaults.sameOriginOnly === false });
  const skipQuery = el('input', { type: 'checkbox', checked: !!defaults.ignoreQueryStrings });
  const respectRobots = el('input', { type: 'checkbox', checked: defaults.respectRobots !== false });
  const include = el('textarea', { class: 'input mono input--short', placeholder: '/blog/\n/products/', rows: '2' });
  const exclude = el('textarea', { class: 'input mono input--short', placeholder: '/cart\n/wp-admin/\n\\?sort=', rows: '3' });
  const robotsWarning = el('p', {
    class: 'micro text-warn',
    hidden: respectRobots.checked,
    text: 'Pages robots.txt disallows will be fetched. Only do this on a site you own.',
  });

  const onRobotsChange = () => { robotsWarning.hidden = respectRobots.checked; };
  respectRobots.addEventListener('change', onRobotsChange);

  const root = el('div', { class: 'stack' }, [
    el('label', { class: 'stack-tight', for: 'crawl-start' }, [
      el('span', { class: 'micro dim', text: 'Start URL — every internal link found from here is followed' }),
      startUrl,
    ]),
    el('div', { class: 'field-grid' }, [
      el('label', {}, ['Depth (clicks from the start URL)', depth, el('span', { class: 'dim micro', text: `default ${defaults.maxDepth}` })]),
      el('label', {}, ['Stop after this many URLs', maxUrls, el('span', { class: 'dim micro', text: `default ${defaults.maxDiscovered}` })]),
    ]),
    el('div', { class: 'field-row' }, [
      el('label', {}, [respectRobots, 'Respect robots.txt']),
      el('label', {}, [subdomains, 'Include subdomains']),
      el('label', {}, [skipQuery, 'Skip URLs with a query string']),
    ]),
    robotsWarning,
    el('div', { class: 'field-grid' }, [
      el('label', {}, ['Only follow URLs matching (one pattern per line)', include]),
      el('label', {}, ['Never follow URLs matching (one pattern per line)', exclude]),
    ]),
    el('p', {
      class: 'dim micro',
      text: 'Patterns are regular expressions matched against the full URL, ignoring case. Exclude wins over include. '
        + 'Images, video, archives, fonts, CSS and JS are not followed.',
    }),
  ]);

  function values() {
    return {
      startUrl: startUrl.value.trim(),
      crawl: {
        followLinks: true,
        maxDepth: Number(depth.value),
        maxDiscovered: Number(maxUrls.value),
        sameOriginOnly: !subdomains.checked,
        ignoreQueryStrings: skipQuery.checked,
        respectRobots: respectRobots.checked,
        include: lines(include.value),
        exclude: lines(exclude.value),
      },
    };
  }

  return {
    el: root,
    startUrl,
    values,
    destroy: () => respectRobots.removeEventListener('change', onRobotsChange),
  };
}
