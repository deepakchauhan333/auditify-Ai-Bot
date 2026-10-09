import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-llms');
const { parseLlmsTxt, checkLlmsTxt } = await import('../src/engine/llmsTxt.js');
const { getConfig } = await import('../src/config.js');

const VALID = `# Example Shop

> Hand-made widgets, shipped worldwide.

## Docs
- [Sizing guide](https://shop.test/sizing): how to measure
- [Returns](https://shop.test/returns)

## Optional
- [Blog](https://shop.test/blog)
`;

describe('parseLlmsTxt', () => {
  it('reads the title, summary and link sections of a well-formed file', () => {
    const parsed = parseLlmsTxt(VALID);
    expect(parsed.title).toBe('Example Shop');
    expect(parsed.summary).toBe('Hand-made widgets, shipped worldwide.');
    expect(parsed.sections).toEqual([{ heading: 'Docs', links: 2 }, { heading: 'Optional', links: 1 }]);
    expect(parsed.linkCount).toBe(3);
    expect(parsed.problems).toEqual([]);
  });

  it('names what is missing from a file that is not in the format', () => {
    expect(parseLlmsTxt('just some text\nno links here').problems).toEqual(['NO_H1_TITLE', 'NO_LINKS']);
  });
});

describe('checkLlmsTxt', () => {
  let server;
  let origins;

  beforeAll(async () => {
    const start = handler => new Promise(resolve => {
      const instance = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(instance));
    });
    const valid = await start((req, res) => res.writeHead(200, { 'content-type': 'text/markdown' }).end(VALID));
    // The site's 404 page served with a 200 — the commonest fake llms.txt.
    const softMissing = await start((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Not found</title>'));
    const missing = await start((req, res) => res.writeHead(404).end());
    server = [valid, softMissing, missing];
    origins = server.map(instance => `http://127.0.0.1:${instance.address().port}`);
  });

  afterAll(async () => {
    await Promise.all(server.map(instance => new Promise(resolve => instance.close(resolve))));
    temp.cleanup();
  });

  it('reports a real file as present, with its parsed structure', async () => {
    const result = await checkLlmsTxt(origins[0], { config: getConfig() });
    expect(result.present).toBe(true);
    expect(result.linkCount).toBe(3);
  });

  it('does not mistake an HTML page served with 200 for an llms.txt', async () => {
    const result = await checkLlmsTxt(origins[1], { config: getConfig() });
    expect(result.present).toBe(false);
    expect(result.servedHtml).toBe(true);
  });

  it('reports a 404 as absent', async () => {
    const result = await checkLlmsTxt(origins[2], { config: getConfig() });
    expect(result).toMatchObject({ present: false, status: 404 });
  });
});
