/**
 * Screen state that should survive a reload, Back, or a pasted link lives in
 * the hash query (`#/scans/5/urls?grade=poor`). It is written with
 * replaceState rather than by navigating: a hashchange would rebuild the screen
 * on every keystroke and drop focus from the search box, and pushing an entry
 * per keystroke would make Back step through each letter typed.
 */

/** Values equal to their default are left out so a plain view keeps a plain URL. */
export function buildQueryString(params, defaults = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === null || value === undefined || value === '') continue;
    if (defaults[key] !== undefined && String(defaults[key]) === String(value)) continue;
    search.set(key, String(value));
  }
  return search.toString();
}

export function buildHash(path, params, defaults = {}) {
  const query = buildQueryString(params, defaults);
  return `#${path}${query ? `?${query}` : ''}`;
}

/** Rewrites the current entry's query without firing hashchange. */
export function replaceHashQuery(params, defaults = {}) {
  const path = location.hash.replace(/^#/, '').split('?')[0] || '/';
  const next = buildHash(path, params, defaults);
  if (next === location.hash) return;
  history.replaceState(history.state, '', next);
}
