import { describe, it, expect } from 'vitest';
import http from 'node:http';
import { createRateLimiter, parseRetryAfter } from '../src/engine/rateLimiter.js';
import { rawFetch, reachabilityCheck } from '../src/engine/rawFetch.js';

describe('parseRetryAfter', () => {
  it('reads delta-seconds', () => expect(parseRetryAfter('5')).toBe(5000));
  it('reads zero', () => expect(parseRetryAfter('0')).toBe(0));
  it('reads an HTTP-date', () => {
    const ms = parseRetryAfter(new Date(Date.now() + 4000).toUTCString());
    expect(ms).toBeGreaterThan(2000);
    expect(ms).toBeLessThanOrEqual(5000);
  });
  it('never returns a negative wait for a past date', () => {
    expect(parseRetryAfter(new Date(Date.now() - 60000).toUTCString())).toBe(0);
  });
  it('ignores nonsense', () => expect(parseRetryAfter('soon')).toBeNull());
  it('ignores an absent header', () => expect(parseRetryAfter(undefined)).toBeNull());
});

describe('token bucket', () => {
  it('rejects a non-positive rate rather than crawling unbounded', () => {
    expect(() => createRateLimiter({ perDomainRps: 0 })).toThrow();
    expect(() => createRateLimiter({ perDomainRps: NaN })).toThrow();
  });

  it('spaces requests to the configured rate', async () => {
    const limiter = createRateLimiter({ perDomainRps: 20 });
    const started = Date.now();
    for (let i = 0; i < 5; i++) await limiter.acquire('https://example.com/a');
    // 5 slots at 20/s means at least 4 gaps of 50ms.
    expect(Date.now() - started).toBeGreaterThanOrEqual(180);
  });

  it('paces domains independently', async () => {
    const limiter = createRateLimiter({ perDomainRps: 5 });
    const started = Date.now();
    await Promise.all([
      limiter.acquire('https://a.com/'),
      limiter.acquire('https://b.com/'),
      limiter.acquire('https://c.com/'),
    ]);
    expect(Date.now() - started).toBeLessThan(120);
  });

  it('treats subdomains as one domain', async () => {
    const limiter = createRateLimiter({ perDomainRps: 10 });
    await limiter.acquire('https://a.example.com/');
    await limiter.acquire('https://b.example.com/');
    expect(limiter.stats()).toEqual([{ domain: 'example.com', requests: 2 }]);
  });

  it('slows to the robots crawl-delay when it is slower than the configured rate', async () => {
    const limiter = createRateLimiter({ perDomainRps: 50 });
    limiter.setCrawlDelay('https://slow.com/', 0.2);
    const started = Date.now();
    await limiter.acquire('https://slow.com/');
    await limiter.acquire('https://slow.com/');
    expect(Date.now() - started).toBeGreaterThanOrEqual(180);
  });

  it('ignores a crawl-delay faster than the configured rate', async () => {
    const limiter = createRateLimiter({ perDomainRps: 20 });
    limiter.setCrawlDelay('https://fast.com/', 0.001);
    const started = Date.now();
    await limiter.acquire('https://fast.com/');
    await limiter.acquire('https://fast.com/');
    expect(Date.now() - started).toBeLessThan(120);
  });

  it('backs off for the duration a server asks for', async () => {
    const limiter = createRateLimiter({ perDomainRps: 100 });
    limiter.honourRetryAfter('https://busy.com/', '1');
    const started = Date.now();
    await limiter.acquire('https://busy.com/');
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
  });
});

/**
 * Crawlers fetch subresources with GET; HEAD is only an optimisation. Next.js
 * `/_next/image` answers 400 to HEAD and 200 to GET, and trusting HEAD there
 * reports a fetchable asset as blocked for Googlebot.
 */
describe('reachabilityCheck', () => {
  const withServer = async (handler, run) => {
    const server = http.createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      await run(`http://127.0.0.1:${server.address().port}`);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  };

  for (const headStatus of [400, 403, 405, 500, 501]) {
    it(`falls back to GET when HEAD answers ${headStatus}`, async () => {
      const methods = [];
      await withServer((req, res) => {
        methods.push(req.method);
        if (req.method === 'HEAD') {
          res.writeHead(headStatus);
          res.end();
          return;
        }
        res.writeHead(200, { 'content-type': 'image/webp' });
        res.end('binary');
      }, async origin => {
        const result = await reachabilityCheck(`${origin}/img`, { userAgent: 'test', accept: '*/*' });
        expect(result.status).toBe(200);
      });
      expect(methods).toEqual(['HEAD', 'GET']);
    });
  }

  it('trusts a successful HEAD without a second request', async () => {
    const methods = [];
    await withServer((req, res) => {
      methods.push(req.method);
      res.writeHead(200, { 'content-type': 'text/css' });
      res.end('body{}');
    }, async origin => {
      const result = await reachabilityCheck(`${origin}/a.css`, { userAgent: 'test', accept: '*/*' });
      expect(result.status).toBe(200);
    });
    expect(methods).toEqual(['HEAD']);
  });

  it('still reports a genuinely missing resource as 404', async () => {
    await withServer((req, res) => {
      res.writeHead(404);
      res.end();
    }, async origin => {
      const result = await reachabilityCheck(`${origin}/gone.css`, { userAgent: 'test', accept: '*/*' });
      expect(result.status).toBe(404);
    });
  });
});

const worstWindow = timestamps => {
  let worst = 0;
  for (const start of timestamps) {
    worst = Math.max(worst, timestamps.filter(ts => ts >= start && ts < start + 1000).length);
  }
  return worst;
};

/** The guardrail is load-bearing: this tool can fire 38,000 requests at one host. */
describe('rate cap against a counting server', () => {
  it('never issues more than perDomainRps in any sliding second', async () => {
    const RPS = 10;
    const REQUESTS = 24;
    const arrivals = [];
    const issued = [];

    const server = http.createServer((req, res) => {
      arrivals.push(Date.now());
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html><body>ok</body></html>');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    try {
      const limiter = createRateLimiter({ perDomainRps: RPS });
      const url = `http://127.0.0.1:${port}/`;

      await Promise.all(Array.from({ length: REQUESTS }, async () => {
        await limiter.acquire(url);
        issued.push(Date.now());
        return rawFetch(url, { userAgent: 'test' });
      }));

      expect(arrivals).toHaveLength(REQUESTS);

      // What the limiter controls, and guarantees: the moment each request is
      // released. This is the hard cap.
      expect(worstWindow(issued)).toBeLessThanOrEqual(RPS);

      // What the server saw. Transport can bunch two loopback requests into the
      // same millisecond, so a single-request tolerance is allowed here; the
      // sustained rate must still hold.
      expect(worstWindow(arrivals)).toBeLessThanOrEqual(RPS + 1);

      const elapsedSec = (arrivals[arrivals.length - 1] - arrivals[0]) / 1000;
      expect(REQUESTS / elapsedSec).toBeLessThanOrEqual(RPS);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  }, 20000);
});
