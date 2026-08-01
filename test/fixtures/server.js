import http from 'node:http';

/**
 * Deterministic fixture site. Never test against a live external site — these
 * pages exist so parity, robots and cloaking assertions can use exact numbers.
 */

/** `words(5)` → "w1 w2 w3 w4 w5". Exact counts make parity assertions exact. */
export function words(count, prefix = 'w') {
  return Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`).join(' ');
}

export const SSR_WORDS = 300;
export const CSR_WORDS = 300;
export const HYBRID_RAW_WORDS = 150;
export const HYBRID_INJECTED_WORDS = 150;

const CHROME_UA = /Chrome\/\d/;
const AI_UA = /GPTBot|ClaudeBot|PerplexityBot|CCBot|OAI-SearchBot|Bytespider|Amazonbot|cohere-ai|Diffbot|MistralAI|meta-externalagent/i;

function page({ title = 'Fixture', head = '', body = '', script = '' }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<meta name="description" content="A deterministic fixture page used by the Rillex Bot Vision test suite here.">
<link rel="canonical" href="/">
${head}
</head>
<body>
<header><nav><a href="/ssr">SSR</a> <a href="/csr">CSR</a> <a href="/hybrid">Hybrid</a></nav></header>
<main>${body}</main>
<footer><p>Fixture footer text that must never be counted as page content at all.</p></footer>
${script ? `<script>${script}</script>` : ''}
</body>
</html>`;
}

const ROBOTS_TXT = `User-agent: *
Allow: /

User-agent: Googlebot
Disallow: /assets/
Allow: /assets/allowed/

User-agent: GPTBot
Disallow: /ai-blocked/

Sitemap: {ORIGIN}/sitemap.xml
`;

const SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>{ORIGIN}/ssr</loc></url>
  <url><loc>{ORIGIN}/hybrid</loc></url>
  <url><loc>{ORIGIN}/blocked-css</loc></url>
