import { el, fmt, createDisposer } from '../util.js';
import { api } from '../api.js';
import { connectScanStream } from '../sse.js';
import { scoreChip, problemBadge, progressBar } from '../components/ui.js';
import { openUrlDrawer } from './urlDetail.js';
import { notify, notifyError } from '../components/toast.js';
import { setActiveScan } from '../store.js';

const MAX_ROWS = 200;
const MAX_LOG_LINES = 300;

/** S3 — Live progress. SSE-driven, rows animate in with opacity only. */
export async function progressScreen({ params, navigate }) {
  const disposer = createDisposer();
  const scanId = Number(params.id);
  setActiveScan(scanId);

  let scan;
  try {
    scan = await api.scan(scanId);
  } catch (err) {
    notifyError(err, 'Could not load this scan');
    return { el: el('div', { class: 'screen' }), destroy: () => disposer.dispose(), title: 'Progress' };
  }

  const counter = el('span', { class: 'mono num', text: `0 / ${fmt.int(scan.urlTotal)}` });
  const pctLabel = el('span', { class: 'mono num dim', text: '0%' });
  const rateLabel = el('span', { class: 'mono num dim', text: '—' });
  const etaLabel = el('span', { class: 'mono num dim', text: '—' });
  const bar = progressBar(0);
  const statusPill = el('span', { class: `status-pill status-pill--${scan.status}`, text: scan.status });

  const rowsBody = el('tbody');
  const logList = el('div', { class: 'event-log mono', role: 'log', 'aria-live': 'polite' });
  let logPaused = false;
  disposer.listen(logList, 'mouseenter', () => { logPaused = true; });
  disposer.listen(logList, 'mouseleave', () => { logPaused = false; });

  const pauseBtn = el('button', { class: 'btn' }, ['Pause']);
  const resumeBtn = el('button', { class: 'btn', disabled: true }, ['Resume']);
  const cancelBtn = el('button', { class: 'btn btn--danger' }, ['Cancel']);
  const dashboardBtn = el('a', { class: 'btn', href: `#/scans/${scanId}` }, ['Open dashboard']);

  function appendLog(level, message) {
    const line = el('div', { class: `log-line log-line--${level}` }, [
      el('span', { class: 'log-time dim', text: new Date().toLocaleTimeString() }),
      el('span', { class: 'log-message', text: message }),
    ]);
    logList.append(line);
    while (logList.childElementCount > MAX_LOG_LINES) logList.firstElementChild.remove();
    if (!logPaused) logList.scrollTop = logList.scrollHeight;
  }

  // The history backfill and the live stream overlap, and an SSE reconnect
  // replays from `scan_events` — without this the table shows the same URL twice.
  const seenUrlIds = new Set();

  function prependRow({ urlId, url, score, grade, blocked, topProblem, elapsedMs }) {
    if (seenUrlIds.has(urlId)) return;
    seenUrlIds.add(urlId);

    const row = el('tr', { class: 'row-enter', dataset: { urlId: String(urlId) } }, [
      el('td', {}, [scoreChip(score, !!blocked)]),
      el('td', { class: 'url mono ellipsis', title: url, text: url }),
      el('td', {}, [topProblem ? problemBadge(topProblem, 'high') : el('span', { class: 'dim' }, ['—'])]),
      el('td', { class: 'ta-right num', text: fmt.ms(elapsedMs) }),
    ]);
    disposer.listen(row, 'click', () => openUrlDrawer(scanId, urlId));
    rowsBody.prepend(row);
    requestAnimationFrame(() => row.classList.add('is-in'));
    while (rowsBody.childElementCount > MAX_ROWS) {
      const dropped = rowsBody.lastElementChild;
      seenUrlIds.delete(Number(dropped.dataset.urlId));
      dropped.remove();
    }
  }

  const stream = connectScanStream(scanId, {
    onDisconnect: () => appendLog('warn', 'stream disconnected — reconnecting'),
    onEvent(name, data) {
      switch (name) {
        case 'scan:progress':
          counter.textContent = `${fmt.int(data.done)} / ${fmt.int(data.total)}`;
          pctLabel.textContent = `${fmt.num(data.pct, 1)}%`;
          rateLabel.textContent = `${fmt.num(data.rate, 2)}/s`;
          etaLabel.textContent = data.etaMs === null ? '—' : fmt.duration(data.etaMs);
          bar.querySelector('i').style.width = `${Math.min(100, data.pct)}%`;
          break;
        case 'url:done':
          prependRow(data);
          break;
        case 'url:failed':
          appendLog('error', `${data.url} failed: ${data.error}`);
          break;
        case 'scan:log':
          appendLog(data.level ?? 'info', data.message);
          break;
        case 'scan:paused':
          statusPill.textContent = 'paused';
          statusPill.className = 'status-pill status-pill--paused';
          break;
        case 'scan:resumed':
          statusPill.textContent = 'running';
          statusPill.className = 'status-pill status-pill--running';
          break;
        case 'scan:cancelled':
          statusPill.textContent = 'cancelled';
          statusPill.className = 'status-pill status-pill--cancelled';
          appendLog('warn', 'scan cancelled');
          break;
        case 'scan:finished':
          statusPill.textContent = 'completed';
          statusPill.className = 'status-pill status-pill--completed';
          appendLog('info', `finished — average score ${data.avgScore ?? 'n/a'}`);
          notify.ok('Scan complete', `average score ${data.avgScore ?? 'n/a'}`);
          navigate(`/scans/${scanId}`);
          break;
        case 'scan:error':
          statusPill.textContent = 'failed';
          statusPill.className = 'status-pill status-pill--failed';
          appendLog('error', `scan failed: ${data.error}`);
          break;
        default:
          break;
      }
    },
  });
  disposer.add(() => stream.close());

  const control = (button, action, message) => disposer.listen(button, 'click', async () => {
    button.disabled = true;
    try {
      await action();
      notify.info(message);
    } catch (err) {
      notifyError(err);
    } finally {
      pauseBtn.disabled = false;
      resumeBtn.disabled = false;
    }
  });

  control(pauseBtn, () => api.pauseScan(scanId), 'Scan paused — in-flight URLs will finish');
  control(resumeBtn, () => api.resumeScan(scanId), 'Scan resumed');
  control(cancelBtn, () => api.cancelScan(scanId), 'Scan cancelled');

  try {
    for (const event of (await api.events(scanId, 100)).items) {
      if (event.event === 'url:done') prependRow(event.data);
      else appendLog(event.level, event.message);
    }
  } catch {
    // Replaying history is best effort; the live stream is the source of truth.
  }

  const root = el('div', { class: 'screen stack' }, [
    el('div', { class: 'screen-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: scan.name }),
        el('p', { class: 'dim mono' }, [`${scan.mode} mode · `, statusPill]),
      ]),
      el('div', { class: 'row' }, [dashboardBtn]),
    ]),

    el('section', { class: 'panel progress-panel' }, [
      el('div', { class: 'progress-stats' }, [
        counter,
        el('span', { class: 'dim' }, ['·']), pctLabel,
        el('span', { class: 'dim' }, ['·']), rateLabel,
        el('span', { class: 'dim' }, ['· eta']), etaLabel,
      ]),
      bar,
    ]),

    el('div', { class: 'progress-layout' }, [
      el('section', { class: 'panel' }, [
        el('header', {}, [el('h2', { class: 'section-h', text: 'Results as they land' })]),
        el('div', { class: 'dt-wrap' }, [
          el('table', { class: 'dt', style: 'table-layout:fixed' }, [
            el('caption', { class: 'visually-hidden', text: 'Live scan results' }),
            el('colgroup', {}, [
              el('col', { style: 'width:72px' }), el('col'), el('col', { style: 'width:190px' }), el('col', { style: 'width:90px' }),
            ]),
            el('thead', {}, [el('tr', {}, [
              el('th', { scope: 'col' }, ['Score']),
              el('th', { scope: 'col' }, ['URL']),
              el('th', { scope: 'col' }, ['Top problem']),
              el('th', { scope: 'col', class: 'ta-right' }, ['Time']),
            ])]),
            rowsBody,
          ]),
        ]),
      ]),
      el('section', { class: 'panel event-panel' }, [
        el('header', {}, [el('h2', { class: 'section-h', text: 'Event log' })]),
        logList,
      ]),
    ]),

    el('div', { class: 'sticky-actions' }, [pauseBtn, resumeBtn, cancelBtn]),
  ]);

  return { el: root, destroy: () => disposer.dispose(), title: `${scan.name} · live` };
}
