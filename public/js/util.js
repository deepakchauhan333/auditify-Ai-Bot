/**
 * Page titles, URLs, meta descriptions, headings and error strings all come from
 * crawled sites. They are hostile input.
 *
 * Nothing in this app currently calls this, because `el()` has no innerHTML path
 * and every value reaches the DOM as text. It stays as the required tool for any
 * future template literal that has to build markup — reaching for one without
 * it is the XSS hole this rule exists to prevent.
 */
export function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Builds an element without ever going through innerHTML.
 *
 * There is deliberately no `html:` option. Every string this app renders may
 * have come from a crawled page, and an escape hatch here is one careless call
 * away from a live XSS hole — use `text:` or append child nodes.
 */
export function el(tag, attributes = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

const NUMBER = new Intl.NumberFormat('en-US');

export const fmt = {
  int: value => (value === null || value === undefined ? '—' : NUMBER.format(Math.round(value))),
  num: (value, digits = 1) => (value === null || value === undefined ? '—' : Number(value).toFixed(digits)),
  pct: value => (value === null || value === undefined ? '—' : `${Number(value).toFixed(1)}%`),
  ms: value => {
    if (value === null || value === undefined) return '—';
    return value < 1000 ? `${Math.round(value)}ms` : `${(value / 1000).toFixed(value < 10000 ? 1 : 0)}s`;
  },
  duration: value => {
    if (value === null || value === undefined) return '—';
    const seconds = Math.round(value / 1000);
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
    return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
  },
  bytes: value => {
    if (!value && value !== 0) return '—';
    const units = ['B', 'KB', 'MB', 'GB'];
    let index = 0;
    let size = value;
    while (size >= 1024 && index < units.length - 1) {
      size /= 1024;
      index++;
    }
    return `${size.toFixed(index ? 1 : 0)} ${units[index]}`;
  },
  date: value => {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
  },
  relative: value => {
    if (!value) return '—';
    const delta = Date.now() - Date.parse(value);
    if (!Number.isFinite(delta)) return '—';
    const minutes = Math.round(delta / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.round(hours / 24)}d ago`;
  },
  path: url => {
    try {
      const parsed = new URL(url);
      return `${parsed.pathname}${parsed.search}` || '/';
    } catch {
      return url;
    }
  },
};

export function debounce(fn, wait = 150) {
  let timer = null;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
  wrapped.cancel = () => clearTimeout(timer);
  return wrapped;
}

export async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Tracks listeners and intervals so a component's destroy() can release all of
 * them. Navigating between screens 50 times must not leak.
 */
export function createDisposer() {
  const disposers = [];
  return {
    listen(target, event, handler, options) {
      target.addEventListener(event, handler, options);
      disposers.push(() => target.removeEventListener(event, handler, options));
    },
    interval(fn, ms) {
      const id = setInterval(fn, ms);
      disposers.push(() => clearInterval(id));
      return id;
    },
    add(fn) {
      disposers.push(fn);
    },
    dispose() {
      while (disposers.length) {
        try {
          disposers.pop()();
        } catch {
          // A failing teardown must not prevent the rest from running.
        }
      }
    },
  };
}
