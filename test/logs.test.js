import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-logs');
const workDir = mkdtempSync(path.join(tmpdir(), 'rillex-logfiles-'));

const { startFixtureServer } = await import('./fixtures/server.js');
const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { parseLogLine, parseLogDate, parseLogFile } = await import('../src/logs/parser.js');
const { ipInCidr, VERDICTS } = await import('../src/logs/verify.js');
const { analyzeLogFile, identifyBot, neverCrawled, listHits } = await import('../src/logs/analyzer.js');
const { listBots } = await import('../src/db/queries/bots.js');
const { prepareScan } = await import('../src/engine/scanSetup.js');
const { runScanToCompletion } = await import('../src/engine/runner.js');

const LINE = '66.249.66.1 - - [10/Oct/2024:13:55:36 -0700] "GET /page?a=1 HTTP/1.1" 200 2326 '
  + '"https://example.com/" "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"';

beforeAll(() => {
  migrate(getDb());
});

afterAll(async () => {
  closeDb();
  temp.cleanup();
  rmSync(workDir, { recursive: true, force: true });
});

describe('parseLogDate', () => {
  it('converts a combined-format date with an offset to UTC', () => {
    expect(parseLogDate('10/Oct/2024:13:55:36 -0700')).toBe('2024-10-10T20:55:36.000Z');
  });
  it('handles a positive offset', () => {
    expect(parseLogDate('01/Jan/2025:00:30:00 +0530')).toBe('2024-12-31T19:00:00.000Z');
  });
  it('assumes UTC when no offset is given', () => {
    expect(parseLogDate('05/Mar/2025:08:00:00')).toBe('2025-03-05T08:00:00.000Z');
  });
  it('rejects nonsense', () => {
    expect(parseLogDate('not a date')).toBeNull();
    expect(parseLogDate('10/Xxx/2024:13:55:36 -0700')).toBeNull();
  });
});

describe('parseLogLine', () => {
  it('reads every field of a combined-format line', () => {
    expect(parseLogLine(LINE)).toMatchObject({
      ip: '66.249.66.1',
      ts: '2024-10-10T20:55:36.000Z',
      method: 'GET',
      path: '/page?a=1',
      status: 200,
      bytes: 2326,
      referer: 'https://example.com/',
    });
    expect(parseLogLine(LINE).userAgent).toContain('Googlebot');
  });

  it('reads a common-format line with no referer or user agent', () => {
    const line = '127.0.0.1 - frank [10/Oct/2000:13:55:36 -0700] "GET /a.gif HTTP/1.0" 200 2326';
    expect(parseLogLine(line)).toMatchObject({ ip: '127.0.0.1', path: '/a.gif', status: 200, userAgent: '' });
  });

  it('treats a dash byte count as zero', () => {
    const line = '1.2.3.4 - - [10/Oct/2000:13:55:36 +0000] "HEAD / HTTP/1.1" 304 - "-" "curl/8"';
    expect(parseLogLine(line).bytes).toBe(0);
  });

  it('returns null for an unparseable line rather than throwing', () => {
    expect(parseLogLine('this is not a log line')).toBeNull();
    expect(parseLogLine('')).toBeNull();
  });
});

describe('parseLogFile', () => {
  it('streams a plain file and counts what it skipped', async () => {
    const file = path.join(workDir, 'plain.log');
    writeFileSync(file, [LINE, 'garbage', LINE, ''].join('\n'));
    const entries = [];
    const result = await parseLogFile(file, { onEntry: entry => entries.push(entry) });
    expect(result).toEqual({ parsed: 2, skipped: 1 });
    expect(entries).toHaveLength(2);
  });

  it('streams a gzipped file', async () => {
    const file = path.join(workDir, 'zipped.log.gz');
    writeFileSync(file, gzipSync(Buffer.from([LINE, LINE].join('\n'))));
    const result = await parseLogFile(file, { onEntry: () => {} });
    expect(result.parsed).toBe(2);
  });
});

describe('identifyBot', () => {
  // Built in beforeAll: describe bodies run during collection, before migrate().
  let bots;
  beforeAll(() => {
    bots = listBots()
      .filter(bot => bot.tier !== 'control' && bot.probeMode !== 'robots-only')
      .map(bot => ({ ...bot, needle: bot.robotsToken.toLowerCase() }))
      .sort((a, b) => b.needle.length - a.needle.length);
  });

  it('matches on a case-insensitive substring, not exact equality', () => {
    expect(identifyBot('Mozilla/5.0 (compatible; Googlebot/2.1; +http://x)', bots).key).toBe('googlebot-smartphone');
    expect(identifyBot('GPTBOT/1.1', bots).key).toBe('gptbot');
  });

  it('prefers the more specific token', () => {
    expect(identifyBot('Googlebot-Image/1.0', bots).key).toBe('googlebot-image');
  });

  it('returns null for a browser user agent', () => {
    expect(identifyBot('Mozilla/5.0 (Windows NT 10.0) Chrome/140.0.0.0 Safari/537.36', bots)).toBeNull();
    expect(identifyBot('', bots)).toBeNull();
  });

  it('never matches the control profile, whose token is a wildcard', () => {
    expect(bots.some(bot => bot.key === 'chrome-baseline')).toBe(false);
  });
});

