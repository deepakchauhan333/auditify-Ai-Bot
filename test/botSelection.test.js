import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-botselection');

const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { resolveBotKeys, estimateDurationMs } = await import('../src/engine/scanSetup.js');
const { listBots } = await import('../src/db/queries/bots.js');
const client = await import('../public/js/botSelection.js');

/**
 * The New Scan screen has to say what the server will actually do.
 *
 * It used to read "38 bots · ~56s" off the full registry while fifteen were
 * selected, so the number promised and the number probed were different
 * numbers. The client mirrors the server's rule, and this file exists to catch
 * the two drifting apart.
 */
let bots;

beforeAll(() => {
  migrate(getDb());
  bots = listBots({ enabled: true });
});

afterAll(() => {
  closeDb();
  temp.cleanup();
});

const MODES = ['quick', 'standard', 'deep'];

describe('the client and the server agree on which bots run', () => {
  it('agrees when nothing is selected', () => {
    for (const mode of MODES) {
      expect(client.resolveBots(bots, mode, null).sort(), mode)
        .toEqual(resolveBotKeys({ mode, botKeys: null }).sort());
    }
  });

  it('agrees on an explicit selection, in every mode', () => {
    const search = bots.filter(bot => bot.tier === 'search').map(bot => bot.key);
    for (const mode of MODES) {
      expect(client.resolveBots(bots, mode, search).sort(), mode)
        .toEqual(resolveBotKeys({ mode, botKeys: search }).sort());
    }
  });

  it('agrees on a single bot, and on an empty selection', () => {
    for (const mode of MODES) {
      for (const selection of [['gptbot'], []]) {
        expect(client.resolveBots(bots, mode, selection).sort(), `${mode} ${selection.length}`)
          .toEqual(resolveBotKeys({ mode, botKeys: selection }).sort());
      }
    }
  });

  it('ignores a key that is not in the registry, on both sides', () => {
    const selection = ['googlebot-smartphone', 'not-a-real-bot'];
    for (const mode of MODES) {
      expect(client.resolveBots(bots, mode, selection).sort())
        .toEqual(resolveBotKeys({ mode, botKeys: selection }).sort());
    }
  });

  it('always includes the control bot, whatever was chosen', () => {
    for (const mode of MODES) {
      expect(client.resolveBots(bots, mode, ['gptbot'])).toContain(client.CONTROL_BOT_KEY);
    }
  });
});

describe('what the mode cards promise', () => {
  it('counts the selection, not the registry', () => {
    const search = bots.filter(bot => bot.tier === 'search').map(bot => bot.key);
    // 15 search bots plus the locked control.
    expect(client.resolveBots(bots, 'deep', search)).toHaveLength(16);
    expect(client.resolveBots(bots, 'standard', search)).toHaveLength(16);
    expect(client.resolveBots(bots, 'quick', search)).toHaveLength(16);
  });

  it('scales the estimate down when fewer bots are probed', () => {
    const all = client.estimateMs({ mode: 'deep', urlCount: 20, botCount: 38, totalBots: 38 });
    const some = client.estimateMs({ mode: 'deep', urlCount: 20, botCount: 16, totalBots: 38 });

    // Quoting the full-registry time for a sixteen-bot run overstates it by more
    // than double, which is the difference between a minute and three.
    expect(some).toBeLessThan(all);
    expect(all).toBe(estimateDurationMs('deep', 20));
  });

  it('scales quick against its own core baseline, not the whole registry', () => {
    const atDefault = client.estimateMs({ mode: 'quick', urlCount: 20, botCount: 6, totalBots: 38, coreBots: 6 });
    expect(atDefault).toBe(estimateDurationMs('quick', 20));

    // Quick was timed against the core bots. Selecting sixteen makes it longer,
    // and quoting the six-bot figure understates it by nearly threefold.
    const wider = client.estimateMs({ mode: 'quick', urlCount: 20, botCount: 16, totalBots: 38, coreBots: 6 });
    expect(wider).toBeGreaterThan(atDefault);
  });

  it('says nothing about time when there are no URLs yet', () => {
    expect(client.estimateMs({ mode: 'deep', urlCount: 0, botCount: 16, totalBots: 38 })).toBe(0);
  });

  it('describes each mode with the real count and no hardcoded number', () => {
    for (const mode of MODES) {
      const detail = client.modeDetail(mode, 16);
      expect(detail, mode).toContain('16 bots');
      expect(detail, mode).not.toMatch(/\b38\b|\b6 core\b/);
    }
    expect(client.modeDetail('deep', 1)).toContain('1 bot on every URL');
  });
});

describe('the New Scan submit path', () => {
  it('sends the pasted text, never the validation sample', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync('public/js/screens/newScan.js', 'utf8');

    // validate-urls returns 20 samples for speed. A client that submitted those
    // instead of the pasted text turned a 12,512-URL sitemap into a 20-URL scan,
    // and the number matched the sample size exactly.
    // A site crawl sends its one start URL; every list mode sends the pasted text.
    expect(source).toContain('urls: crawl ? crawl.startUrl : textarea.value');
    expect(source).not.toMatch(/urls:\s*state\.urls/);
  });
});
