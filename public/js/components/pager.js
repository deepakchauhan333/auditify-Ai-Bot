import { el, fmt } from '../util.js';

/**
 * Previous / next pager. Listeners go through the screen's disposer so leaving
 * the screen releases them with everything else.
 */
export function createPager(disposer, onPage) {
  const label = el('span', { class: 'dim mono' });
  const prev = el('button', { class: 'btn btn--sm', type: 'button', disabled: true }, ['Previous']);
  const next = el('button', { class: 'btn btn--sm', type: 'button', disabled: true }, ['Next']);
  let current = { page: 1, totalPages: 1 };

  disposer.listen(prev, 'click', () => onPage(Math.max(1, current.page - 1)));
  disposer.listen(next, 'click', () => onPage(Math.min(current.totalPages, current.page + 1)));

  const root = el('div', { class: 'pager', hidden: true }, [prev, label, next]);
  return {
    el: root,
    update(result) {
      current = { page: result.page, totalPages: Math.max(1, result.totalPages) };
      label.textContent = `page ${fmt.int(result.page)} of ${fmt.int(current.totalPages)}`;
      prev.disabled = result.page <= 1;
      next.disabled = result.page >= current.totalPages;
      root.hidden = current.totalPages <= 1;
    },
  };
}
