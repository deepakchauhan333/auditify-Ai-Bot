import { el } from '../util.js';

const MAX_VISIBLE = 3;
const AUTO_DISMISS_MS = 4000;

const root = () => document.getElementById('toast-root');
const queue = [];

function render() {
  const container = root();
  if (!container) return;
  container.replaceChildren();

  for (const toast of queue.slice(0, MAX_VISIBLE)) container.append(toast.node);
  if (queue.length > MAX_VISIBLE) {
    container.append(el('div', { class: 'toast toast--more', text: `+${queue.length - MAX_VISIBLE} more` }));
  }
}

function dismiss(toast) {
  const index = queue.indexOf(toast);
  if (index === -1) return;
  queue.splice(index, 1);
  clearTimeout(toast.timer);
  render();
}

/** `level` ∈ info | ok | warn | error. Errors persist until dismissed. */
export function toast(message, { level = 'info', detail = null } = {}) {
  // A failing request retried by every screen used to stack the same error
  // three deep; one copy, moved to the top, says the same thing.
  const duplicate = queue.find(entry => entry.level === level && entry.message === message && entry.detail === detail);
  if (duplicate) dismiss(duplicate);

  const entry = { timer: null, level, message, detail };
  entry.node = el('div', { class: `toast toast--${level}`, role: level === 'error' ? 'alert' : 'status' }, [
    el('div', { class: 'toast-body' }, [
      el('div', { class: 'toast-message', text: message }),
      detail ? el('div', { class: 'toast-detail mono', text: detail }) : null,
    ]),
    el('button', { class: 'toast-close', 'aria-label': 'Dismiss', onclick: () => dismiss(entry) }, ['×']),
  ]);

  queue.unshift(entry);
  if (level !== 'error') entry.timer = setTimeout(() => dismiss(entry), AUTO_DISMISS_MS);
  render();
  return () => dismiss(entry);
}

/**
 * Errors persist until dismissed, so without this every failure from every
 * screen visited stays stacked in the corner. Called on navigation: an error
 * about the screen just left is no longer actionable.
 */
export function clearToasts({ level = null } = {}) {
  for (const entry of [...queue]) {
    if (!level || entry.level === level) dismiss(entry);
  }
}

export const notify = {
  info: (message, detail) => toast(message, { level: 'info', detail }),
  ok: (message, detail) => toast(message, { level: 'ok', detail }),
  warn: (message, detail) => toast(message, { level: 'warn', detail }),
  error: (message, detail) => toast(message, { level: 'error', detail }),
};

/** Turns an ApiError into a toast without leaking a stack trace into the UI. */
export function notifyError(err, fallback = 'Something went wrong') {
  notify.error(err?.message ?? fallback, err?.code ?? null);
}
