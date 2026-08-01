# CLAUDE.md — repo rules

Rules for any AI agent or developer writing code in this repository.
Start from `GRAND-PROMPT.md`. Specs live in `docs/`. This file is the *how*.

---

## Stack

Node.js 20+, ESM (`"type": "module"`). No TypeScript, no transpiler, no bundler.
Frontend is plain ES modules and plain CSS served directly from `public/`.

**Dependencies — this is the complete list. Do not add to it without asking.**

```
express          HTTP server
better-sqlite3   synchronous SQLite
playwright       Chromium rendering
undici           raw HTTP
cheerio          HTML parsing
fast-xml-parser  sitemaps
p-queue          concurrency
diff             raw vs rendered text
commander        CLI
vitest           tests (dev)
supertest        API tests (dev)
```

No lodash, no axios, no dayjs, no framework. Node 20 has `fetch`, `structuredClone`,
`Intl`, and native test-friendly APIs. Use them.

**Removed: `robots-parser`.** It selects rule groups by case-insensitive *exact*
token equality, so `Googlebot-Image` does not fall back to a `Googlebot` group
and the token `Yandex` misses a `User-agent: YandexBot` group — both contradict
`BOTS.md` §6.5 and §6.6, and both produce confident, wrong "your page is blocked"
claims. `src/engine/robotsTxt.js` implements the matcher instead: pure, no I/O,
29 fixture tests. Chart.js is *vendored* at `public/vendor/chart.umd.js` rather
than installed, so it is not in this list either.

---

## Code style

- 2-space indent, semicolons, single quotes, trailing commas in multiline
- `const` by default, `let` when reassigned, never `var`
- Named exports; default export only for a module's single primary function
- `async/await`, never raw `.then()` chains
- Descriptive names: `blockedStylesheetCount`, not `bsc` or `count2`
- Functions do one thing. Over ~50 lines, split it.
- Files under ~300 lines. Over that, the module is doing too much.

**Comments explain *why*, never *what*.**

```js
// Bad
// increment the counter
count++;

// Good
// Third-party resources get 0.3 weight — the site owner usually can't fix a
// CDN's robots.txt, and Googlebot tolerates missing third-party assets.
weight = isThirdParty ? 0.3 : 1.0;
```

No commented-out code. Git remembers.

---

## Errors

Every async boundary handles its errors. Never a bare `catch {}`.

```js
try {
  result = await fetchUrl(url);
} catch (err) {
  logger.warn({ url, err: err.message }, 'raw fetch failed');
  return { status: null, error: classifyError(err), body: null };
}
```

Return a shaped error result rather than throwing across module boundaries.
The orchestrator must be able to score a failed URL, not just drop it.

`classifyError` maps a raw exception to a stable code: `DNS_FAIL`, `TLS_ERROR`,
`TIMEOUT`, `CONNECTION_REFUSED`, `TOO_LARGE`, `INVALID_URL`. UI copy and problem
rows key off these codes, never off exception messages.

---

## Logging

Only `src/util/logger.js`. Never a bare `console.log` — one stray log inside a
1000-URL loop produces 38,000 lines and hides real output.

```js
logger.debug({ url, stage }, 'starting render');
logger.info({ scanId, done, total }, 'progress');
logger.warn({ url, blocked }, 'resources blocked');
logger.error({ url, err }, 'render failed');
```

Structured object first, message second. Levels: `debug` off by default,
`info` for scan lifecycle, `warn` for recoverable findings, `error` for failures.

---

## Database

- Prepared statements, always. Never string-concatenated SQL.
- Multi-row writes go inside `db.transaction()`. No exceptions.
- Migrations idempotent (`IF NOT EXISTS`), and safe to run on every boot.
- Never store large blobs — HTML and screenshots go to the filesystem, paths go to the DB.
- Every query used in a UI hot path must have a covering index. If you add a query, check.

```js
// Correct
const insert = db.prepare('INSERT INTO bot_results (...) VALUES (@a, @b)');
const insertMany = db.transaction(rows => { for (const r of rows) insert.run(r); });
insertMany(rows);
```

---

## Testing

`vitest`. Tests live next to the code or in `test/`.

**Must be tested:**

