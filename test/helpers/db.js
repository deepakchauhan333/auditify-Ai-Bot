import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Each test file gets a throwaway database *and* a throwaway config.json. Both
 * are set before any src/ module is imported, because config.js caches on first
 * load.
 *
 * The config redirect is not optional. Any test that saves settings calls
 * saveOverrides, which writes a real file — without this it lands on the
 * developer's own config.json and repoints the running app at a temp database
 * that is about to be deleted.
 */
export function useTempDatabase(name = 'rillex-test') {
  const dir = mkdtempSync(path.join(tmpdir(), `${name}-`));
  process.env.RILLEX_DB_FILE = path.join(dir, 'test.db');
  process.env.RILLEX_CONFIG_FILE = path.join(dir, 'config.json');
  return {
    dir,
    file: process.env.RILLEX_DB_FILE,
    configFile: process.env.RILLEX_CONFIG_FILE,
    cleanup() {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Windows keeps a handle on the WAL file briefly; a leftover temp dir is harmless.
      }
    },
  };
}
