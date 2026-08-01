import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { PAGES, SECURE_HEADERS, LINKED_FROM_HOME, SITEMAP_PATHS } from './pages.js';

/**
 * Serves the demo fixture on a fixed port so the URL is stable between runs.
 *
 * Bound to 127.0.0.1 only. This site is deliberately full of faults, including
 * a cookie with no flags and a page with no security headers — it must not be
 * reachable from anywhere but this machine.
 */
const PORT = 7799;
const ORIGIN = `http://localhost:${PORT}`;

/** Home links to everything except the orphan, which is the point of the orphan. */
function homeWithLinks(html) {
  const links = LINKED_FROM_HOME
    .map(path => `<li><a href="${path}">${PAGES[path].note ? path : path}</a></li>`)
    .join('\n');
  return html.replace('</main>', `<h2>Pages in this fixture</h2><ul>${links}</ul></main>`);
}

function sitemap() {
  const entries = SITEMAP_PATHS
    .map(path => `  <url><loc>${ORIGIN}${path}</loc><lastmod>2026-08-01</lastmod></url>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>`;
}

function robotsTxt() {
  return [
    'User-agent: *',
    'Allow: /',
    '',
    '# GPTBot is blocked here on purpose, so the bot matrix has something to show.',
    'User-agent: GPTBot',
    'Disallow: /',
    '',
    `Sitemap: ${ORIGIN}/sitemap.xml`,
    '',
  ].join('\n');
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-length': Buffer.byteLength(body), ...headers });
  res.end(body);
}

export function startDemoSite({ port = PORT } = {}) {
  const server = createServer((req, res) => {
    const path = new URL(req.url, ORIGIN).pathname;

    if (path === '/robots.txt') return send(res, 200, robotsTxt(), { 'content-type': 'text/plain; charset=utf-8' });
    if (path === '/sitemap.xml') return send(res, 200, sitemap(), { 'content-type': 'application/xml; charset=utf-8' });

    // A 1×1 PNG stands in for every image, so nothing here fetches the network.
    if (/\.(png|jpe?g|webp|ico)$/i.test(path)) {
      const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': pixel.length, ...SECURE_HEADERS });
      return res.end(pixel);
    }

    const page = PAGES[path];
    if (!page) return send(res, 404, '<!doctype html><title>Not found</title><h1>404</h1>', { 'content-type': 'text/html; charset=utf-8' });

    const headers = {
      'content-type': 'text/html; charset=utf-8',
      ...(page.stripSecure ? {} : SECURE_HEADERS),
      ...(page.headers ?? {}),
    };
    const html = path === '/' ? homeWithLinks(page.html()) : page.html();
    send(res, 200, html, headers);
  });

  return new Promise(resolve => {
    server.listen(port, '127.0.0.1', () => {
      resolve({
        url: `http://localhost:${server.address().port}`,
        close: () => new Promise(done => server.close(done)),
      });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const site = await startDemoSite();
  process.stdout.write(`demo site listening on ${site.url}\n`);
  for (const [path, page] of Object.entries(PAGES)) {
    const codes = page.triggers.length ? page.triggers.join(', ') : 'nothing — this is a control page';
    process.stdout.write(`  ${path.padEnd(22)} ${codes}\n`);
  }
}
