# WORK.md — build plan and task checklist

> Execution order for the whole project. Work top to bottom. Each phase ends in a
> state that runs and can be demonstrated. Never leave a phase half-done to start
> the next one.

---

## Ground rules

1. **Every phase ships something runnable.** Phase 1 ends with a working CLI, not with "the engine is written but nothing calls it."
2. **Tests before the next phase.** Each phase lists its required tests. They must pass before moving on.
3. **No placeholder data anywhere.** If a value isn't computed yet, the UI shows an empty state — never a fake number. A mocked metric that survives into production is worse than a missing one.
4. **Commit per task**, not per phase.
5. When a doc and the code disagree, **update the doc in the same commit**. `docs/` is the contract.

---

## Phase 0 — Scaffold

**Goal:** `npm start` boots, serves a page, connects to a DB.

- [ ] `npm init`, set `"type": "module"`, Node 20+ engine field
- [ ] Install: `express`, `better-sqlite3`, `playwright`, `undici`, `cheerio`, `fast-xml-parser`, `p-queue`, `diff`, `commander` (see CLAUDE.md — `robots-parser` was removed, its group selection is wrong)
- [ ] Dev deps: `vitest`, `supertest`
- [ ] `npx playwright install chromium`
- [ ] `config.default.json` per SYSTEM.md §10; loader merging `config.json` over it
- [ ] `src/util/logger.js` — levelled, timestamped, colourised
- [ ] `src/db/index.js` — connection + pragmas per DATA-MODEL.md §1
- [ ] `src/db/migrate.js` — all tables, idempotent, `meta.schema_version`
- [ ] `src/server/index.js` — express, static `public/`, `GET /api/health`
- [ ] `public/index.html` + `tokens.css` — dark shell renders
- [ ] `.gitignore`: `node_modules`, `data/`, `config.json`

**Done when:** `npm start` → `localhost:7788` shows the dark shell, `/api/health` returns ok, `data/rillex.db` exists with every table.

**Tests:** migrate runs twice without error; health returns 200.

---

## Phase 1 — Core engine (no rendering)

**Goal:** `node src/cli.js scan --urls urls.txt` produces real scores in the DB.

### 1a — URL and robots foundations
- [ ] `src/util/url.js` — `normalize()`, `registrableDomain()`, `isSameOrigin()`, `isThirdParty()`
- [ ] `src/util/hash.js` — `bodyHash(text)`, whitespace-normalised sha256
- [ ] `src/util/text.js` — `readableText(html)` stripping script/style/nav/footer; `wordCount()`
- [ ] `src/engine/robots.js` — fetch, cache per domain, `isAllowed(url, token)`, `matchedRule(url, token)`, `crawlDelay(token)`
- [ ] `src/engine/sitemap.js` — discover from robots + well-known paths, recurse indexes (depth 3), handle `.gz`, cap 50k

### 1b — Bot registry
- [ ] `src/bots/profiles.json` — all 38 profiles exactly per BOTS.md (15 search · 17 AI · 5 social · 1 control)
- [ ] `src/bots/registry.js` — load, substitute `{CHROME}`, validate (unique keys, required fields), throw loudly on violation
- [ ] Seed the `bots` table on first migration

### 1c — Fetching
- [ ] `src/engine/rateLimiter.js` — per-domain token bucket, honours `Retry-After` and robots `crawl-delay`
- [ ] `src/engine/rawFetch.js` — undici, manual redirect walk (max 5), timeout, body cap, returns `{ status, headers, body, redirectChain, ttfbMs }`
- [ ] `src/engine/extract.js` — cheerio → `{ title, metaRobots, metaDescription, canonical, hreflang[], headings, jsonld[], links[], images[], text, wordCount }`

### 1d — Probing and scoring
- [ ] `src/engine/botProbe.js` — per-bot robots verdict + fetch + baseline comparison + `outcome` assignment (precedence per DATA-MODEL.md)
- [ ] Challenge-page and soft-404 signature detection
- [ ] `src/checks/` — every check from SCORING.md §3 that does not need rendering
- [ ] `src/scoring/weights.json`, `problems.json`, `scorer.js` — pure, deterministic
- [ ] Hard-fail override

### 1e — Orchestration and CLI
- [ ] `src/engine/orchestrator.js` — p-queue, stage sequencing, retries, per-URL transaction checkpoint, resume support
- [ ] `src/db/queries/` — one module per entity, prepared statements, batched transactions
- [ ] `src/cli.js` — `scan --urls <file> --mode quick --out report.json`, progress to stderr

