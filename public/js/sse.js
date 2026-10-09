const EVENTS = [
  'scan:started', 'scan:progress', 'scan:log', 'scan:paused', 'scan:resumed',
  'scan:cancelled', 'scan:finished', 'scan:error',
  'url:stage', 'url:done', 'url:failed',
];

/**
 * EventSource wrapper with reconnect. The browser sends `Last-Event-ID`
 * automatically on reconnect and the server replays from `scan_events`, so a
 * dropped connection during a long scan does not lose the log.
 *
 * `afterId` skips the stored history: on connect the server replays every
 * stored event after it. A caller that has already loaded the history (or only
 * wants live progress) passes the newest id it has, instead of receiving up to
 * a thousand old events and having to tell them apart from new ones.
 */
export function connectScanStream(scanId, handlers = {}, { afterId = 0 } = {}) {
  let source = null;
  let closed = false;
  let retryMs = 1000;
  // A reopened EventSource is a new object with no Last-Event-ID of its own, so
  // the newest id seen is carried across reopens explicitly.
  let lastSeenId = Number(afterId) || 0;

  function open() {
    if (closed) return;
    const query = lastSeenId ? `?lastEventId=${lastSeenId}` : '';
    // Each handler closes over its own instance: the shared `source` variable
    // can already point at a replacement by the time a late error fires, and
    // closing the wrong one leaves the real connection open.
    const instance = new EventSource(`/api/scans/${scanId}/stream${query}`);
    source = instance;

    instance.addEventListener('open', () => {
      retryMs = 1000;
      handlers.onOpen?.();
    });

    for (const name of EVENTS) {
      instance.addEventListener(name, message => {
        let payload = null;
        try {
          payload = JSON.parse(message.data);
        } catch {
          return;
        }
        const eventId = Number(message.lastEventId) || null;
        if (eventId) lastSeenId = Math.max(lastSeenId, eventId);
        handlers.onEvent?.(name, payload, eventId);
      });
    }

    instance.addEventListener('error', () => {
      if (closed || source !== instance) return;
      // EventSource reconnects on its own, but a server restart closes the
      // stream permanently — reopen with backoff so the UI recovers.
      if (instance.readyState === EventSource.CLOSED) {
        instance.close();
        handlers.onDisconnect?.();
        setTimeout(open, retryMs);
        retryMs = Math.min(retryMs * 2, 15000);
      }
    });
  }

  open();

  return {
    close() {
      closed = true;
      source?.close();
      source = null;
    },
  };
}