- `src/scoring/scorer.js` — determinism (100 identical runs), weight sums, hard-fail override
- `src/engine/robots.js` — wildcards, longest-token-wins, `Allow` overriding `Disallow`, malformed lines ignored, missing robots.txt = allow all
- `src/util/url.js` — normalisation table, 30+ cases
- `src/engine/parity.js` — SSR / hybrid / CSR fixtures with exact expected numbers
- Every API endpoint — contract test via supertest
- Bot matrix invariant — `ok + blocked + blind + divergent + error === probedCount` (`skipped` excluded)

**Never test against live external sites.** `test/fixtures/` runs a local server
serving deterministic pages: pure SSR, pure CSR, hybrid, robots-blocked
stylesheet, JS error, 3-hop redirect, soft-404, UA-conditional content (cloaking),
403-to-AI-bots.

---

## Frontend

- No framework. Components are factory functions returning `{ el, update, destroy }`.
- `destroy()` removes every listener and closes every `EventSource`. Navigating between screens 50 times must not leak.
- No CDN. Fonts and Chart.js are vendored in `public/`.
- CSS variables only for colour — never a hardcoded hex outside `tokens.css`, except in the Chart.js token object (canvas can't read CSS vars) which must mirror `tokens.css` exactly.
- Tables above 200 rows are virtualised.
- Animate only `opacity`, `transform`, `background-color`, `border-color`.

### The escaping rule

```js
// NEVER
el.innerHTML = `<td>${result.title}</td>`;

// ALWAYS
el.innerHTML = `<td>${esc(result.title)}</td>`;
// or
td.textContent = result.title;
```

Page titles, URLs, meta descriptions, headers, and error strings all come from
crawled sites. They are hostile input. A tool that renders `<img src=x
onerror=...>` from a scanned page has a live XSS hole. Check every template
literal that touches crawl data.

---

## Configuration

Every tunable lives in `config.default.json`. No magic numbers in code.

```js
// Bad
if (wordCount < 250) problems.push('THIN_CONTENT');

// Good
if (wordCount < config.scoring.thinContentWords) problems.push('THIN_CONTENT');
```

`config.json` overrides the defaults and is gitignored. The loader deep-merges.

---

## Crawling ethics — enforced in code, not just docs

- `perDomainRps` is a hard cap, clamped to 1–50 at the config layer. Reject higher.
- Honour `Retry-After` and robots `crawl-delay` even when they exceed the configured rate.
- The ownership acknowledgement is a server-side check on `POST /api/scans`, not just a UI checkbox.
- Offer a transparent-UA mode: `RillexBotVision/1.0 (+site.com/bot)`.

This tool can fire 38,000 requests at one host. Every guardrail is load-bearing.

---

## Bot registry

- `key` is immutable. Retire with `enabled: false`. Never rename or delete.
- Never hardcode a Chrome version — use the `{CHROME}` placeholder, substituted at load from config.
- robots.txt token matching is case-insensitive substring, never exact equality.
- Adding a bot means: a `profiles.json` entry, a row in `docs/BOTS.md`, and a migration that seeds it into the `bots` table.

---

## Definition of done

- [ ] Manually exercised against a real URL
- [ ] Tests written and green
- [ ] Any contradicted doc updated in the same commit
- [ ] No `TODO`, no commented-out code, no stray `console.log`
- [ ] No hardcoded value belonging in config
- [ ] Every error path recovers or records — no bare catch
- [ ] Crawl data reaching the DOM is escaped

---

## Things that will break this project

Listed explicitly because each has a tempting shortcut:

1. **A browser per URL.** Looks simpler, exhausts memory at ~50 URLs.
2. **Unbatched inserts.** Looks fine at 10 URLs, makes 1000 URLs unusable.
3. **Building the UI before validating the scorer.** Makes wrong numbers look authoritative.
4. **Skipping the robots.txt precedence tests.** Produces confident, wrong "your page is blocked" claims.
5. **Counting nav and footer text as content.** Makes every CSR page look fine and destroys the core feature.
6. **Unescaped `innerHTML`.** A live XSS hole in a tool built to display hostile strings.
7. **Placeholder data that survives into a screenshot.** Destroys trust permanently.
