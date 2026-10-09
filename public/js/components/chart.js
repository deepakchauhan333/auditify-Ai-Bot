import { el } from '../util.js';
import { TOKENS, GRADE_COLORS, SEVERITY_COLORS } from '../tokens.js';

let defaultsApplied = false;

function applyDefaults() {
  if (defaultsApplied || typeof Chart === 'undefined') return;
  Chart.defaults.font.family = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim()
    || "'JetBrains Mono', monospace";
  Chart.defaults.font.size = 11;
  Chart.defaults.color = TOKENS.fg2;
  Chart.defaults.borderColor = TOKENS.line;
  Chart.defaults.plugins.legend.display = false;
  Chart.defaults.animation.duration = 160;
  Chart.defaults.maintainAspectRatio = false;
  defaultsApplied = true;
}

/**
 * Wraps a canvas so every chart carries `role="img"`, an aria-label and a text
 * fallback, and so destroy() releases the Chart instance.
 */
export function createChart({ type, data, options = {}, ariaLabel, fallbackText, height = 240 }) {
  applyDefaults();
  const canvas = el('canvas', { role: 'img', 'aria-label': ariaLabel }, [fallbackText ?? ariaLabel]);
  const wrap = el('div', { class: 'chart-wrap', style: `height:${height}px` }, [canvas]);

  let chart = null;
  let observer = null;
  const timers = [];

  /**
   * Screens build their charts before the router attaches them to the document,
   * and Chart.js measures at construction — a detached element yields a 0×0
   * canvas that never recovers. Construction is therefore deferred until the
   * wrapper is connected and has real width.
   */
  function mount() {
    if (chart || typeof Chart === 'undefined') return true;
    if (!wrap.isConnected || wrap.offsetWidth === 0) return false;
    chart = new Chart(canvas, { type, data, options: { responsive: true, ...options } });
    observer = new ResizeObserver(() => chart?.resize());
    observer.observe(wrap);
    return true;
  }

  if (typeof Chart === 'undefined') {
    wrap.replaceChildren(el('div', { class: 'empty-state', text: 'Chart.js is not vendored — run the vendor step.' }));
  } else if (!mount()) {
    // The router calls mount() once the screen is attached; these are only a
    // safety net for callers that insert a chart outside the router.
    for (const delay of [0, 120]) timers.push(setTimeout(mount, delay));
  }

  return {
    el: wrap,
    mount,
    update(nextData) {
      data = nextData;
      if (!chart) return;
      chart.data = nextData;
      chart.update();
    },
    destroy() {
      for (const timer of timers) clearTimeout(timer);
      observer?.disconnect();
      observer = null;
      chart?.destroy();
      chart = null;
      wrap.remove();
    },
  };
}

// A function, not a constant: module code runs before main.js syncs TOKENS
// with the active theme, so a constant would freeze the default palette.
const grid = () => ({ color: TOKENS.line, drawTicks: false });

export function distributionChart(distribution) {
  const labels = ['excellent', 'good', 'needs-work', 'poor', 'critical'];
  const values = [distribution.excellent, distribution.good, distribution.needsWork, distribution.poor, distribution.critical];
  return createChart({
    type: 'bar',
    ariaLabel: `Score distribution: ${labels.map((label, i) => `${values[i]} ${label}`).join(', ')}`,
    data: {
      labels,
      datasets: [{ data: values, backgroundColor: labels.map(label => GRADE_COLORS[label]), borderWidth: 0, borderRadius: 3 }],
    },
    options: {
      scales: { y: { beginAtZero: true, grid: grid() }, x: { grid: { display: false } } },
      plugins: { tooltip: { callbacks: { label: context => `${context.parsed.y} URLs` } } },
    },
  });
}

export function problemsChart(problems) {
  const top = problems.slice(0, 12);
  return createChart({
    type: 'bar',
    height: Math.max(200, top.length * 22 + 40),
    ariaLabel: `Most frequent problems: ${top.map(p => `${p.code} on ${p.urls ?? p.urlCount} URLs`).join(', ')}`,
    data: {
      labels: top.map(p => p.code),
      datasets: [{
        data: top.map(p => p.urls ?? p.urlCount ?? p.count),
        backgroundColor: top.map(p => SEVERITY_COLORS[p.severity]),
        borderWidth: 0,
        borderRadius: 3,
      }],
    },
    options: {
      indexAxis: 'y',
      scales: { x: { beginAtZero: true, grid: grid() }, y: { grid: { display: false } } },
      plugins: { tooltip: { callbacks: { label: context => `${context.parsed.x} URLs affected` } } },
    },
  });
}

/** Raw words × rendered words, log scale, coloured by parity verdict. */
export function parityScatter(urls) {
  const colourOf = { ssr: TOKENS.ok, hybrid: TOKENS.warn, 'csr-only': TOKENS.bad };
  const points = urls
    .filter(url => url.renderedWords > 0)
    .map(url => ({ x: Math.max(1, url.rawWords), y: Math.max(1, url.renderedWords), verdict: url.parityVerdict, url: url.url }));

  return createChart({
    type: 'scatter',
    ariaLabel: `Raw versus rendered word count for ${points.length} URLs`,
    data: {
      datasets: [{
        data: points,
        pointBackgroundColor: points.map(point => colourOf[point.verdict] ?? TOKENS.fg3),
        pointRadius: 3,
        borderWidth: 0,
      }],
    },
    options: {
      scales: {
        x: { type: 'logarithmic', title: { display: true, text: 'raw words' }, grid: grid() },
        y: { type: 'logarithmic', title: { display: true, text: 'rendered words' }, grid: grid() },
      },
      plugins: {
        tooltip: {
          callbacks: {
            label: context => {
              const point = context.raw;
              return `${point.x} raw / ${point.y} rendered · ${point.verdict}`;
            },
          },
        },
      },
    },
  });
}

export function timelineChart(points) {
  return createChart({
    type: 'line',
    ariaLabel: 'Crawl rate over time in URLs per minute',
    data: {
      labels: points.map(point => point.label),
      datasets: [{
        data: points.map(point => point.value),
        borderColor: TOKENS.accent,
        backgroundColor: `${TOKENS.accent}1f`,
        borderWidth: 2,
        fill: true,
        tension: 0.25,
        pointRadius: 0,
      }],
    },
    options: { scales: { y: { beginAtZero: true, grid: grid() }, x: { grid: { display: false } } } },
  });
}