**Done when:** a 50-URL quick scan completes, every URL has a score, `problems` rows are populated, and killing the process mid-scan then re-running resumes without duplicates.

**Tests:**
- robots.txt matcher fixtures: wildcard, longest-token precedence, `Allow` overriding `Disallow`, malformed lines ignored
- URL normalisation table (30+ cases including tracking-param stripping)
- Scorer determinism: 100 runs over a fixture → byte-identical output
- Weights sum to 100; each category's check points sum to its weight
- Hard-fail override caps at 20 and preserves `raw_score`

---

## Phase 2 — Render layer

**Goal:** the parity number that makes this tool worth building.

- [ ] `src/engine/browserPool.js` — one browser, N contexts, recycle every 25 pages, replace on crash
- [ ] `src/engine/render.js` — `page.route` interception logging every request; console and pageerror capture; redirect chain; `networkidle` with `domcontentloaded` fallback + `RENDER_TIMEOUT` flag; optional screenshot
- [ ] `src/engine/parity.js` — raw vs rendered diff, `parityPct`, verdict `ssr|hybrid|csr-only`
- [ ] `src/engine/resourceAudit.js` — dedupe resources scan-wide, robots-test each against `Googlebot`, fetch-test, first-party vs third-party weighting
- [ ] Render-dependent checks: `resource.cssReachable`, `resource.jsReachable`, `render.noFatalError`, `render.completed`, `content.parity`, `content.mainInRaw`
- [ ] Propagate `contentBlind` to every `rendersJS: false` bot
- [ ] Add `standard` and `deep` modes with the stratified sampling rule

**Done when:** a known CSR page (any default Create-React-App build) reports `parityPct < 10`, verdict `csr-only`, `JS_ONLY_CONTENT`, and every AI bot marked `blind`. A known SSR page reports `parityPct > 90`.

**Tests:**
- Fixture server (`test/fixtures/`) serving: pure SSR page, pure CSR page, hybrid page, page with a robots-blocked stylesheet, page that throws a JS error, page with a 3-hop redirect
- Assert exact parity and blocked-resource counts for each
- Browser pool: 100 sequential renders without a memory ceiling breach; forced crash is recovered

---

## Phase 3 — Multi-bot depth

- [ ] Full 38-bot sweep with per-domain rate limiting across the whole set
- [ ] `robots-only` probe mode for `google-extended` and `applebot-extended`
- [ ] Cloaking detection: body-hash + length-delta against `chrome-baseline`
- [ ] WAF / challenge / rate-limit classification per bot tier
- [ ] Cross-URL second pass: duplicate titles, duplicate H1s, orphan detection
- [ ] Scan-level rollup (`summary_json`) per SCORING.md §7, with the `ok + blocked + blind + divergent + error === probedCount` invariant asserted (`skipped` excluded)

**Done when:** the bot matrix is populated and the invariant holds for every bot on a 200-URL scan.

**Tests:** fixture that serves different HTML to `GPTBot` → `CLOAKING_SUSPECT` fires; fixture returning 403 to AI UAs → `WAF_BLOCK_AI` fires; invariant assertion.

---

## Phase 4 — Server and dashboard

### 4a — API
- [ ] Every endpoint in API.md §3–§6, §10
- [ ] `src/server/sse.js` — broker, per-scan channels, `Last-Event-ID` replay from `scan_events`, 500ms progress throttle, 15s keep-alive
- [ ] Validation middleware; the error envelope; `127.0.0.1`-only bind

### 4b — Frontend foundation
- [ ] `css/tokens.css`, `base.css`, `components.css` per DESIGN.md §2–§6
- [ ] Vendor Inter + JetBrains Mono woff2 locally; vendor `chart.umd.js`
- [ ] `js/router.js`, `api.js`, `store.js`, `sse.js`
- [ ] `escapeHtml` helper — and a lint rule or code-review checklist item that no crawled string reaches `innerHTML` unescaped
- [ ] Components: table (virtualised >200 rows), drawer, badge, score chip, bot pill, metric card, progress, toast, chart wrapper, matrix bars, parity bar

