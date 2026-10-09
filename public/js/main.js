import { el, fmt, clear } from './util.js';
import { api } from './api.js';
import { createRouter } from './router.js';
import { appStore, setActiveScan, prefs } from './store.js';
import { connectScanStream } from './sse.js';
import { notifyError, clearToasts } from './components/toast.js';
import { closeAllDrawers } from './components/drawer.js';
import { syncTokensFromCss } from './tokens.js';

import { dashboardScreen } from './screens/dashboard.js';
import { newScanScreen } from './screens/newScan.js';
import { progressScreen } from './screens/progress.js';
import { explorerScreen } from './screens/explorer.js';
import { dataScreen } from './screens/data.js';
import { botMatrixScreen } from './screens/botMatrix.js';
import { aiVisibilityScreen } from './screens/aiVisibility.js';
import { problemsScreen } from './screens/problems.js';
import { issuesScreen } from './screens/issues.js';
import { reportsScreen } from './screens/reports.js';
import { settingsScreen } from './screens/settings.js';
import { logsScreen } from './screens/logs.js';
import { scansScreen, compareScreen } from './screens/scans.js';
import { actionPlanScreen } from './screens/actionPlan.js';
import { loginScreen } from './screens/login.js';
import { libraryScreen } from './screens/library.js';
import { structureScreen } from './screens/structure.js';
import { notFoundScreen } from './screens/notFound.js';

const NAV = [
  { label: 'Dashboard', icon: '▤', href: scanId => (scanId ? `#/scans/${scanId}` : '#/scans'), match: /^\/scans\/\d+$/ },
  { label: 'New scan', icon: '＋', href: () => '#/new', match: /^\/new$/ },
  { label: 'Scans', icon: '≡', href: () => '#/scans', match: /^\/scans$/ },
  { label: 'URL explorer', icon: '⌕', href: scanId => (scanId ? `#/scans/${scanId}/urls` : '#/scans'), match: /^\/scans\/\d+\/urls$/ },
  { label: 'Data', icon: '▥', href: scanId => (scanId ? `#/scans/${scanId}/data` : '#/scans'), match: /^\/scans\/\d+\/data(\/[^/]+)?$/ },
  { label: 'AI visibility', icon: '◎', href: scanId => (scanId ? `#/scans/${scanId}/ai` : '#/scans'), match: /^\/scans\/\d+\/ai$/ },
  { label: 'Bot matrix', icon: '▦', href: scanId => (scanId ? `#/scans/${scanId}/matrix` : '#/scans'), match: /^\/scans\/\d+\/matrix$/ },
  { label: 'Site structure', icon: '⌗', href: scanId => (scanId ? `#/scans/${scanId}/structure` : '#/scans'), match: /^\/scans\/\d+\/structure$/ },
  { label: 'Action plan', icon: '✓', href: scanId => (scanId ? `#/scans/${scanId}/plan` : '#/scans'), match: /^\/scans\/\d+\/plan$/ },
  { label: 'All issues', icon: '☰', href: scanId => (scanId ? `#/scans/${scanId}/issues` : '#/scans'), match: /^\/scans\/\d+\/issues$/ },
  { label: 'Problems', icon: '!', href: scanId => (scanId ? `#/scans/${scanId}/problems` : '#/scans'), match: /^\/scans\/\d+\/problems$/ },
  { label: 'Reports', icon: '↓', href: scanId => (scanId ? `#/scans/${scanId}/reports` : '#/scans'), match: /^\/scans\/\d+\/reports$/ },
  { label: 'URL library', icon: '⛁', href: () => '#/library', match: /^\/library/ },
  { label: 'Log analyzer', icon: '◱', href: () => '#/logs', match: /^\/logs$/ },
  { label: 'Settings', icon: '⚙', href: () => '#/settings', match: /^\/settings$/ },
];

