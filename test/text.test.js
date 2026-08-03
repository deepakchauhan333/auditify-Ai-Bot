import { describe, it, expect } from 'vitest';
import { readableText, wordCount, paragraphs, containsText, normalizeWhitespace } from '../src/util/text.js';
import { extractFacts, canonicalState, hasNoindex } from '../src/engine/extract.js';

const page = body => `<!doctype html><html><head><title>T</title></head><body>${body}</body></html>`;

describe('readableText', () => {
  it('inserts whitespace at block boundaries', () => {
    // Without this, `<p>a</p><p>b</p>` reads as the single word "ab".
    expect(readableText(page('<p>alpha</p><p>beta</p>'))).toBe('alpha beta');
    expect(wordCount(readableText(page('<p>alpha</p><p>beta</p>')))).toBe(2);
  });

  it('strips nav, header, footer and aside', () => {
    const html = page(`
      <header><p>site header words</p></header>
      <nav><a href="/">home</a><a href="/x">about</a></nav>
      <main><p>the real content</p></main>
      <aside><p>sidebar noise</p></aside>
      <footer><p>footer boilerplate</p></footer>`);
    expect(readableText(html)).toBe('the real content');
  });

  it('strips ARIA landmarks as well as elements', () => {
    const html = page('<div role="navigation"><p>nav words</p></div><main><p>body words</p></main>');
    expect(readableText(html)).toBe('body words');
  });

  it('strips script and style content', () => {
    const html = page('<main><p>visible</p><script>var hidden = "invisible";</script><style>.a{color:red}</style></main>');
    expect(readableText(html)).toBe('visible');
  });

  it('prefers main when main holds the content', () => {
    const body = `<div>nav</div><main><p>${'word '.repeat(60)}</p></main>`;
    expect(readableText(page(body)).startsWith('word')).toBe(true);
    expect(readableText(page(body))).not.toContain('nav');
  });

  it('falls back to the body when main holds only a fragment', () => {
    // Plenty of sites wrap a hero in <main> and leave the article in siblings.
    // Scoping to it regardless measured a 3,000-word page at 213.
    const body = `<main><h1>Title</h1></main><section><p>${'word '.repeat(200)}</p></section>`;
    expect(readableText(page(body)).split(/\s+/).length).toBeGreaterThan(150);
  });

  it('returns nothing for an empty client-rendered shell', () => {
    expect(readableText(page('<div id="root"></div>'))).toBe('');
    expect(wordCount(readableText(page('<div id="root"></div>')))).toBe(0);
  });
});

describe('wordCount', () => {
  it('ignores punctuation-only tokens', () => {
    expect(wordCount('one — two · three')).toBe(3);
  });

  it('counts CJK characters individually', () => {
    // Whitespace splitting reports 1 for a whole page of Japanese.
    expect(wordCount('日本語のテキスト')).toBe(8);
  });

  it('handles an empty or absent input', () => {
    expect(wordCount('')).toBe(0);
    expect(wordCount(null)).toBe(0);
  });
});

describe('paragraphs', () => {
  it('returns block chunks longest first, skipping short ones', () => {
    const html = page(`<main>
      <p>short</p>
      <p>${'word '.repeat(30)}</p>
      <p>${'other '.repeat(12)}</p>
    </main>`);
    const found = paragraphs(html);
    expect(found).toHaveLength(2);
    expect(found[0].words).toBeGreaterThan(found[1].words);
  });
});

describe('containsText', () => {
  it('tolerates whitespace and case differences', () => {
    expect(containsText('The   Quick Brown Fox jumps', 'the quick brown fox')).toBe(true);
  });

  it('matches on a distinctive opening run when the tail differs', () => {
    const rendered = 'Rillex Bot Vision tests every URL against thirty eight bot identities today';
    const raw = `intro ${rendered.split(' ').slice(0, 12).join(' ')} and then something different`;
    expect(containsText(raw, rendered)).toBe(true);
  });

  it('does not match unrelated text', () => {
    expect(containsText('completely different words here', 'the quick brown fox jumps over')).toBe(false);
  });
});