describe('ipInCidr', () => {
  const cases = [
    ['66.249.66.1', '66.249.64.0/19', true],
    ['66.249.96.1', '66.249.64.0/19', false],
    ['192.168.1.5', '192.168.1.0/24', true],
    ['192.168.2.5', '192.168.1.0/24', false],
    ['10.0.0.1', '10.0.0.0/8', true],
    ['1.2.3.4', '0.0.0.0/0', true],
    ['2001:4860:4801::1', '2001:4860:4801::/48', true],
    ['2001:4860:4802::1', '2001:4860:4801::/48', false],
  ];
  for (const [ip, cidr, expected] of cases) {
    it(`${ip} in ${cidr} → ${expected}`, () => expect(ipInCidr(ip, cidr)).toBe(expected));
  }

  it('never matches across address families', () => {
    expect(ipInCidr('1.2.3.4', '2001:db8::/32')).toBe(false);
    expect(ipInCidr('2001:db8::1', '1.0.0.0/8')).toBe(false);
  });

  it('rejects a malformed CIDR rather than throwing', () => {
    expect(ipInCidr('1.2.3.4', 'not-a-cidr')).toBe(false);
    expect(ipInCidr('1.2.3.4', '1.2.3.4')).toBe(false);
  });
});

describe('analyzing a log file', () => {
  /** Bots whose verifyMethod is none, so the test never touches DNS. */
  const line = (ua, requestPath, status = 200) =>
    `203.0.113.9 - - [12/Feb/2025:09:00:00 +0000] "GET ${requestPath} HTTP/1.1" ${status} 512 "-" "${ua}"`;

  let analysis;
  let fixture;
  let scanId;

  beforeAll(async () => {
    const file = path.join(workDir, 'access.log');
    writeFileSync(file, [
      line('CCBot/2.0 (https://commoncrawl.org/faq/)', '/ssr'),
      line('CCBot/2.0 (https://commoncrawl.org/faq/)', '/ssr'),
      line('CCBot/2.0 (https://commoncrawl.org/faq/)', '/missing', 404),
      line('DuckDuckBot/1.1; (+http://duckduckgo.com/duckduckbot.html)', '/ssr'),
      line('Twitterbot/1.0', '/csr'),
      line('Mozilla/5.0 (Windows NT 10.0) Chrome/140.0.0.0 Safari/537.36', '/ssr'),
      'unparseable line',
    ].join('\n'));

    analysis = await analyzeLogFile(file, { name: 'fixture access log' });

    fixture = await startFixtureServer();
    const { scan } = prepareScan({
      name: 'log join scan',
      mode: 'quick',
      ownershipAck: true,
      urls: [`${fixture.url}/ssr`, `${fixture.url}/csr`, `${fixture.url}/hybrid`],
    });
    scanId = scan.id;
    await runScanToCompletion(scanId);
  }, 120000);

  afterAll(async () => {
    await fixture?.close();
  });

  it('counts parsed lines and recognised bot hits separately', () => {
    expect(analysis.parsed).toBe(6);
    expect(analysis.skipped).toBe(1);
    // The browser user agent is parsed but is not a bot.
    expect(analysis.botHits).toBe(5);
  });

  it('groups hits per bot', () => {
    const ccbot = analysis.summary.perBot.find(row => row.botKey === 'ccbot');
    expect(ccbot.hits).toBe(3);
    expect(ccbot.distinctPaths).toBe(2);
  });

  it('marks bots with no verification method as n/a, never as spoofed', () => {
    for (const row of analysis.summary.perBot) {
      expect(row.spoofed).toBe(0);
    }
    const hits = listHits(analysis.analysisId, { botKey: 'ccbot' });
    expect(hits.items.every(hit => hit.verified === VERDICTS.NOT_APPLICABLE)).toBe(true);
  });

  it('records the status mix', () => {
    const notFound = analysis.summary.statusMix.find(row => row.status === 404);
    expect(notFound).toMatchObject({ botKey: 'ccbot', n: 1 });
  });

  it('filters hits by bot and status', () => {
    expect(listHits(analysis.analysisId, { botKey: 'twitterbot' }).total).toBe(1);
    expect(listHits(analysis.analysisId, { status: 404 }).total).toBe(1);
    expect(listHits(analysis.analysisId, { path: '/ssr' }).total).toBe(3);
  });

  it('joins the scan against real crawler behaviour to find never-crawled URLs', () => {
    const result = neverCrawled(analysis.analysisId, scanId);
    expect(result.totalUrls).toBe(3);
    // /ssr and /csr appear in the log; /hybrid never does.
    expect(result.neverCrawled).toBe(1);
    expect(result.items[0].path).toBe('/hybrid');
    expect(result.items[0].score).toBeGreaterThan(0);
  });
});
