/** Tiny observable store. No dependencies, no framework. */
export function createStore(initial = {}) {
  let state = { ...initial };
  const listeners = new Set();

  return {
    get: () => state,
    select: selector => selector(state),
    set(patch) {
      const next = typeof patch === 'function' ? patch(state) : patch;
      const changed = Object.keys(next).some(key => next[key] !== state[key]);
      if (!changed) return state;
      state = { ...state, ...next };
      for (const listener of [...listeners]) listener(state);
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Screen-level UI preferences that should survive a reload. */
const PREFS_KEY = 'rillex.prefs';

function readPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}');
  } catch {
    return {};
  }
}

export const prefs = {
  get(key, fallback = null) {
    const value = readPrefs()[key];
    return value === undefined ? fallback : value;
  },
  set(key, value) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ ...readPrefs(), [key]: value }));
    } catch {
      // Private-browsing quota errors must not break navigation.
    }
  },
};

export const appStore = createStore({
  activeScanId: prefs.get('activeScanId', null),
  liveScan: null,
  health: null,
});

export function setActiveScan(scanId) {
  prefs.set('activeScanId', scanId);
  appStore.set({ activeScanId: scanId });
}
