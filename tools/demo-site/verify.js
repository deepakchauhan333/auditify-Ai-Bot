import { startDemoSite } from './server.js';
import { PAGES } from './pages.js';
import { getDb, closeDb } from '../../src/db/index.js';
import { migrate } from '../../src/db/migrate.js';
import { prepareScan } from '../../src/engine/scanSetup.js';
import { runScanToCompletion } from '../../src/engine/runner.js';
import { closePool } from '../../src/engine/browserPool.js';

/**
 * Scans the demo fixture and checks each page against the codes it declares.
 *
 * This is the part that makes the fixture worth having. Any tool can produce a
 * list of findings; this asks whether the findings are the *right* ones, against
 * faults whose answers are known in advance — and it fails loudly when a page
 * stops triggering what it claims, which is how a regression gets noticed.
 *
 * Run with `npm run demo:verify`.
 */
const green = text => `[32m${text}[0m`;
const red = text => `[31m${text}[0m`;
const dim = text => `[2m${text}[0m`;

const site = await startDemoSite();
process.stdout.write(`demo site on ${site.url}\nscanning ${Object.keys(PAGES).length} pages…\n\n`);

migrate(getDb());

const { scan } = prepareScan({
  name: 'demo fixture verification',
  mode: 'standard',
  ownershipAck: true,
  urls: Object.keys(PAGES).map(path => `${site.url}${path}`),
});

await runScanToCompletion(scan.id);

const rows = getDb()
  .prepare(
    `SELECT u.normalized_url AS url, p.code
     FROM urls u LEFT JOIN problems p ON p.url_id = u.id
     WHERE u.scan_id = ?`,
  )
  .all(scan.id);

const found = new Map();
for (const row of rows) {
  const path = new URL(row.url).pathname;
  if (!found.has(path)) found.set(path, new Set());
  if (row.code) found.get(path).add(row.code);
}

let missing = 0;
let pages = 0;

for (const [path, page] of Object.entries(PAGES)) {
  const codes = found.get(path) ?? new Set();
  const absent = page.triggers.filter(code => !codes.has(code));
  pages++;
  missing += absent.length;

  const status = absent.length ? red('MISS') : green(' OK ');
  process.stdout.write(`${status} ${path.padEnd(22)} ${String(codes.size).padStart(2)} findings\n`);
  if (absent.length) process.stdout.write(`     ${red(`expected but not reported: ${absent.join(', ')}`)}\n`);
  // Extras are printed, never failed on: a page built to trip one fault often
  // trips a second honestly, and a fixture that forbade that would push the
  // checker toward reporting less than it sees.
  const extra = [...codes].filter(code => !page.triggers.includes(code));
  if (extra.length) process.stdout.write(`     ${dim(`also reported: ${extra.join(', ')}`)}\n`);
}

process.stdout.write(`\n${pages} pages checked, ${missing} expected finding(s) not reported\n`);
process.stdout.write(`browse the results at http://localhost:7788/#/scans/${scan.id}\n`);

await closePool();
await site.close();
closeDb();
process.exit(missing ? 1 : 0);
