import { Router } from 'express';
import { createRobotsCache } from '../../engine/robots.js';
import { discoverSitemaps } from '../../engine/sitemap.js';
import { createRateLimiter } from '../../engine/rateLimiter.js';
import { validateUrlList, parseUrlList, parseUrl } from '../../util/url.js';
import { getConfig } from '../../config.js';
import { badRequest, asyncRoute } from '../middleware.js';

export const discoverRouter = Router();

/**
 * Live validation for the New Scan textarea. Must handle 1000 lines in under
 * 200ms, so it never touches the network.
 */
/** How many examples of each kind travel back. The counts are what the UI shows. */
const SAMPLE = 20;

/**
 * Live validation for the New Scan textarea, called on every debounced
 * keystroke.
 *
 * Returns counts and a handful of samples rather than every URL. Echoing the
 * whole list back cost a megabyte per keystroke at 10,000 URLs, for a screen
 * that only ever displays "10,000 URLs · 3 invalid". The scan itself is created
 * from the pasted text, so the browser never needs the normalised list at all.
 */
discoverRouter.post('/validate-urls', (req, res) => {
  const input = req.body?.urls;
  const list = Array.isArray(input) ? input : parseUrlList(input ?? '');
  if (list.length > 20000) throw badRequest('URL_LIMIT', 'at most 20,000 lines can be validated at once');

  const result = validateUrlList(list);
  res.json({
    validCount: result.valid.length,
    invalidCount: result.invalid.length,
    duplicates: result.duplicates,
    domains: result.domains,
    valid: result.valid.slice(0, SAMPLE),
    invalid: result.invalid.slice(0, SAMPLE),
  });
});

discoverRouter.post(
  '/sitemap',
  asyncRoute(async (req, res) => {
    const config = getConfig();
    const input = req.body?.domain;
    if (!input) throw badRequest('MISSING_FIELD', 'domain is required');

    let origin;
    try {
      origin = parseUrl(input).origin;
    } catch (err) {
      throw badRequest('INVALID_URL', err.reason ?? 'domain could not be parsed');
    }

    const limiter = createRateLimiter({ perDomainRps: config.engine.perDomainRps });
    const robots = await createRobotsCache({ limiter, config }).get(origin);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), config.sitemap.discoverTimeoutMs);

    try {
      const result = await discoverSitemaps({
        origin,
        robots,
        limiter,
        signal: controller.signal,
        config,
        maxUrls: Math.min(Number(req.body?.maxUrls) || config.sitemap.maxUrls, config.sitemap.maxUrls),
      });
      // A missing sitemap is a finding, not an error — 200 with a warning.
      res.json({
        domain: new URL(origin).hostname,
        origin,
        robotsFound: robots.exists,
        sitemaps: result.sitemaps,
        urls: result.urls,
        count: result.count,
        truncated: result.truncated,
        warnings: result.warnings,
      });
    } finally {
      clearTimeout(timeout);
    }
  }),
);

export default discoverRouter;
