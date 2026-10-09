import { rawFetch } from './rawFetch.js';
import { getProfile } from '../bots/registry.js';
import { getConfig } from '../config.js';
import { logger } from '../util/logger.js';

/**
 * /llms.txt — a proposed convention (llmstxt.org) for a Markdown map of a site
 * written for language models. It is a proposal: no major AI provider has said
 * its crawlers read it, so its absence is reported as information, never as a
 * problem that costs points.
 *
 * Format: an H1 title first, an optional `>` summary, then `##` sections of
 * Markdown link lists.
 */

const LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;

export function parseLlmsTxt(text) {
  const lines = String(text).split(/\r?\n/);
  const firstContent = lines.find(line => line.trim() !== '') ?? '';
  const title = /^#\s+(.+)/.exec(firstContent)?.[1]?.trim() ?? null;
  const summary = lines.find(line => line.startsWith('>'))?.replace(/^>\s?/, '').trim() || null;

  const sections = [];
  let current = null;
  let linkCount = 0;
  for (const line of lines) {
    const heading = /^##\s+(.+)/.exec(line);
    if (heading) {
      current = { heading: heading[1].trim(), links: 0 };
      sections.push(current);
      continue;
    }
    const links = [...line.matchAll(LINK)].length;
    linkCount += links;
    if (current) current.links += links;
  }

  const problems = [];
  if (!title) problems.push('NO_H1_TITLE');
  if (!linkCount) problems.push('NO_LINKS');
  return { title, summary, sections, linkCount, problems };
}

/**
 * A 200 that is really the site's HTML 404 page is the most common "llms.txt"
 * on the web; counting it as present would be a false pass.
 */
function looksLikeHtml(result) {
  const type = String(result.headers?.['content-type'] ?? '');
  return /html/i.test(type) || /^\s*<(!doctype|html)/i.test(result.body ?? '');
}

export async function checkLlmsTxt(origin, { limiter = null, signal = null, config = getConfig() } = {}) {
  const url = `${origin}/llms.txt`;
  const result = await rawFetch(url, {
    userAgent: getProfile('chrome-baseline').uaString,
    accept: 'text/markdown,text/plain;q=0.9,*/*;q=0.1',
    maxBodyBytes: config.llmsTxt.maxBytes,
    limiter,
    signal,
  });

  if (result.error) {
    logger.debug({ url, code: result.error.code }, 'llms.txt fetch failed');
    return { url, present: false, status: null, error: result.error.code };
  }
  if (result.status !== 200 || looksLikeHtml(result)) {
    return { url, present: false, status: result.status, error: null, servedHtml: result.status === 200 };
  }
  return {
    url,
    present: true,
    status: result.status,
    bytes: result.bytes,
    truncated: result.truncated,
    ...parseLlmsTxt(result.body),
  };
}
