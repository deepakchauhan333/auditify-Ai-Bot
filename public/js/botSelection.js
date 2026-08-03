/**
 * Mirrors `resolveBotKeys` and `estimateDurationMs` from `src/engine/scanSetup.js`
 * so the New Scan screen can show what will actually run before it runs.
 *
 * The screen used to read "38 bots · ~56s" straight off the full registry while
 * the user had fifteen selected. The number the UI promises and the number the
 * server probes have to be the same number, and `test/botSelection.test.js`
 * asserts these two implementations agree.
 */

/** Always fetched — cloaking detection compares every bot against it. */
export const CONTROL_BOT_KEY = 'chrome-baseline';

/** Per-URL cost of a full 38-bot pass, from the server's own estimate. */
const PER_URL_MS = { quick: 240, standard: 1200, deep: 2820 };

/**
 * An explicit selection wins in every mode; mode only decides the default.
 * `bots` is the enabled registry, `selectedKeys` an iterable or null.
 */
export function resolveBots(bots, mode, selectedKeys) {
  const byKey = new Map(bots.map(bot => [bot.key, bot]));
  const chosen = selectedKeys ? [...selectedKeys] : [];

  let selected;
  if (chosen.length) {
    selected = chosen.filter(key => byKey.has(key));
  } else if (mode === 'quick') {
    selected = bots.filter(bot => bot.isCore).map(bot => bot.key);
  } else {
    selected = bots.map(bot => bot.key);
  }

  const set = new Set(selected);
  set.add(CONTROL_BOT_KEY);
  return bots.filter(bot => set.has(bot.key)).map(bot => bot.key);
}

/**
 * Scales the server's estimate by how much of the registry is actually being
 * probed. Quoting the full-registry time for a fifteen-bot run overstates it by
 * more than double.
 */
export function estimateMs({ mode, urlCount, botCount, totalBots, coreBots = 6 }) {
  if (!urlCount) return 0;
  const base = PER_URL_MS[mode] ?? PER_URL_MS.standard;

  // Each published figure assumes its own default bot count — quick was timed
  // against the core bots, the others against the whole registry. Scaling
  // against the wrong baseline understated quick by nearly threefold once a
  // wider selection was made.
  const baseline = mode === 'quick' ? Math.max(coreBots, 1) : Math.max(totalBots, 1);
  return Math.round(urlCount * base * Math.max(botCount / baseline, 1 / baseline));
}

/** What each mode does, given the current selection. */
export function modeDetail(mode, botCount) {
  const bots = `${botCount} bot${botCount === 1 ? '' : 's'}`;
  if (mode === 'quick') return `No rendering · ${bots}`;
  if (mode === 'deep') return `Renders · ${bots} on every URL`;
  return `Renders · core bots on all URLs, ${bots} on a 100-URL sample`;
}
