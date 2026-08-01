import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.js'],
    // Each suite points RILLEX_DB_FILE at its own throwaway database and the
    // config/db modules cache on first load, so files must not share a process.
    pool: 'forks',
    fileParallelism: false,
    isolate: true,
    testTimeout: 30000,
    hookTimeout: 300000,
    reporters: ['default'],
  },
});