const SHORTCUTS = [
  ['g d', 'Go to dashboard'],
  ['g u', 'Go to URL explorer'],
  ['g t', 'Go to data tabs'],
  ['g a', 'Go to AI visibility'],
  ['g b', 'Go to bot matrix'],
  ['g p', 'Go to action plan'],
  ['g s', 'Go to site structure'],
  ['n', 'New scan'],
  ['/', 'Focus search'],
  ['j / k', 'Next / previous row'],
  ['Enter', 'Open the focused row'],
  ['Esc', 'Close the drawer or this help'],
  ['?', 'This help'],
];

// Before any screen renders, so the first chart and score chip already use the
// active theme's palette rather than the default dark one.
const rootStyle = getComputedStyle(document.documentElement);
syncTokensFromCss(name => rootStyle.getPropertyValue(name));

const view = document.getElementById('view');
const nav = document.getElementById('nav');
const breadcrumb = document.getElementById('breadcrumb');
const liveIndicator = document.getElementById('live-indicator');
const sidebarFoot = document.getElementById('sidebar-foot');

const router = createRouter({
  mount: view,
  fallback: { screen: notFoundScreen },
  onRouteChange: () => {
    closeAllDrawers();
    document.getElementById('shortcut-overlay')?.remove();
    // Errors persist until dismissed; ones about the screen being left would
    // otherwise pile up across every screen visited.
    clearToasts({ level: 'error' });
  },
  routes: [
    { path: '/', screen: scansScreen },
    { path: '/new', screen: newScanScreen },
    { path: '/scans', screen: scansScreen },
    { path: '/scans/:id', screen: dashboardScreen },
    { path: '/scans/:id/progress', screen: progressScreen },
    { path: '/scans/:id/urls', screen: explorerScreen },
    { path: '/scans/:id/data', screen: dataScreen },
    { path: '/scans/:id/data/:tab', screen: dataScreen },
    { path: '/scans/:id/matrix', screen: botMatrixScreen },
    { path: '/scans/:id/ai', screen: aiVisibilityScreen },
    { path: '/scans/:id/structure', screen: structureScreen },
    { path: '/scans/:id/plan', screen: actionPlanScreen },
    { path: '/scans/:id/issues', screen: issuesScreen },
    { path: '/scans/:id/problems', screen: problemsScreen },
    { path: '/scans/:id/reports', screen: reportsScreen },
    { path: '/compare', screen: compareScreen },
    { path: '/library', screen: libraryScreen },
    { path: '/library/:domain', screen: libraryScreen },
    { path: '/logs', screen: logsScreen },
    { path: '/settings', screen: settingsScreen },
  ],
});

function renderNav(currentPath) {
  const scanId = appStore.get().activeScanId;
  clear(nav);
  for (const item of NAV) {
    const href = item.href(scanId);
    const active = item.match.test(currentPath ?? '');
    nav.append(el('a', {
      class: `nav-item${active ? ' is-active' : ''}`,
      href,
      'aria-current': active ? 'page' : null,
    }, [
      el('i', { class: 'nav-icon', 'aria-hidden': 'true', text: item.icon }),
      el('span', { class: 'nav-label', text: item.label }),
    ]));
  }
}

function renderBreadcrumb(path, params) {
  clear(breadcrumb);
  const scanId = params?.id ?? appStore.get().activeScanId;
  breadcrumb.append(el('a', { class: 'crumb', href: '#/scans' }, ['Scans']));
  if (scanId) {
    breadcrumb.append(
      el('span', { class: 'crumb-sep dim' }, ['/']),
      el('a', { class: 'crumb mono', href: `#/scans/${scanId}` }, [`#${scanId}`]),
    );
  }
}

/**
 * Live indicator, present on every screen so a running scan is never lost track
 * of. With one active scan it streams that scan's progress; with several it
 * says how many and links to the list — following "the first one" flipped
 * between scans on every poll.
 */
let liveStream = null;
let liveScanId = null;

function stopLiveStream() {
  liveStream?.close();
  liveStream = null;
  liveScanId = null;
}

