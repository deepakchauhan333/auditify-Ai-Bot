/**
 * Hash router. Routes are patterns like `#/scans/:id/urls`; the matched screen
 * factory returns `{ el, update, destroy }` and destroy() is always called
 * before the next screen mounts.
 */
export function createRouter({ mount, routes, fallback, onRouteChange = null }) {
  let current = null;
  let currentPath = null;

  const compiled = routes.map(route => {
    const names = [];
    const source = route.path
      .replace(/[.+*?^${}()|[\]\\]/g, '\\$&')
      .replace(/:(\w+)/g, (_, name) => {
        names.push(name);
        return '([^/]+)';
      });
    return { ...route, regex: new RegExp(`^${source}$`), names };
  });

  function parse(hash) {
    const raw = (hash || '#/').replace(/^#/, '');
    const [path, search] = raw.split('?');
    const query = Object.fromEntries(new URLSearchParams(search ?? ''));
    for (const route of compiled) {
      const match = route.regex.exec(path);
      if (!match) continue;
      const params = Object.fromEntries(route.names.map((name, index) => [name, decodeURIComponent(match[index + 1])]));
      return { route, params, query, path };
    }
    return null;
  }

  let renderToken = 0;

  async function render() {
    const token = ++renderToken;
    const matched = parse(location.hash);
    const resolved = matched ?? { route: fallback, params: {}, query: {}, path: '/' };

    // Overlays live outside the mount (drawers, toasts) and belong to the
    // screen being left, so they go before the next one starts loading.
    onRouteChange?.();

    // destroy() must release every listener and close every EventSource.
    current?.destroy?.();
    current = null;
    mount.replaceChildren();

    const screen = await resolved.route.screen({ params: resolved.params, query: resolved.query, navigate });

    // Screen factories are async. Navigating away while one is still loading
    // used to orphan it: it resolved after the router had already torn down the
    // previous screen, so nothing ever called its destroy() and its EventSource
    // stayed open for the life of the page.
    if (token !== renderToken) {
      screen?.destroy?.();
      return;
    }

    current = screen;
    currentPath = resolved.path;
    mount.append(screen.el);
    // Components that must measure themselves (canvas charts) can only do so
    // once they are in the document — a detached canvas measures 0×0.
    screen.mounted?.();
    document.title = screen.title ? `${screen.title} · Rillex Bot Vision` : 'Rillex Bot Vision';
    window.dispatchEvent(new CustomEvent('rillex:navigated', { detail: { path: resolved.path, params: resolved.params } }));
    mount.closest('.content')?.scrollTo({ top: 0 });
  }

  function navigate(to, { replace = false } = {}) {
    const hash = to.startsWith('#') ? to : `#${to}`;
    if (location.hash === hash) return render();
    if (replace) location.replace(hash);
    else location.hash = hash;
    return undefined;
  }

  window.addEventListener('hashchange', render);

  return {
    start: render,
    navigate,
    currentPath: () => currentPath,
    destroy() {
      window.removeEventListener('hashchange', render);
      current?.destroy?.();
      current = null;
    },
  };
}
