/**
 * Renders the standalone HTML report. Plain script — no modules, no imports, no
 * network. Every value here came from a crawled page, so it is hostile input:
 * nothing reaches the DOM except through esc() or textContent.
 */
(function () {
  'use strict';

  const DATA = JSON.parse(document.getElementById('report-data').textContent);
  const C = JSON.parse(document.getElementById('report-constants').textContent);
  const app = document.getElementById('app');

  function esc(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const num = value => (value === null || value === undefined ? '—' : Number(value).toLocaleString('en-US'));
  const pct = value => (value === null || value === undefined ? '—' : `${Number(value).toFixed(1)}%`);

  function duration(ms) {
    if (!ms && ms !== 0) return '—';
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  }

  function scoreChip(score, blocked) {
    if (blocked) return `<span class="chip" style="color:${C.TOKENS.bad};background:rgba(255,92,92,0.12)">BLOCKED</span>`;
    const colour = C.GRADE_COLORS[gradeOf(score)];
    return `<span class="chip" style="color:${colour};background:${colour}1f">${esc(score)}</span>`;
  }

  function gradeOf(score) {
    if (score >= 90) return 'excellent';
    if (score >= 75) return 'good';
    if (score >= 50) return 'needs-work';
    if (score >= 25) return 'poor';
    return 'critical';
  }

  function badge(code, severity) {
    const colour = C.SEVERITY_COLORS[severity] || C.TOKENS.fg1;
    return `<span class="badge" style="color:${colour};background:${colour}1f">${esc(code)}</span>`;
  }

  function metric(label, value, sub, colour) {
    // `value` is a formatted number today, but escaping it costs nothing and
    // stops a future caller from passing a crawled string straight through.
    return `<div class="metric">
      <div class="label">${esc(label)}</div>
      <div class="value"${colour ? ` style="color:${colour}"` : ''}>${esc(value)}</div>
      ${sub ? `<div class="sub">${esc(sub)}</div>` : ''}
    </div>`;
  }

  function metricsSection(summary) {
    const avg = summary.avgScore;
    return `<section class="metrics">
      ${metric('Average score', avg === null ? '—' : Math.round(avg), `median ${num(summary.medianScore)}`,
        avg === null ? null : C.GRADE_COLORS[gradeOf(avg)])}
      ${metric('Blocked URLs', num(summary.blockedCount), 'hard-fail override', summary.blockedCount ? C.TOKENS.bad : null)}
      ${metric('AI-blind URLs', num(summary.aiBlindCount), 'parity below 30%', summary.aiBlindCount ? C.TOKENS.tierRaw : null)}
      ${metric('Cloaking suspects', num(summary.cloakingCount), 'body differs from baseline',
        summary.cloakingCount ? C.TOKENS.crit : null)}
      ${metric('Duration', duration(summary.timing && summary.timing.durationMs), `${num(summary.urlDone)} URLs crawled`)}
    </section>`;
  }

  function botMatrixSection(matrix) {
    if (!matrix.length) return '';
    const legend = `<div class="legend">
      <span><i style="background:${C.ENGINE_COLORS.chromium}"></i>Renders JavaScript</span>
      <span><i style="background:${C.ENGINE_COLORS.partial}"></i>Partial JavaScript</span>
      <span><i style="background:${C.ENGINE_COLORS.none}"></i>Raw HTML only</span>
      <span class="dim">·</span>
      ${C.OUTCOME_ORDER.map(key => `<span><i style="background:${C.OUTCOME_COLORS[key]}"></i>${key}</span>`).join('')}
    </div>`;

    const rows = matrix.map(row => {
      const total = row.probedCount || 1;
      const segments = C.OUTCOME_ORDER
        .filter(key => row[key] > 0)
        .map(key => `<i style="width:${(row[key] / total) * 100}%;background:${C.OUTCOME_COLORS[key]}"></i>`)
        .join('');
      const counts = C.OUTCOME_ORDER.filter(key => row[key] > 0).map(key => `${row[key]} ${key}`).join(' · ');
      return `<div class="matrix-row">
        <div class="matrix-name" title="${esc(row.name)}">
          <span class="dot" style="background:${C.ENGINE_COLORS[row.renderEngine] || C.TOKENS.fg3}"></span>${esc(row.name)}
        </div>
        <div class="matrix-bar">${segments || `<i style="width:100%;background:${C.TOKENS.bg3}"></i>`}</div>
        <div class="matrix-counts">${esc(counts || 'not probed')}</div>
      </div>`;
    }).join('');

    return `<h2>Bot matrix</h2>${legend}<div class="panel">${rows}</div>`;
  }

  function worstUrlsSection(worst) {
    if (!worst.length) return '';
    const rows = worst.map(row => `<tr>
      <td>${scoreChip(row.score, row.blocked)}</td>
      <td class="url" title="${esc(row.url)}">${esc(row.url)}</td>
      <td>${row.topProblem ? badge(row.topProblem, (C.PROBLEM_DEFS[row.topProblem] || {}).severity) : '<span class="dim">—</span>'}</td>
    </tr>`).join('');
    return `<h2>Worst ${worst.length} URLs</h2>
      <table><thead><tr><th>Score</th><th>URL</th><th>Top problem</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  /**
   * The action plan is the part a team actually works from, so it carries the
   * full explanation: what it is, why it happens, the numbered fix, how to
   * verify, and a search link that will still resolve in a year.
   */
  function actionPlanSection(plan) {
    if (!plan || !plan.tasks.length) {
      return '<h2>Action plan</h2><div class="panel empty">Nothing to fix — every check passed.</div>';
    }

    const t = plan.totals;
    const header = `<div class="plan-summary panel">
      <div><strong>${num(t.tasks)}</strong> tasks · ${num(t.critical)} critical · ${num(t.high)} high ·
           ${num(t.medium)} medium · ${num(t.low)} low · ${num(t.advisories)} advisory</div>
      <div class="dim">Fixing everything scored here raises the average score by about
           <strong>${esc(t.avgScoreGain)}</strong> points across ${num(plan.urlTotal)} URLs.
           Advisory items do not affect the score.</div>
    </div>`;

    const cards = plan.tasks.map(task => {
      const tags = [
        task.advisory ? 'advisory' : task.severity,
        task.effortLabel,
        task.siteWide ? 'every URL' : `${num(task.urlCount)} URL${task.urlCount === 1 ? '' : 's'}`,
        task.scoreGain ? `+${task.scoreGain} avg score` : null,
      ].filter(Boolean);

      return `<article class="problem task">
        <h3><span class="task-rank">${task.rank}</span>${badge(task.code, task.advisory ? 'low' : task.severity)}
            <span>${esc(task.title)}</span></h3>
        <div class="task-tags dim mono">${tags.map(tag => esc(tag)).join(' · ')}</div>
        <p><strong>Why it matters.</strong> ${esc(task.why)}</p>
        ${task.cause ? `<p><strong>Why it happens.</strong> ${esc(task.cause)}</p>` : ''}
        ${task.how.length
    ? `<div class="task-how"><strong>How to fix</strong><ol>${task.how.map(step => `<li>${esc(step)}</li>`).join('')}</ol></div>`
    : `<p class="fix">${esc(task.fix)}</p>`}
        ${task.verify ? `<p class="dim"><strong>Verify:</strong> <code>${esc(task.verify)}</code></p>` : ''}
        ${task.sampleUrls.length
    ? `<ul>${task.sampleUrls.map(sample => `<li>${esc(sample.url)}</li>`).join('')}
       ${task.urlCount > task.sampleUrls.length
    ? `<li class="dim">…and ${num(task.urlCount - task.sampleUrls.length)} more</li>` : ''}</ul>`
    : ''}
        <p class="task-link dim mono">Search: ${esc(task.searchUrl)}</p>
      </article>`;
    }).join('');

    return `<h2>Action plan</h2>${header}${cards}`;
  }

  function parityCard(urls) {
    const rendered = urls.filter(url => url.parity && url.parity.verdict);
    if (!rendered.length) return '';
    const buckets = { ssr: 0, hybrid: 0, 'csr-only': 0 };
    rendered.forEach(url => { buckets[url.parity.verdict] = (buckets[url.parity.verdict] || 0) + 1; });
    const colours = { ssr: C.TOKENS.ok, hybrid: C.TOKENS.warn, 'csr-only': C.TOKENS.bad };
    const total = rendered.length;
    const rows = Object.keys(buckets).map(key => `<div class="parity-bar">
      <span>${esc(key)}</span>
      <span class="track"><i style="width:${(buckets[key] / total) * 100}%;background:${colours[key]}"></i></span>
      <span style="text-align:right">${num(buckets[key])}</span>
    </div>`).join('');
    return `<div class="panel"><div class="label dim" style="margin-bottom:8px">CONTENT PARITY</div>${rows}</div>`;
  }

  function chartPanels(summary) {
    return `<div class="panels">
      <div class="panel">
        <div class="label dim" style="margin-bottom:8px">SCORE DISTRIBUTION</div>
        <canvas id="chart-distribution" role="img" aria-label="Score distribution across five grade bands"></canvas>
      </div>
      <div class="panel">
        <div class="label dim" style="margin-bottom:8px">TOP PROBLEMS</div>
        <canvas id="chart-problems" role="img" aria-label="Most frequent problems by affected URL count"></canvas>
      </div>
    </div>`;
  }

  function drawCharts(summary) {
    if (typeof Chart === 'undefined') return;
    Chart.defaults.font.family = "'JetBrains Mono', monospace";
    Chart.defaults.font.size = 11;
    Chart.defaults.color = C.TOKENS.fg2;
    Chart.defaults.borderColor = C.TOKENS.line;
    Chart.defaults.plugins.legend.display = false;
    Chart.defaults.animation.duration = 160;

    const distribution = summary.distribution;
    const labels = ['excellent', 'good', 'needs-work', 'poor', 'critical'];
    const values = [distribution.excellent, distribution.good, distribution.needsWork, distribution.poor, distribution.critical];

    new Chart(document.getElementById('chart-distribution'), {
      type: 'bar',
      data: { labels, datasets: [{ data: values, backgroundColor: labels.map(l => C.GRADE_COLORS[l]), borderWidth: 0 }] },
      options: { responsive: true, scales: { y: { beginAtZero: true, grid: { color: C.TOKENS.line } }, x: { grid: { display: false } } } },
    });

    const top = summary.topProblems.slice(0, 12);
    if (top.length) {
      new Chart(document.getElementById('chart-problems'), {
        type: 'bar',
        data: {
          labels: top.map(p => p.code),
          datasets: [{ data: top.map(p => p.urls), backgroundColor: top.map(p => C.SEVERITY_COLORS[p.severity]), borderWidth: 0 }],
        },
        options: {
          indexAxis: 'y', responsive: true,
          scales: { x: { beginAtZero: true, grid: { color: C.TOKENS.line } }, y: { grid: { display: false } } },
        },
      });
    }
  }

  const summary = DATA.summary;
  app.innerHTML = [
    metricsSection(summary),
    chartPanels(summary),
    parityCard(DATA.urls),
    botMatrixSection(summary.botMatrix),
    worstUrlsSection(summary.worstUrls),
    actionPlanSection(DATA.actionPlan),
  ].join('');

  drawCharts(summary);
})();
