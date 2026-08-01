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
  const entry = { timer: null };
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
