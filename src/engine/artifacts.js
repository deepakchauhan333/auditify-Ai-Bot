import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { getConfig, resolvePath } from '../config.js';
import { shortHash } from '../util/hash.js';
import { logger } from '../util/logger.js';

/**
 * HTML and screenshots go to the filesystem, paths go to the DB. Multi-megabyte
 * blobs in SQLite destroy query performance on the tables the dashboard reads.
 */
export async function captureArtifacts({ scanId, url, rawHtml, renderedHtml, config = getConfig() }) {
  const out = { rawHtmlPath: null, renderedHtmlPath: null };
  const wantRaw = config.capture.rawHtml && rawHtml;
  const wantRendered = config.capture.renderedHtml && renderedHtml;
  if (!wantRaw && !wantRendered) return out;

  const dir = resolvePath(config.paths.dataDir, 'html', String(scanId));
  const key = shortHash(url);

  try {
    await mkdir(dir, { recursive: true });
    if (wantRaw) {
      out.rawHtmlPath = path.join(dir, `${key}.raw.html`);
      await writeFile(out.rawHtmlPath, rawHtml, 'utf8');
    }
    if (wantRendered) {
      out.renderedHtmlPath = path.join(dir, `${key}.rendered.html`);
      await writeFile(out.renderedHtmlPath, renderedHtml, 'utf8');
    }
  } catch (err) {
    logger.warn({ url, err: err.message }, 'artifact capture failed');
    return { rawHtmlPath: null, renderedHtmlPath: null };
  }
  return out;
}

/** Filesystem artefacts are not covered by ON DELETE CASCADE — remove them explicitly. */
export async function removeScanArtifacts(scanId, config = getConfig()) {
  const targets = [
    resolvePath(config.paths.dataDir, 'screenshots', String(scanId)),
    resolvePath(config.paths.dataDir, 'html', String(scanId)),
  ];
  for (const target of targets) {
    try {
      await rm(target, { recursive: true, force: true });
    } catch (err) {
      logger.warn({ target, err: err.message }, 'could not remove scan artefacts');
    }
  }
}
