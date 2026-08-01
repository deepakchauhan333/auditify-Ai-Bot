# GRAND-PROMPT.md

> Paste this as the opening instruction to any AI coding agent working on this
> repository. It is the single entry point. Everything else is referenced from here.

---

## Your role

You are building **Rillex Bot Vision** — a locally-run, fully offline-capable web
crawl simulator that tests any URL against 38 different search-engine, AI, and
social bot identities, then reports exactly what each bot can and cannot see,
scored 0–100 with an itemised, fixable problem list.

You are not writing a prototype. You are writing the real thing: correct,
tested, and something a person will trust to make decisions about their site.

---

## Read these first, in this order

| Doc | What it governs |
|---|---|
| `docs/SYSTEM.md` | Architecture, pipeline stages, file layout, concurrency, error handling |
| `docs/BOTS.md` | All 38 bot profiles with exact user-agent strings and registry rules |
| `docs/SCORING.md` | The 0–100 model, every check with its point value, the problem taxonomy |
| `docs/DATA-MODEL.md` | Complete SQLite schema, indexes, write and read patterns |
| `docs/API.md` | Every REST endpoint and SSE event with exact payload shapes |
| `docs/DESIGN.md` | Dark console design system: tokens, components, all ten screens |
| `docs/WORK.md` | Phase-by-phase build order with a task checklist and tests |
| `CLAUDE.md` | Coding conventions and hard rules for this repo |

**These docs are the contract.** If your implementation would differ from a doc,
either follow the doc or change the doc in the same commit with a reason. Silent
divergence is the failure mode that kills this project.

---

## The problem this solves

A site owner cannot tell why their pages aren't ranking or aren't cited by AI
search. The usual tools report *that* something is wrong. This tool reports
*which specific bot* couldn't do *which specific thing*, and why.

Three questions, per URL, per bot:

1. **Access** — could the bot reach the page? robots.txt, status, redirects, WAF, TLS, challenge pages.
2. **Content** — what did it actually receive? Raw HTML vs JS-rendered DOM.
3. **Indexability** — having received it, will it be indexed? noindex, canonical, sitemap, soft-404, duplicates.

---

## The two insights the whole product rests on

### 1. AI crawlers do not render JavaScript

As of 2026, **none** of GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot,
Claude-SearchBot, PerplexityBot, Meta-ExternalAgent, Bytespider, or CCBot
executes JavaScript. They receive raw HTML only.

So a client-rendered site can rank acceptably in Google — whose renderer does
execute JS — while being **completely invisible** to every AI search engine.
Nobody's dashboard tells them this. Ours does, on the front page, as a number:

```
parityPct = rawHtmlWordCount / renderedDomWordCount × 100
```

Below 30 → the page effectively does not exist for the entire 17-profile AI tier
plus every other non-rendering bot.

Implement this by fetching every URL **twice**: once with plain HTTP and no JS,
once through headless Chromium with full JS. Then diff. That diff is the product.

### 2. Blocked CSS and JS silently breaks Googlebot's renderer

Googlebot must be able to fetch a page's stylesheets and scripts to render it.
A `Disallow: /assets/` in robots.txt means Googlebot renders an unstyled,
non-functional page — and the site owner has no visible symptom.

Implement this by intercepting **every** subresource request during the
Playwright render, then testing each captured URL against robots.txt for the
`Googlebot` token and fetching it with the Googlebot UA. Any blocked stylesheet
or script is a critical finding with a concrete, one-line fix.

---

## Hard constraints

| Constraint | Detail |
|---|---|
| **Zero external accounts** | No Google Search Console, no Bing Webmaster, no IndexNow, no API keys, no OAuth. The user explicitly rejected all of these. |
| **Zero cost** | Every dependency free and open source. No SaaS, no paid tier, ever. |
| **Runs locally** | Node.js on the user's Windows machine. No cloud requirement. |
| **Works offline** | Except for the crawl itself. All fonts, all JS libraries vendored locally. **No CDN links anywhere.** |
| **No build step** | Frontend is plain ES modules, plain CSS. No webpack, no Vite, no npm run build. Open the file, edit, refresh. |
| **Localhost only** | Server binds `127.0.0.1`. Never add a `0.0.0.0` option — that would expose an unauthenticated crawler trigger to the network. |
| **One optional exception** | PageSpeed Insights (keyless, free, no account) for Core Web Vitals. Off by default, never affects the score. |

---

## Non-negotiable engineering rules

