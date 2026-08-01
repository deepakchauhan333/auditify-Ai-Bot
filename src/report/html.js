import { readFileSync } from 'node:fs';
import { resolvePath } from '../config.js';
import { APP_VERSION } from '../version.js';
import { buildJsonReport } from './json.js';
import { jsonIsland, escapeHtml } from './jsonIsland.js';
import { TOKENS, GRADE_COLORS, SEVERITY_COLORS, OUTCOME_COLORS, OUTCOME_ORDER, ENGINE_COLORS } from '../../public/js/tokens.js';
import { PROBLEM_DEFS } from '../scoring/problemDetector.js';
import { logger } from '../util/logger.js';

const read = relativePath => readFileSync(resolvePath(relativePath), 'utf8');

/**
 * A single self-contained file: inlined CSS, inlined Chart.js, data as a JSON
 * island. It must open from the filesystem with the network disabled, so the
 * output contains no external src or href anywhere.
 */
export function buildHtmlReport(scanId) {
  const report = buildJsonReport(scanId);
  if (!report) return null;

  let chartJs = '';
  try {
    chartJs = read('public/vendor/chart.umd.js');
  } catch (err) {
    logger.warn({ err: err.message }, 'Chart.js is not vendored — the report will render tables only');
  }

  const constants = jsonIsland({
    TOKENS, GRADE_COLORS, SEVERITY_COLORS, OUTCOME_COLORS, OUTCOME_ORDER, ENGINE_COLORS,
    PROBLEM_DEFS,
  });
  const title = `Rillex Bot Vision — ${report.scan.name}`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>${escapeHtml(title)}</title>
<style>
${read('public/css/tokens.css')}
${read('src/report/report.css')}
</style>
</head>
<body>
<main class="report">
  <header class="report-head">
    <div>
      <h1>${escapeHtml(report.scan.name)}</h1>
      <p class="dim mono">${escapeHtml(report.scan.targetDomain ?? '')} · ${escapeHtml(report.scan.mode)} mode ·
         ${report.scan.urlDone}/${report.scan.urlTotal} URLs · weights v${escapeHtml(report.scan.weightsVersion)}</p>
    </div>
    <div class="dim mono report-stamp">Rillex Bot Vision ${escapeHtml(APP_VERSION)}<br>${escapeHtml(report.generatedAt)}</div>
  </header>
  <div id="app"></div>
  <footer class="dim mono">Generated offline from scan #${report.scan.id}. No data left this machine.</footer>
</main>

<script type="application/json" id="report-data">${jsonIsland(report)}</script>
<script type="application/json" id="report-constants">${constants}</script>
<script>${chartJs}</script>
<script>${read('src/report/reportView.js')}</script>
</body>
</html>
`;
}
