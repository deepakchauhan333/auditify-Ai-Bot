#!/usr/bin/env node
import { getDb, closeDb } from '../../src/db/index.js';
import { migrate } from '../../src/db/migrate.js';
import { listScans } from '../../src/db/queries/scans.js';

/**
 * Prints the id of the most recent scan.
 *
 * A script rather than an inline `node -e` in the workflow: that version was a
 * single unreadable line of JavaScript inside a YAML string, quoted through two
 * layers, and nothing would have caught it breaking until a run failed.
 */
migrate(getDb());

const [scan] = listScans({ limit: 1 }).items;
if (!scan) {
  process.stderr.write('No scans in the database.\n');
  closeDb();
  process.exit(1);
}

process.stdout.write(`${scan.id}\n`);
closeDb();
