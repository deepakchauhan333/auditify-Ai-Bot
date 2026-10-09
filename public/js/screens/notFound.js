import { el } from '../util.js';
import { notFoundState } from '../components/ui.js';

/**
 * Unknown routes. Silently showing the scans list made a mistyped or stale
 * link look like it had worked.
 */
export function notFoundScreen() {
  const path = location.hash.replace(/^#/, '') || '/';
  return {
    el: el('div', { class: 'screen stack' }, [
      el('h1', { class: 'page-title', text: 'Page not found' }),
      notFoundState(`Nothing lives at ${path}. The link may be out of date.`, { href: '#/scans', label: 'Back to scans' }),
    ]),
    destroy: () => {},
    title: 'Not found',
  };
}
