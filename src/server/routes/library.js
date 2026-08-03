import { Router } from 'express';
import { librarySites, libraryUrls, libraryPlainText } from '../../report/urlLibrary.js';
import { badRequest, notFoundError } from '../middleware.js';

export const libraryRouter = Router();

/** Every site any scan has touched. */
libraryRouter.get('/', (req, res) => {
  res.json(librarySites());
});

libraryRouter.get('/:domain', (req, res) => {
  const domain = String(req.params.domain ?? '').trim().toLowerCase();
  if (!domain) throw badRequest('MISSING_FIELD', 'domain is required');

  const limit = Math.min(Number(req.query.limit) || 20000, 50000);
  const library = libraryUrls(domain, { limit });
  if (!library) throw notFoundError(`no crawled URLs for ${domain}`);
  res.json(library);
});

/**
 * The same list as plain text, one URL per line.
 *
 * Text rather than JSON so it can be piped, curled into a file, or opened in a
 * tab and selected — the whole point of the screen is getting these URLs into
 * something else.
 */
libraryRouter.get('/:domain/urls.txt', (req, res) => {
  const domain = String(req.params.domain ?? '').trim().toLowerCase();
  const text = libraryPlainText(domain, { limit: Math.min(Number(req.query.limit) || 20000, 50000) });
  if (!text) throw notFoundError(`no crawled URLs for ${domain}`);

  res.type('text/plain; charset=utf-8');
  if (req.query.download === '1') {
    res.setHeader('Content-Disposition', `attachment; filename="${domain}-urls.txt"`);
  }
  res.send(text);
});

export default libraryRouter;
