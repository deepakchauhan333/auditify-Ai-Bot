import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

/**
 * The frontend has no build step, so a syntax error in any module ships straight
 * to the browser and blanks the whole app — the server tests never load these
 * files. A broken regex literal in main.js did exactly that.
 */
function jsFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'vendor' ? [] : jsFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}

describe('frontend modules', () => {
  it('every file in public/js parses', () => {
    const failures = jsFiles('public/js')
      .map(file => ({ file, result: spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' }) }))
      .filter(({ result }) => result.status !== 0)
      .map(({ file, result }) => `${file}: ${result.stderr.split('\n').find(line => /Error/.test(line)) ?? result.stderr}`);
    expect(failures).toEqual([]);
  });
});