describe('extractFacts', () => {
  const html = `<!doctype html><html><head>
      <title>  A  spaced   title </title>
      <meta name="description" content="A description">
      <meta name="robots" content="noindex, nofollow">
      <link rel="canonical" href="/canonical">
      <link rel="alternate" hreflang="en-GB" href="/en">
      <script type="application/ld+json">{"@type":"Article"}</script>
      <script type="application/ld+json">{ broken json </script>
      <link rel="stylesheet" href="http://insecure.example.com/a.css">
    </head><body>
      <nav><a href="/nav-link">nav</a></nav>
      <main>
        <h1>Heading</h1>
        <p>Body copy here.</p>
        <a href="/internal">internal</a>
        <a href="https://other.com/x">external</a>
        <a href="#anchor">anchor</a>
        <a href="mailto:a@b.com">mail</a>
        <img src="/a.png" alt="described">
        <img src="/b.png">
      </main>
    </body></html>`;

  const facts = extractFacts(html, { baseUrl: 'https://example.com/page' });

  it('normalises the title', () => expect(facts.title).toBe('A spaced title'));
  it('resolves the canonical against the base URL', () => expect(facts.canonical).toBe('https://example.com/canonical'));
  it('collects robots directives', () => expect(facts.metaRobots).toContain('noindex'));
  it('reads hreflang entries', () => expect(facts.hreflang).toEqual([{ lang: 'en-GB', href: 'https://example.com/en' }]));

  it('counts nav links towards internal-link discovery', () => {
    // AI crawlers discover pages only through raw-HTML links, nav included.
    expect(facts.links.sameOriginCount).toBe(2);
    expect(facts.links.externalCount).toBe(1);
  });

  it('ignores anchors, mailto and javascript hrefs', () => expect(facts.links.total).toBe(3));

  it('flags an invalid JSON-LD block without discarding the valid one', () => {
    expect(facts.jsonld).toHaveLength(2);
    expect(facts.jsonld.filter(block => block.valid)).toHaveLength(1);
    expect(facts.jsonld[0].types).toEqual(['Article']);
  });

  it('counts images missing alt text', () => expect(facts.images).toEqual({ total: 2, missingAlt: 1 }));

  it('detects mixed content on an https page', () => {
    expect(facts.mixedContent).toEqual(['http://insecure.example.com/a.css']);
  });

  it('excludes nav from the word count', () => {
    expect(facts.text).toBe('Heading Body copy here. internal external anchor mail');
  });
});

describe('canonicalState', () => {
  const page = 'https://example.com/a';
  it('self', () => expect(canonicalState('https://example.com/a', page)).toBe('self'));
  it('other on the same host', () => expect(canonicalState('https://example.com/b', page)).toBe('other'));
  it('cross-domain', () => expect(canonicalState('https://other.com/a', page)).toBe('cross-domain'));
  it('subdomain is other, not cross-domain', () => expect(canonicalState('https://www.example.com/a', page)).toBe('other'));
  it('missing', () => expect(canonicalState(null, page)).toBe('missing'));
  it('malformed', () => expect(canonicalState('http://[bad', page)).toBe('malformed'));
});

describe('hasNoindex', () => {
  it('reads the meta tag', () => expect(hasNoindex('noindex, nofollow', null)).toBe(true));
  it('reads the X-Robots-Tag header', () => expect(hasNoindex(null, 'noarchive, noindex')).toBe(true));
  it('does not fire on noarchive alone', () => expect(hasNoindex('noarchive', null)).toBe(false));
  it('does not fire on nothing', () => expect(hasNoindex(null, null)).toBe(false));
});

describe('normalizeWhitespace', () => {
  it('collapses every run of whitespace', () => {
    expect(normalizeWhitespace('  a \n\t b  ')).toBe('a b');
  });
});
