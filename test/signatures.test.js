import { describe, it, expect } from 'vitest';
import { detectSoft404 } from '../src/engine/signatures.js';

const config = { scoring: { softNotFoundWords: 80 } };
const page = {
  status: 200,
  url: 'https://site.test/blog/page-2',
  title: 'Blog — page 2',
  h1: 'Latest posts',
  wordCount: 335,
  sameOriginLinkCount: 12,
  canonical: null,
  config,
};

describe('detectSoft404', () => {
  it('does not call a real page "not found" on structural signals alone', () => {
    // Links only in the nav plus a canonical to the homepage: two signals, but
    // nothing about the content says the page is missing.
    const result = detectSoft404({ ...page, sameOriginLinkCount: 0, canonical: 'https://site.test/' });
    expect(result.reasons).toEqual(['NO_INTERNAL_LINKS', 'CANONICAL_TO_HOMEPAGE']);
    expect(result.isSoft404).toBe(false);
  });

  it('fires on a not-found message backed by a second signal', () => {
    const result = detectSoft404({ ...page, title: 'Page not found', sameOriginLinkCount: 0 });
    expect(result.isSoft404).toBe(true);
  });

  it('fires on an almost empty page that canonicalises to the homepage', () => {
    const result = detectSoft404({ ...page, wordCount: 12, canonical: 'https://site.test/' });
    expect(result.isSoft404).toBe(true);
  });

  it('never fires on a single signal', () => {
    expect(detectSoft404({ ...page, title: '404' }).isSoft404).toBe(false);
  });

  it('only applies to 200 responses', () => {
    expect(detectSoft404({ ...page, status: 404, title: 'Not found', wordCount: 3 }).isSoft404).toBe(false);
  });
});