function renderLive(state) {
  clear(liveIndicator);
  if (!state) {
    liveIndicator.append(el('span', { class: 'dim micro', text: 'idle' }));
    return;
  }
  liveIndicator.append(
    el('span', { class: `live-dot${state.paused ? ' is-paused' : ''}` }),
    el('a', {
      class: 'live-text mono',
      href: `#/scans/${state.scanId}/progress`,
      title: state.paused ? 'Paused — open to resume' : 'Open live progress',
      text: `${state.paused ? 'paused · ' : ''}${fmt.int(state.done)} / ${fmt.int(state.total)} · ${fmt.num(state.pct, 0)}%`,
    }),
    el('span', { class: 'progress progress--mini' }, [el('i', { style: `width:${state.pct}%` })]),
  );
}

function renderLiveMany(runningCount, pausedCount) {
  clear(liveIndicator);
  const parts = [`${runningCount} scan${runningCount === 1 ? '' : 's'} running`];
  if (pausedCount) parts.push(`${pausedCount} paused`);
  liveIndicator.append(
    el('span', { class: `live-dot${runningCount ? '' : ' is-paused'}` }),
    el('a', { class: 'live-text mono', href: '#/scans', title: 'Open the scans list', text: parts.join(' · ') }),
  );
}

const pctOf = (done, total) => (total ? (done / total) * 100 : 0);

async function watchRunningScan() {
  let running;
  let paused;
  try {
    [running, paused] = await Promise.all([
      api.scans({ status: 'running', limit: 1 }),
      api.scans({ status: 'paused', limit: 1 }),
    ]);
  } catch (err) {
    // The footer already reports an unreachable server; keep the last state.
    return;
  }

  const activeCount = running.total + paused.total;
  if (!activeCount) {
    stopLiveStream();
    renderLive(null);
    return;
  }
  if (activeCount > 1) {
    stopLiveStream();
    renderLiveMany(running.total, paused.total);
    return;
  }

  const scan = running.items[0] ?? paused.items[0];
  if (liveScanId === scan.id) return;

  stopLiveStream();
  liveScanId = scan.id;
  const isPaused = scan.status === 'paused';
  let total = scan.urlTotal;
  renderLive({ scanId: scan.id, done: scan.urlDone, total, pct: pctOf(scan.urlDone, total), paused: isPaused });

  // Only live progress matters here. Connecting from id 0 replayed the scan's
  // whole stored history (up to a thousand events) on every page load.
  let afterId = 0;
  try {
    afterId = (await api.events(scan.id, 1)).items.at(-1)?.id ?? 0;
  } catch (err) {
    afterId = 0;
  }
  // Another poll may have switched scans while the latest id was loading.
  if (liveScanId !== scan.id) return;

  liveStream = connectScanStream(scan.id, {
    onEvent(name, data) {
      if (name === 'scan:progress') {
        total = data.total;
        renderLive({ scanId: scan.id, done: data.done, total, pct: data.pct, paused: false });
      }
      if (name === 'scan:paused') renderLive({ scanId: scan.id, done: data.done, total, pct: pctOf(data.done, total), paused: true });
      if (name === 'scan:finished' || name === 'scan:cancelled' || name === 'scan:error') {
        stopLiveStream();
        renderLive(null);
      }
    },
  }, { afterId });
}

async function renderFooter() {
  try {
    const [health, scans] = await Promise.all([api.health(), api.scans({ limit: 1 })]);
    appStore.set({ health });
    clear(sidebarFoot);
    sidebarFoot.append(
      el('div', { class: 'foot-line mono', text: `${fmt.int(scans.total)} scans` }),
      el('div', { class: 'foot-line mono', text: fmt.bytes(health.db.sizeBytes) }),
      el('div', { class: 'foot-line mono dim', text: `v${health.version}` }),
    );
  } catch {
    clear(sidebarFoot);
    sidebarFoot.append(el('div', { class: 'foot-line mono', style: 'color:var(--bad)', text: 'server unreachable' }));
  }
}