### 4c — Screens
- [ ] S2 New scan — all four URL input tabs, live validation, mode cards with computed ETA, bot selector, ownership gate
- [ ] S3 Live progress — SSE-driven, opacity-only row animation, event log panel, pause/resume/cancel
- [ ] S1 Dashboard — metric row, distribution chart, top problems, bot matrix, worst 20
- [ ] S4 URL explorer — filters, sort, virtualisation, selection, bulk actions
- [ ] S5 URL detail drawer — all sections, collapsible with persisted state
- [ ] S6 Bot matrix — summary and grid modes
- [ ] S7 Problems
- [ ] S10 Settings — bots, weights with live sum validation, engine, capture, safety
- [ ] S11 Action plan — prioritised tasks with fix steps, verify command and per-scan completion ticks
- [ ] S12 Site structure — folder drill-down, plus orphan / depth / duplicate / broken-link / link-score reports

**Done when:** a 1000-URL standard scan can be configured, started, watched live, and fully explored without touching the CLI.

**Tests:** API contract tests via supertest for every endpoint; SSE reconnect replays missed events; virtualised table renders 1000 rows and scrolls at 60fps; a URL whose `<title>` is `<img src=x onerror=alert(1)>` renders as literal text.

---

## Phase 5 — Reporting

- [ ] `report/csv.js` — streamed, exact column list from API.md §8
- [ ] `report/json.js` — full dump plus NDJSON mode
- [ ] `report/html.js` — single self-contained file, inlined CSS + Chart.js + JSON data island, opens offline
- [ ] `export.bots.csv` — the wide url × bot matrix
- [ ] S8 Reports screen, scan history, two-scan comparison
- [ ] `POST /api/scans/:id/rescore`
- [ ] Scan delete with artefact cleanup + `VACUUM`

**Done when:** the standalone HTML report opens from the filesystem with the network disabled and every chart renders.

**Tests:** CSV row count equals URL count; HTML report contains zero external `src`/`href` to a network origin.

---

## Phase 6 — PageSpeed enrichment (optional, off by default)

- [ ] `src/apis/psi.js` — keyless PSI call, aggressive caching, graceful degradation on 429
- [ ] Store LCP / CLS / INP on `url_results`; surface in the drawer's Technical section
- [ ] **Do not** wire PSI into the score. It measures user experience, not crawlability, and mixing them makes the score harder to reason about.
- [ ] Settings toggle, default off; a clear note that this is the one feature that touches an external service

---

## Phase 7 — Log analyzer

- [ ] `src/logs/parser.js` — combined + common log formats, gzip, streamed for large files
- [ ] `src/logs/verify.js` — reverse DNS + forward-confirm; IP-range files cached to `data/ipranges/` with 30-day TTL; missing data → `unverified`, never `spoofed`
- [ ] `src/logs/analyzer.js` — per-bot hit counts, verified vs spoofed, status mix, crawl timeline, crawl-budget distribution
- [ ] `log_analysis` / `log_hits` tables
- [ ] API endpoints per API.md §11
- [ ] S9 Log analyzer screen
- [ ] **`GET /logs/:id/never-crawled?scanId=` — build this one carefully.** It joins simulated coverage against real crawler behaviour and produces the single most actionable output in the system.

---

## Phase 8 — Hardening

- [ ] Concurrency stress: 5000 URLs, monitor RSS, confirm contexts recycle
- [ ] Kill -9 mid-scan → clean resume, zero duplicate rows
- [ ] Disk-full simulation → pause + banner + resume
- [ ] Malformed input suite: no robots.txt, 10MB robots.txt, redirect loop, 50MB HTML page, invalid UTF-8, page with 10,000 links
- [ ] Rate-limit verification: assert never exceeding `perDomainRps` against a counting fixture server

  **What the test actually asserts.** The limiter guarantees *issuance*: no more
  than `perDomainRps` requests are released in any sliding second, enforced by
  re-checking the window after every sleep rather than by reserving future slots
  (with many callers waiting, Node coalesces their timers and two sleeps wake in
  the same tick). Arrival timing is the transport's: on loopback, undici can
  deliver two requests inside the same millisecond, so the arrival assertion
  allows a single-request tolerance while the sustained rate must still hold.
  Asserting a hard arrival bound would be asserting something this process does
  not control.
- [ ] Accessibility pass: keyboard-only walkthrough of every screen, focus-trap check, contrast audit
- [ ] `README.md` quick start verified on a clean machine
- [ ] Performance targets confirmed

---

## Bugs found during hardening

Recorded because each one was silent — the product looked correct while giving a
wrong answer. Every fix carries a regression test unless noted.

### Engine and scoring

