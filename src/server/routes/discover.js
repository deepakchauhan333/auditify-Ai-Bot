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
discoverRouter.post('/validate-urls', (req, res) => {
  const input = req.body?.urls;
  const list = Array.isArray(input) ? input : parseUrlList(input ?? '');
  if (list.length > 20000) throw badRequest('URL_LIMIT', 'at most 20,000 lines can be validated at once');
  res.json(validateUrlList(list));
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