function showShortcuts() {
  const existing = document.getElementById('shortcut-overlay');
  if (existing) {
    existing.remove();
    return;
  }
  const overlay = el('div', { id: 'shortcut-overlay', class: 'shortcut-overlay', role: 'dialog', 'aria-label': 'Keyboard shortcuts' }, [
    el('div', { class: 'shortcut-card' }, [
      el('h2', { class: 'section-h', text: 'Keyboard shortcuts' }),
      el('dl', { class: 'deflist' }, SHORTCUTS.flatMap(([key, label]) => [
        el('dt', { class: 'mono', text: key }),
        el('dd', { text: label }),
      ])),
      el('button', { class: 'btn btn--sm', onclick: () => overlay.remove() }, ['Close']),
    ]),
  ]);
  overlay.addEventListener('click', event => {
    if (event.target === overlay) overlay.remove();
  });
  document.body.append(overlay);
}

let chordPending = false;

function handleShortcuts(event) {
  const overlay = document.getElementById('shortcut-overlay');
  if (overlay && event.key === 'Escape') {
    event.preventDefault();
    overlay.remove();
    return;
  }

  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;

  const scanId = appStore.get().activeScanId;

  if (chordPending) {
    chordPending = false;
    if (event.key === 'd' && scanId) router.navigate(`/scans/${scanId}`);
    if (event.key === 'u' && scanId) router.navigate(`/scans/${scanId}/urls`);
    if (event.key === 't' && scanId) router.navigate(`/scans/${scanId}/data`);
    if (event.key === 'a' && scanId) router.navigate(`/scans/${scanId}/ai`);
    if (event.key === 'b' && scanId) router.navigate(`/scans/${scanId}/matrix`);
    if (event.key === 'p' && scanId) router.navigate(`/scans/${scanId}/plan`);
    if (event.key === 's' && scanId) router.navigate(`/scans/${scanId}/structure`);
    return;
  }

  if (event.key === 'g') {
    chordPending = true;
    setTimeout(() => { chordPending = false; }, 1200);
    return;
  }
  if (event.key === 'n') router.navigate('/new');
  if (event.key === '?') showShortcuts();
}

window.addEventListener('rillex:navigated', event => {
  renderNav(event.detail.path);
  renderBreadcrumb(event.detail.path, event.detail.params);
  if (event.detail.params?.id) setActiveScan(Number(event.detail.params.id));
});

window.addEventListener('keydown', handleShortcuts);

window.addEventListener('error', event => {
  notifyError({ message: event.message, code: 'UI_ERROR' }, 'Unexpected error');
});

let currentUser = null;

function renderSignOut() {
  if (!currentUser) return;
  const button = el('button', {
    class: 'foot-line foot-signout',
    onclick: async () => {
      try {
        await api.logout();
      } catch {
        // Signing out locally matters more than the round trip succeeding.
      }
      location.reload();
    },
  }, [`Sign out (${currentUser.username})`]);
  sidebarFoot.append(button);
}

function bootApp() {
  renderNav(location.hash.replace(/^#/, '') || '/');
  renderBreadcrumb('/', {});
  renderLive(null);
  router.start();
  renderFooter().then(renderSignOut);
  watchRunningScan();
  setInterval(watchRunningScan, 5000);
  setInterval(() => renderFooter().then(renderSignOut), 30000);
}

/**
 * The app is not mounted until the session is known. Rendering first and
 * reacting to 401s would fire a dozen requests that all fail before the user
 * has seen a password box.
 */
async function start() {
  let session;
  try {
    session = await api.session();
  } catch {
    // An unreachable server is not an auth problem; let the app mount and show
    // its own connection error rather than a misleading login screen.
    bootApp();
    return;
  }

  if (!session.authRequired || session.user) {
    currentUser = session.user;
    bootApp();
    return;
  }

  const login = loginScreen({
    onSignedIn: user => {
      currentUser = user;
      login.destroy();
      document.body.classList.remove('is-signed-out');
      view.replaceChildren();
      bootApp();
    },
  });
  document.body.classList.add('is-signed-out');
  view.replaceChildren(login.el);
  login.focus();
}

start();