| Bug | Effect | Fix |
|---|---|---|
| `rendersJs` vs `rendersJS` — the bots table and the registry disagreed on casing | **No AI bot was ever marked blind.** The product's core signal silently returned nothing | Single accessor that reads either spelling |
| Hard-fail only covered `status >= 400` | A hostname that does not resolve scored **53 / "needs-work"** | Fourth hard-fail condition for a null status; `blockReason` names the error |
| `mailto:a@b.com` normalised to `https://b.com/` | The URL parser reads `mailto` as a username — mail links became crawl targets | Reject any non-http scheme by name; a colon before digits is still a port |
| Stage-0 memoised a "done" flag | Five of six concurrent URLs proceeded before sitemap discovery finished and were all reported `NOT_IN_SITEMAP` | Memoise the in-flight promise |
| Soft-404 word-count signal applied to raw HTML | Every client-rendered page was labelled a soft 404 in quick mode | Signal only applies when a render happened; link count taken after chrome stripping |
| Rate limiter reserved future slots | Node coalesces waiting timers, so two requests left together and a sliding second held `rps + 1` | Enforce at issuance, re-checking the window after each sleep |
| Cancel recorded aborted probes | In-flight URLs were checkpointed with "every bot errored" and a depressed score | Discard partial results; `skipRemaining` marks them `skipped`, outside `probedCount` |
| Cancelled scans skipped the rollup | `summary_json` stayed null, so the dashboard showed nothing for work that was done | Finalise on cancel whenever any URL completed |
| Final `scan:progress` lost to the throttle | The UI sat at "999 / 1000" after finishing | Forced emit after the queue drains |
| `limiter.acquire` threw out of `rawFetch` | Broke the "never throws across the module boundary" contract when a scan was cancelled | Moved inside the try |
| Diff endpoint returned only changed hunks | The "rendered DOM" pane was blank whenever raw and rendered agreed | Added `parts` with the full segmented text |
| Cloaking compared body length regardless of status | A bot refused with 403 receives a short error page — ~100% shorter than the baseline — so **every WAF block was also reported as a critical spam-policy violation**. On one real page this accused the site on 14 bots at once | Cloaking is only evaluated when both the bot and the baseline returned 2xx |
| `ROBOTS_DISALLOW` evidence used the page-level Googlebot rule | The problem listed GPTBot and ClaudeBot as blocked while showing `"matchedRule": "Allow: /"` as the reason | Report the rule that blocked the listed bots; keep the Googlebot rule only when Googlebot itself is blocked |
| `reachabilityCheck` only fell back to GET on 405/501 | Next.js `/_next/image` answers **400 to HEAD and 200 to GET**, so fetchable images were reported as unreachable for Googlebot — a critical finding against a site with no such problem | Fall back to GET on any HEAD status ≥ 400; crawlers use GET anyway |

### Frontend

| Bug | Effect | Fix |
|---|---|---|
| Async screens orphaned on fast navigation | Navigating away mid-mount left the screen alive — **its EventSource stayed open for the life of the page** | Render token; a superseded screen is destroyed, never mounted |
| `paint()` read `scrollTop` after clearing the body | Clearing collapses the container, the browser clamps scroll to 0 — the table snapped to the top on every scroll | Read the offset first |
| Explorer paged at 200, table virtualises *above* 200 | Virtualisation never engaged at all | Page size raised to 1000 |
| Spacer rows were empty `<tr>` | Browsers collapse them, so the scroll height was wrong | Height moved onto a real cell |
| Live progress backfilled history over the live stream | Rows appeared twice — 106 rows for 74 completed URLs | Dedupe by URL id, which also covers SSE replay |
| SSE error handler closed the shared `source` | After a reconnect it closed the wrong instance, leaving the real one open | Each handler closes over its own instance |
| Diff opened on top of the URL drawer | Two dialogs, two backdrops, two focus traps | Parent closes first |
| Drawer focus deferred to `requestAnimationFrame` | A throttled tab left focus outside the dialog, breaking the trap | Focus moves synchronously |
| Sort headers re-registered listeners on every reload | The disposer list grew unbounded | Delegated to the header row |
| `el()` accepted an `html:` option | An unused innerHTML escape hatch in a codebase that renders hostile strings | Removed |
| `j` / `k` / `Enter` row navigation | Specified in DESIGN.md §9, never implemented | Implemented, including scrolling a row outside the virtual window into view |

---

## Test suite as built

