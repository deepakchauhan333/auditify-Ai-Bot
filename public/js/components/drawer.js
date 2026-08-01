import { el, createDisposer } from '../util.js';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * Right-slide overlay. Focus is trapped, Esc closes, and focus returns to the
 * element that opened it. Slides with transform, never `right:`, so a 1000-row
 * table behind it does not relayout.
 */
export function openDrawer({ title, subtitle = null, header = null, body, onClose = null }) {
  const disposer = createDisposer();
  const opener = document.activeElement;
  const root = document.getElementById('drawer-root');

  const panel = el('aside', {
    class: 'drawer',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': typeof title === 'string' ? title : 'Details',
  });

  const backdrop = el('div', { class: 'drawer-backdrop' });

  function close() {
    disposer.dispose();
    backdrop.remove();
    panel.remove();
    document.body.classList.remove('has-drawer');
    opener?.focus?.();
    onClose?.();
  }

  const closeButton = el('button', { class: 'btn btn--ghost drawer-close', 'aria-label': 'Close details', onclick: close }, ['×']);

  panel.append(
    el('header', { class: 'drawer-head' }, [
      el('div', { class: 'drawer-title' }, [
        typeof title === 'string' ? el('div', { class: 'section-h', text: title }) : title,
        subtitle ? el('div', { class: 'drawer-sub mono dim', text: subtitle }) : null,
      ]),
      header,
      closeButton,
    ]),
    el('div', { class: 'drawer-body' }, [].concat(body)),
  );

  disposer.listen(backdrop, 'click', close);
  disposer.listen(document, 'keydown', event => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...panel.querySelectorAll(FOCUSABLE)].filter(node => node.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  root.append(backdrop, panel);
  document.body.classList.add('has-drawer');
  // Focus moves immediately — deferring it to a frame callback means a throttled
  // or non-compositing tab leaves focus outside the dialog, which breaks the
  // trap and strands keyboard users behind the backdrop.
  closeButton.focus();
  requestAnimationFrame(() => panel.classList.add('is-open'));

  return { close, el: panel };
}

/** Collapsible section whose open/closed state persists across sessions. */
export function collapsible({ id, title, children, open = true, badge = null, prefs = null }) {
  const stored = prefs ? prefs.get(`drawer.${id}`, open) : open;
  const content = el('div', { class: 'collapsible-body' }, [].concat(children));
  const arrow = el('i', { class: 'collapsible-arrow', text: stored ? '▾' : '▸' });

  const button = el('button', { class: 'collapsible-head', 'aria-expanded': String(stored) }, [
    arrow,
    el('span', { class: 'section-h', text: title }),
    badge,
  ]);

  const section = el('section', { class: `collapsible${stored ? ' is-open' : ''}` }, [button, content]);
  button.addEventListener('click', () => {
    const nowOpen = !section.classList.contains('is-open');
    section.classList.toggle('is-open', nowOpen);
    button.setAttribute('aria-expanded', String(nowOpen));
    arrow.textContent = nowOpen ? '▾' : '▸';
    prefs?.set(`drawer.${id}`, nowOpen);
  });

  return section;
}