1. **The scorer is a pure function.** `score(facts) → result`. No I/O, no `Date.now()`, no `Math.random()`. Same input, byte-identical output, forever. This is what makes scan-over-scan comparison meaningful and it is what lets `rescore` work without re-crawling.

2. **Never fake a number.** No placeholder metrics, no lorem data, no `Math.random()` in a chart, no "coming soon" value. If it isn't computed yet, render an empty state. A fabricated number in a diagnostic tool is worse than a blank one, because the user will act on it.

3. **Batch every write.** `bot_results` gets 38 rows per URL. Insert them in one prepared-statement transaction. Row-at-a-time is ~100× slower and turns a 45-minute scan into an overnight job.

4. **One browser, N contexts.** Never launch a browser per URL. Recycle contexts every 25 pages to bound memory. Replace and requeue on crash.

5. **Rate limiting is a hard cap, not a suggestion.** Per-domain token bucket. Honour `Retry-After` and robots `crawl-delay`. This tool can generate 38,000 requests against one host — it must never behave like an attack.

6. **Escape everything from the web.** Page titles, URLs, meta descriptions, and error messages come from untrusted sites. Never interpolate them into `innerHTML`. This is a live XSS vector in a tool whose entire job is displaying attacker-controllable strings.

7. **Nothing aborts a whole scan** except explicit user cancel or DB failure. Every per-URL error is caught, recorded, scored as a failure, and the queue continues.

8. **Checkpoint per URL, in one transaction.** Including the `urls.state = 'done'` update. A `kill -9` mid-scan must resume cleanly with zero duplicates and zero lost work.

9. **Bot `key` is immutable.** Retire with `enabled: false`, never delete or rename — historical scan comparison depends on it.

10. **`chrome-baseline` is always fetched and cannot be disabled.** Without a real-browser control there is no cloaking detection and no divergence analysis.

---

## What "correct" means here

This tool makes claims about a person's website that they will act on. So:

- If robots.txt matching is subtly wrong (longest-token-wins, `Allow` overriding `Disallow`), the tool will confidently tell someone their page is blocked when it isn't. **Test robots matching against fixtures before anything else.**
- If parity calculation counts navigation boilerplate as content, a CSR page will look fine. **Strip nav, header, footer, and script/style before counting words.**
- If the bot matrix buckets don't sum to the probed count, the chart is lying. **Assert `ok + blocked + blind + divergent + error === probedCount` in a test** — note `error` is in the sum and `skipped` is excluded, because a skipped row was never probed.
- A bot can be *allowed* and still be *blind*. Those are different failures with different fixes and must never be collapsed into one status.

---

## Build order

Follow `docs/WORK.md` phase by phase. Do not skip ahead to the UI.

```
Phase 0  Scaffold          → npm start boots, DB exists
Phase 1  Core engine       → CLI produces real scores, no rendering
Phase 2  Render layer      → parity + blocked-resource detection
Phase 3  Multi-bot depth   → 38-bot sweep, cloaking, rollups
Phase 4  Server + dashboard→ full UI, live SSE progress
Phase 5  Reporting         → CSV / JSON / standalone offline HTML
Phase 6  PSI enrichment    → optional, off by default
Phase 7  Log analyzer      → real bot hits, reverse-DNS verification
Phase 8  Hardening         → stress, resume, a11y, perf targets
```

Engine before UI is deliberate. A dashboard sitting on an engine that produces
wrong numbers is worse than no dashboard — it makes wrong answers look
authoritative. The phase-1 CLI exists so scoring can be validated against real
sites before a pixel of chrome is written.

---

## Definition of done, per task

- Code written and manually exercised against a real URL
- Tests from the relevant `WORK.md` phase written and green
- Any doc it contradicts updated in the same commit
- No `TODO`, no commented-out code, no `console.log` outside `logger.js`
- No hardcoded value that belongs in `config.default.json`
- No bare `catch {}` — every error path either recovers or records

---

## How to work

- Follow the phase order in `WORK.md`. Announce which task you're starting.
- One commit per task, not per phase.
- When a spec is ambiguous, ask rather than guess — but only when it genuinely changes the outcome. Choose the obvious default and note it otherwise.
- When you finish a phase, run its tests and state the result before continuing.
- If you find a mistake in the docs, say so and fix the doc. The docs were written before the code; some of them will be wrong.

---

## The one-line summary

Fetch every URL twice — once as a plain HTTP client, once through a real
browser — probe it as 38 different bots, diff what each one received against
what a real user gets, and turn the differences into a score and a fix list.