`npm test` — 23 files, 617 tests, no network access and no live external site.

| File | Covers |
|---|---|
| `robotsTxt.test.js` | wildcard, longest-token-wins, family fallback, `Allow` over `Disallow`, `$`/`*` patterns, malformed lines, missing file, crawl-delay |
| `url.test.js` | the 33-row normalisation table, idempotence, scheme rejection, eTLD+1, dedupe, 1000-line budget |
| `text.test.js` | block-boundary whitespace, chrome stripping, CJK counting, extraction, canonical states |
| `scorer.test.js` | determinism over 100 runs, weight sums, hard-fail, quick-mode applicability, third-party weighting, problem ordering |
| `registry.test.js` | 15/17/5/1 tiers, `{CHROME}` substitution, AI tier renders no JS, sortOrder bands, validation failures |
| `rateLimiter.test.js` | `Retry-After`, crawl-delay, per-domain isolation, the counting-server cap |
| `engine.test.js` | end-to-end quick scan: robots, sitemap, redirects, WAF, challenge, soft-404, noindex, matrix invariant |
| `render.test.js` | parity verdicts, blind-vs-blocked separation, blocked CSS with its rule, JS errors, cloaking, 38-bot sweep |
| `api.test.js` | every endpoint's contract, error envelope, validation rejections |
| `report.test.js` | CSV row counts and formula-injection guard, HTML report with zero external references, JSON island escaping |
| `logs.test.js` | log formats, gzip, bot identification, CIDR matching, never-crawled join |
| `resume.test.js` | `SIGKILL` mid-scan → resume with zero duplicates and zero lost URLs |
| `lifecycle.test.js` | pause bounded by concurrency then stopped; cancel records no fabricated errors and still summarises |
| `botProbe.test.js` | outcome precedence; cloaking never fires on a refused or errored response; blind is never collapsed into blocked |
| `actionPlan.test.js` | every emitted code has complete copy; task ordering; score-gain maths; Markdown and CSV shape |
| `siteGraph.test.js` | depth BFS and PageRank maths; inbound counts; orphan detection; site findings; spider mode discovers and crawls |
| `siteStructure.test.js` | folder-vs-page classification, per-folder aggregation, drill-down totals matching the folder row, worst-first ordering, the structural reports, and the three endpoints |
| `logFindings.test.js` | the score and verdict bands; each check against a log built to trip it; a healthy log reporting nothing; the spoofing copy naming no specific company; every finding carrying plain words, steps and a client line; jargon kept out of the first sentence |
| `urlLibrary.test.js` | folder derivation; deduplication across scans; folder ordering; plain-text output with nothing to strip; truncation reported rather than hidden; the four endpoints |
| `auth.test.js` | scrypt hashing; session lifecycle; CSRF enforcement; lockout counting across the SQLite/JS date boundary; identical answers for a wrong password and an unknown user; the non-loopback startup interlock |
| `telegram.test.js` | the API client against a stubbed fetch; token redaction inside URLs; HTML escaping; the chat allowlist; summary and document formatting; token never leaving through any endpoint; config isolation |
| `checks.test.js` | every advisory family; complete copy for all 139 codes; the failed-fetch gate; signal extraction against real HTML; Flesch and MinHash maths |

---

## Performance targets

| Scenario | Target |
|---|---|
| 1000 URLs, quick | < 5 min |
| 1000 URLs, standard | < 25 min |
| 1000 URLs, deep | < 55 min |
| Peak RSS, 6 contexts | < 3.5 GB |
| URL explorer, 1000 rows, filter+sort | < 120ms |
| Dashboard first paint after scan | < 400ms |
| SSE event → row appears | < 200ms |

---

## Definition of done, per task

- Code written and manually exercised
- Tests written and green
- Any doc it contradicts updated in the same commit
- No `TODO`, no commented-out block, no `console.log` outside `logger.js`
- No hardcoded value that belongs in `config.default.json`
- Error paths handled — never a bare `catch {}`

---

## Build order rationale

Engine before UI, deliberately. A dashboard over an engine that produces wrong
numbers is a liability: it makes wrong answers look authoritative. The CLI in
phase 1 exists so the scoring can be validated against real sites before a single
pixel of chrome is written.

Rendering lands in phase 2 rather than phase 1 because everything in phase 1 is
verifiable with static fixtures and runs in milliseconds. Debugging a scorer
through a 5-second Playwright render is a painful way to spend a week.