</urlset>`;

const ROUTES = {
  '/ssr': () => ({
    body: page({
      title: 'Server rendered fixture page for parity testing',
      body: `<h1>Server rendered</h1><p>${words(SSR_WORDS)}</p>
             <p><a href="/hybrid">hybrid</a> <a href="/csr">csr</a> <a href="/soft-404">missing</a></p>`,
      head: '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Article","headline":"SSR"}</script>',
    }),
  }),

  '/csr': () => ({
    body: page({
      title: 'Client rendered fixture page for parity testing',
      body: '<div id="root"></div>',
      script: `document.getElementById('root').innerHTML =
        '<h1>Client rendered</h1><p>${words(CSR_WORDS)}</p>' +
        '<p><a href="/ssr">ssr</a><a href="/hybrid">hybrid</a><a href="/blocked-css">assets</a></p>';`,
    }),
  }),

  '/hybrid': () => ({
    body: page({
      title: 'Hybrid rendered fixture page for parity testing',
      body: `<h1>Hybrid</h1><p>${words(HYBRID_RAW_WORDS)}</p><div id="rest"></div>`,
      script: `document.getElementById('rest').innerHTML = '<p>${words(HYBRID_INJECTED_WORDS, 'x')}</p>';`,
    }),
  }),

  '/blocked-css': () => ({
    body: page({
      title: 'Page whose stylesheet is disallowed for Googlebot here',
      head: '<link rel="stylesheet" href="/assets/app.css"><link rel="stylesheet" href="/assets/allowed/ok.css">',
      body: `<h1>Blocked CSS</h1><p>${words(SSR_WORDS)}</p><p><a href="/ssr">a</a><a href="/csr">b</a><a href="/hybrid">c</a></p>`,
      script: '',
    }),
    extraHead: true,
  }),

  '/js-error': () => ({
    body: page({
      title: 'Page that throws an uncaught JavaScript error on load',
      body: `<h1>JS error</h1><p>${words(SSR_WORDS)}</p>`,
      script: 'throw new Error("fixture uncaught error");',
    }),
  }),

  '/soft-404': () => ({
    body: page({
      title: 'Page not found',
      body: '<h1>404 — not found</h1><p>The page you are looking for could not be found.</p>',
    }),
  }),

  // Every string this tool displays comes from a crawled page. This fixture is
  // the one that proves the UI treats them as data, not markup.
  '/xss': () => ({
    body: page({
      title: '<img src=x onerror=alert(1)>',
      body: `<h1>&lt;script&gt;alert(2)&lt;/script&gt;</h1><p>${words(SSR_WORDS)}</p>
             <p><a href="/ssr">a</a><a href="/csr">b</a><a href="/hybrid">c</a></p>`,
      head: '<meta name="description" content="&quot;&gt;&lt;svg onload=alert(3)&gt;">',
    }),
  }),

  '/noindex': () => ({
    body: page({
      title: 'Page carrying a noindex directive in its robots meta',
      head: '<meta name="robots" content="noindex,nofollow">',
      body: `<h1>Noindex</h1><p>${words(SSR_WORDS)}</p>`,
    }),
  }),
};

function handler(req, res) {
  const origin = `http://127.0.0.1:${res.socket.localPort}`;
  const url = new URL(req.url, origin);
  const path = url.pathname;
  const ua = req.headers['user-agent'] ?? '';
  const send = (status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers });
    res.end(req.method === 'HEAD' ? undefined : body);
  };

  if (path === '/robots.txt') return send(200, ROBOTS_TXT.replace('{ORIGIN}', origin), { 'content-type': 'text/plain' });
  if (path === '/sitemap.xml') return send(200, SITEMAP.replaceAll('{ORIGIN}', origin), { 'content-type': 'application/xml' });

  if (path === '/assets/app.css') return send(200, 'body{color:#fff}', { 'content-type': 'text/css' });
  if (path === '/assets/allowed/ok.css') return send(200, 'body{margin:0}', { 'content-type': 'text/css' });
  if (path === '/assets/missing.css') return send(404, 'not found', { 'content-type': 'text/css' });

  // Three hops: /redirect-3 → /r2 → /r3 → /ssr
  if (path === '/redirect-3') return send(301, '', { location: '/r2' });
  if (path === '/r2') return send(302, '', { location: '/r3' });
  if (path === '/r3') return send(301, '', { location: '/ssr' });
  if (path === '/loop-a') return send(302, '', { location: '/loop-b' });
  if (path === '/loop-b') return send(302, '', { location: '/loop-a' });

  // Cloaking: bots get a stub, real browsers get the article.
  if (path === '/cloak') {
    const isBrowser = CHROME_UA.test(ua) && !/bot|spider|crawler/i.test(ua);
    return send(200, page({
      title: 'Cloaked fixture page serving bots different content',
      body: isBrowser ? `<h1>Full article</h1><p>${words(400)}</p>` : '<h1>Nothing here</h1>',
    }));
  }

  if (path === '/waf-ai') {
    if (AI_UA.test(ua)) return send(403, '<html><body>Forbidden</body></html>');
    return send(200, page({ title: 'Page that returns 403 to AI crawlers only', body: `<h1>Open</h1><p>${words(SSR_WORDS)}</p>` }));
  }

  if (path === '/challenge') {
    return send(200, '<html><head><title>Just a moment...</title></head><body>Checking your browser before accessing the site.</body></html>');
  }

  if (path === '/rate-limited') return send(429, 'slow down', { 'retry-after': '1' });
  if (path === '/server-error') return send(500, 'boom');
  if (path === '/x-robots') {
    return send(200, page({ title: 'Page with a noindex X-Robots-Tag response header', body: `<h1>Header noindex</h1><p>${words(SSR_WORDS)}</p>` }),
      { 'x-robots-tag': 'noindex' });
  }
  if (path === '/ai-blocked/page') {
    return send(200, page({ title: 'Page disallowed for GPTBot in robots txt file', body: `<h1>AI blocked</h1><p>${words(SSR_WORDS)}</p>` }));
  }

  const route = ROUTES[path];
  if (route) return send(200, route().body);
  return send(404, page({ title: 'Not found', body: '<h1>404</h1>' }));
}

export function startFixtureServer({ port = 0 } = {}) {
  return new Promise(resolve => {
    const server = http.createServer(handler);
    server.listen(port, '127.0.0.1', () => {
      const { port: actual } = server.address();
      resolve({
        url: `http://127.0.0.1:${actual}`,
        port: actual,
        close: () => new Promise(done => server.close(done)),
      });
    });
  });
}
