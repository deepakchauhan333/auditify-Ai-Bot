import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { rawFetch } from '../src/engine/rawFetch.js';

// Random bytes do not compress, so the gzip stream stays larger than the cap.
const bigGzip = gzipSync(randomBytes(256 * 1024));

let server;
let base;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/big-gzip') {
      res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
      res.end(bigGzip);
      return;
    }
    if (req.url === '/reset-gzip') {
      res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
      res.write(bigGzip.subarray(0, 4096));
      setTimeout(() => res.socket.destroy(), 20);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

/**
 * Both cases used to emit an unhandled 'error' from the undici body, which
 * crashes the process. Vitest reports that as an unhandled error and fails the
 * run, so passing here means the stream error was contained.
 */
describe('rawFetch compressed body handling', () => {
  it('truncates an over-cap gzip body without crashing', async () => {
    const result = await rawFetch(`${base}/big-gzip`, { maxBodyBytes: 1024, userAgent: 'test' });
    expect(result.status).toBe(200);
    expect(result.truncated).toBe(true);
    expect(result.bytes).toBe(1024);
    await new Promise(resolve => setTimeout(resolve, 50));
  });

  it('survives a connection reset mid gzip body', async () => {
    const result = await rawFetch(`${base}/reset-gzip`, { userAgent: 'test' });
    expect(result.status).toBe(200);
    expect(result.truncated).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 50));
  });
});
