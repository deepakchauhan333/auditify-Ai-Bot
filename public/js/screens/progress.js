import { el, fmt, createDisposer, parseTime } from '../util.js';
import { api } from '../api.js';
import { connectScanStream } from '../sse.js';
import { scoreChip, problemBadge, progressBar, notFoundState } from '../components/ui.js';
import { openUrlDrawer } from './urlDetail.js';
import { notify, notifyError } from '../components/toast.js';
import { setActiveScan } from '../store.js';
import { controlState, TERMINAL_STATUSES } from '../present.js';

const MAX_ROWS = 200;
const MAX_LOG_LINES = 300;
const HISTORY_EVENTS = 100;

/** Event names whose arrival changes the scan's status, and the status they mean. */
const STATUS_OF_EVENT = {
  'scan:started': 'running',
  'scan:resumed': 'running',
  'scan:paused': 'paused',
  'scan:cancelled': 'cancelled',
  'scan:finished': 'completed',
  'scan:error': 'failed',
};

/** S3 — Live progress. SSE-driven, rows animate in with opacity only. */
export async function progressScreen({ params, navigate }) {
  const disposer = createDisposer();
  const scanId = Number(params.id);
  setActiveScan(scanId);

  let scan;
  try {
    scan = await api.scan(scanId);
  } catch (err) {
    const missing = err.status === 404;
    if (!missing) notifyError(err, 'Could not load this scan');
    return {
      el: el('div', { class: 'screen' }, [
        missing ? notFoundState(`There is no scan #${scanId}. It may have been deleted.`) : null,
      ]),
      destroy: () => disposer.dispose(),
      title: 'Progress',
    };
  }

  // A scan that had already finished when this page opened must not announce
  // "Scan complete" and redirect — only a finish seen live does that.
  const finishedOnLoad = TERMINAL_STATUSES.has(scan.status);
  let status = scan.status;

  const counter = el('span', { class: 'mono num' });
  const pctLabel = el('span', { class: 'mono num dim' });
  const rateLabel = el('span', { class: 'mono num dim', text: '—' });
  const etaLabel = el('span', { class: 'mono num dim', text: '—' });
  const etaGroup = el('span', { class: 'row' }, [el('span', { class: 'dim' }, ['· eta']), etaLabel]);
  const bar = progressBar(0);
  const statusPill = el('span', { class: 'status-pill' });

  const rowsBody = el('tbody');
  const logList = el('div', { class: 'event-log mono', role: 'log', 'aria-live': 'polite' });
  let logPaused = false;
  disposer.listen(logList, 'mouseenter', () => { logPaused = true; });
  disposer.listen(logList, 'mouseleave', () => { logPaused = false; });

  const pauseBtn = el('button', { class: 'btn' }, ['Pause']);
  const resumeBtn = el('button', { class: 'btn' }, ['Resume']);
  const cancelBtn = el('button', { class: 'btn btn--danger' }, ['Cancel']);
  const dashboardBtn = el('a', { class: 'btn', href: `#/scans/${scanId}` }, ['Open dashboard']);

  function setCounts(done, total) {
    const pct = total ? (done / total) * 100 : 0;
    counter.textContent = `${fmt.int(done)} / ${fmt.int(total)}`;
    pctLabel.textContent = `${fmt.num(pct, 1)}%`;
    bar.querySelector('i').style.width = `${Math.min(100, pct)}%`;
  }

  /** Buttons, pill and ETA all follow the scan's actual status, never the last click. */
  function applyStatus(next) {
    status = next;
    statusPill.textContent = next;
    statusPill.className = `status-pill status-pill--${next}`;
    const controls = controlState(next);
    pauseBtn.disabled = !controls.pause;
    resumeBtn.disabled = !controls.resume;
    cancelBtn.disabled = !controls.cancel;
    etaGroup.hidden = !controls.showEta;
    if (!controls.showEta) rateLabel.textContent = '—';
  }

  setCounts(scan.urlDone ?? 0, scan.urlTotal ?? 0);
  applyStatus(scan.status);

  function appendLog(level, message, at = null) {
    // History lines carry the time they happened, not the time the page loaded.
    const time = at ? parseTime(at) : new Date();
    const line = el('div', { class: `log-line log-line--${level}` }, [
      el('span', { class: 'log-time dim', text: time ? time.toLocaleTimeString() : '' }),
      el('span', { class: 'log-message', text: message }),
    ]);
    logList.append(line);
    while (logList.childElementCount > MAX_LOG_LINES) logList.firstElementChild.remove();
    if (!logPaused) logList.scrollTop = logList.scrollHeight;
  }

  // The history backfill and the live stream overlap, and an SSE reconnect
  // replays from `scan_events` — without this the table shows the same URL twice.
  const seenUrlIds = new Set();

  function prependRow({ urlId, url, score, blocked, topProblem, elapsedMs }) {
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

  /**
   * History first, then the stream from the newest stored id onwards. The
   * stream used to replay every stored event on connect while the backfill
   * appended the last hundred, so a refresh doubled the log.
   */
  let historyMaxId = 0;
  try {
    for (const event of (await api.events(scanId, HISTORY_EVENTS)).items) {
      historyMaxId = Math.max(historyMaxId, event.id ?? 0);
      if (event.event === 'url:done' && event.data) prependRow(event.data);
      else appendLog(event.level, event.message, event.ts);
    }
  } catch (err) {
    // Replaying history is best effort; the live stream is the source of truth.
    appendLog('warn', `could not load earlier events: ${err.message}`);
  }

  function onStatusEvent(name, data) {
    const next = STATUS_OF_EVENT[name];
    if (!next) return;
    applyStatus(next);
    if (name === 'scan:cancelled') appendLog('warn', 'scan cancelled');
    if (name === 'scan:error') appendLog('error', `scan failed: ${data.error}`);
    if (name === 'scan:finished') {
      appendLog('info', `finished — average score ${data.avgScore ?? 'n/a'}`);
      if (!finishedOnLoad) {
        notify.ok('Scan complete', `average score ${data.avgScore ?? 'n/a'}`);
        navigate(`/scans/${scanId}`);
      }
    }
  }

  // Only a running or paused scan has anything left to stream.
  if (!finishedOnLoad) {
    const stream = connectScanStream(scanId, {
      onDisconnect: () => appendLog('warn', 'stream disconnected — reconnecting'),
      onEvent(name, data, eventId) {
        if (eventId !== null && eventId <= historyMaxId) return;
        switch (name) {
          case 'scan:progress':
            setCounts(data.done, data.total);
            if (status === 'running') {
              rateLabel.textContent = `${fmt.num(data.rate, 2)}/s`;
              etaLabel.textContent = data.etaMs === null ? '—' : fmt.duration(data.etaMs);
            }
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
          default:
            onStatusEvent(name, data);
            break;
        }
      },
    }, { afterId: historyMaxId });
    disposer.add(() => stream.close());
  }

  const control = (button, action, message) => disposer.listen(button, 'click', async () => {
    pauseBtn.disabled = true;
    resumeBtn.disabled = true;
    cancelBtn.disabled = true;
    try {
      const result = await action();
      applyStatus(result?.status ?? status);
      notify.info(message);
    } catch (err) {
      notifyError(err);
      // The request failed, so whatever the buttons show may be stale.
      try {
        applyStatus((await api.scan(scanId)).status);
      } catch (reloadErr) {
        notifyError(reloadErr, 'Could not refresh the scan status');
        applyStatus(status);
      }
    }
  });

  control(pauseBtn, () => api.pauseScan(scanId), 'Scan paused — in-flight URLs will finish');
  control(resumeBtn, () => api.resumeScan(scanId), 'Scan resumed');
  control(cancelBtn, () => api.cancelScan(scanId), 'Scan cancelled');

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
        etaGroup,
      ]),
      bar,
    ]),

    el('div', { class: 'progress-layout' }, [
      el('section', { class: 'panel' }, [
        el('header', {}, [el('h2', { class: 'section-h', text: finishedOnLoad ? 'Latest results' : 'Results as they land' })]),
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

    finishedOnLoad
      ? null
      : el('div', { class: 'sticky-actions' }, [pauseBtn, resumeBtn, cancelBtn]),
  ]);

  return { el: root, destroy: () => disposer.dispose(), title: `${scan.name} · ${finishedOnLoad ? status : 'live'}` };
}
