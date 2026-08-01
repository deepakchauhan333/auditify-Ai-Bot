# SYSTEM.md — Rillex Bot Vision architecture

> Authoritative architecture spec. Every other doc defers to this one for structure.

---

## 1. What this system is

A locally-run, self-contained crawl simulator that answers one question per URL, per bot:

**"Can this specific bot reach, render, and understand this page — and if not, exactly why?"**

It does this by replaying each URL through 38 bot identities, comparing what each one receives against a real-browser baseline, and scoring the result 0–100 with an itemised problem list.

### Explicit non-goals

| Not in scope | Why |
|---|---|
| Google Search Console API | User decision — zero external accounts, zero API keys |
| Bing Webmaster API | Same |
| IndexNow submission | Same |
| Any SaaS / paid service | System must be 100% free and offline-capable |
| Rank tracking | Different product |
| Backlink analysis | Different product |

**One exception:** PageSpeed Insights API (keyless, free, no account) is used for optional Core Web Vitals enrichment. It is off by default and the system works fully without it.

---

## 2. The three questions

Every check in this system maps to exactly one of these. If a proposed check doesn't map, it doesn't belong.

### Q1 — ACCESS: can the bot reach the URL?

```
robots.txt verdict for this bot's token
HTTP status code
redirect chain (length, loops, cross-domain, protocol downgrade)
WAF / Cloudflare 403
rate limit 429
TLS handshake / certificate validity
challenge page detection (Turnstile, hCaptcha, "Just a moment")
TTFB
```

### Q2 — CONTENT: what did the bot actually see?

This is the core differentiator. Two fetches per URL:

```
FETCH A — raw HTTP, no JS execution
          → this is EXACTLY what GPTBot, ClaudeBot, PerplexityBot,
            CCBot and every other AI crawler receives

FETCH B — headless Chromium, full JS execution, networkidle
          → this approximates Googlebot's WRS and Bingbot's Edge renderer
```

Then diff them:

```
raw_word_count      vs  rendered_word_count
raw_link_count      vs  rendered_link_count
raw_h1              vs  rendered_h1
raw_title           vs  rendered_title
raw_jsonld_blocks   vs  rendered_jsonld_blocks

parity_pct = raw_word_count / rendered_word_count * 100
```

`parity_pct < 30` means the page is effectively invisible to every AI crawler and
carries indexing latency risk with Googlebot.

### Q3 — INDEXABILITY: having seen it, will it be indexed?

```
meta robots noindex / nofollow / noarchive
X-Robots-Tag response header
canonical target (self / other / cross-domain / missing)
sitemap membership
soft-404 detection
duplicate title / H1 across the scanned set
thin content threshold
hreflang reciprocity
```

---

## 3. Runtime topology

```
┌──────────────────────────────────────────────────────────────┐
│  Browser — http://localhost:7788                             │
│  Vanilla HTML + CSS + JS. No framework, no build step.       │
│  Chart.js from local vendor/ folder (no CDN, works offline). │
└───────────────┬──────────────────────────────────────────────┘
                │ REST + Server-Sent Events
┌───────────────▼──────────────────────────────────────────────┐
│  Express server  (src/server/)                               │
│  Routes · SSE broker · static file serving                   │
└───────────────┬──────────────────────────────────────────────┘
                │
┌───────────────▼──────────────────────────────────────────────┐
│  Orchestrator  (src/engine/orchestrator.js)                  │
│  p-queue · per-domain token bucket · retry · checkpointing   │
└──┬────────────┬────────────┬────────────┬────────────┬───────┘
   │            │            │            │            │
┌──▼───┐  ┌─────▼─────┐  ┌───▼────┐  ┌────▼─────┐  ┌───▼──────┐
│robots│  │ rawFetch  │  │ render │  │ resource │  │ botProbe │
│ .js  │  │  .js      │  │  .js   │  │ Audit.js │  │  .js     │
└──┬───┘  └─────┬─────┘  └───┬────┘  └────┬─────┘  └───┬──────┘
   │            │            │            │            │
   └────────────┴─────┬──────┴────────────┴────────────┘
                      │
              ┌───────▼────────┐
              │  checks/*.js   │  ~40 pure functions
              │  scorer.js     │  weighted 0-100
              └───────┬────────┘
                      │
              ┌───────▼────────┐
              │  SQLite        │  data/rillex.db
              │ better-sqlite3 │  WAL mode
              └────────────────┘
```

**Browser pool:** one Playwright Chromium instance, N isolated `BrowserContext`s
(default 6). Contexts are recycled every 25 pages to bound memory. Never one
browser per URL — that is the single biggest performance mistake possible here.

---

## 4. Repository layout

```
rillex-bot-vision/
├─ package.json
├─ config.default.json
├─ config.json                  gitignored, user overrides
├─ CLAUDE.md
├─ README.md
├─ GRAND-PROMPT.md
├─ docs/
│  ├─ SYSTEM.md                 this file
│  ├─ BOTS.md
│  ├─ SCORING.md
│  ├─ DATA-MODEL.md
│  ├─ API.md
│  ├─ DESIGN.md
│  └─ WORK.md
├─ data/
│  ├─ rillex.db                 gitignored
│  └─ screenshots/              gitignored
├─ src/
│  ├─ cli.js                    `rillex scan --urls file.txt`
│  ├─ config.js                 loader, deep-merge, clamps, override writer
│  ├─ version.js                app version read from package.json
│  ├─ server/
│  │  ├─ index.js               express bootstrap
│  │  ├─ middleware.js          error envelope, pagination, async wrapper
│  │  ├─ sse.js                 event broker
│  │  └─ routes/
│  │     ├─ index.js            mounts every router
│  │     ├─ scans.js            create · lifecycle · delete · rescore · psi
│  │     ├─ results.js          summary · urls · detail · diff · matrix · problems
│  │     ├─ bots.js
│  │     ├─ export.js
│  │     ├─ compare.js
│  │     ├─ discover.js
│  │     ├─ logs.js
│  │     └─ settings.js
│  ├─ db/
│  │  ├─ index.js               connection, WAL, pragmas
│  │  ├─ migrate.js             idempotent schema creation
│  │  └─ queries/               one file per entity
│  ├─ bots/
│  │  ├─ registry.js            loads + validates profiles
│  │  └─ profiles.json          38 bot definitions — see BOTS.md
│  ├─ engine/
│  │  ├─ orchestrator.js        the job runner
│  │  ├─ runner.js              active-scan registry + event fan-out for SSE
│  │  ├─ scanSetup.js           validate input, resolve bots, create a scan
│  │  ├─ browserPool.js         Playwright lifecycle
│  │  ├─ rateLimiter.js         per-domain sliding-window cap
│  │  ├─ robotsTxt.js           pure robots.txt parser + matcher (no I/O)
│  │  ├─ robots.js              fetch + per-origin cache + fallback-token rules
│  │  ├─ sitemap.js             sitemap.xml / index / gz
│  │  ├─ connection.js          stage 0 — DNS, TLS certificate, ALPN
│  │  ├─ rawFetch.js            stage 2 — plain HTTP
│  │  ├─ render.js              stage 1 — Playwright + request capture
│  │  ├─ resourceAudit.js       stage 4 — CSS/JS reachability
│  │  ├─ botProbe.js            stage 5 — 38-bot access sweep
│  │  ├─ signatures.js          challenge-page and soft-404 detection
│  │  ├─ parity.js              stage 3 — raw vs rendered diff
│  │  ├─ extract.js             shared HTML→facts extractor
│  │  ├─ facts.js               merges stages 1–6 into the scorer's input
│  │  ├─ artifacts.js           HTML/screenshot capture and cleanup
│  │  └─ summary.js             cross-URL second pass + scan rollup
│  ├─ checks/                   one module per category, not per check —
│  │  ├─ index.js               registry: id → fn
│  │  ├─ access.js              a directory per check would be ~25 files of
│  │  ├─ render.js              six lines each; each module is well under the
│  │  ├─ content.js             300-line limit and reads as one table
│  │  ├─ indexSignals.js
│  │  ├─ parity.js
│  │  └─ structure.js
│  ├─ scoring/
│  │  ├─ scorer.js              weighted rollup + hard-fail
│  │  ├─ weights.js             load + validate weights.json
│  │  ├─ problemRules.js        one detector per scored problem code
│  │  ├─ problemDetector.js     runs the detectors, attributes points lost
│  │  ├─ advisories.js          16 further signals that never move the score
│  │  ├─ weights.json
│  │  ├─ problems.json          scored-problem copy — see SCORING.md
│  │  └─ advisories.json        advisory copy
│  ├─ apis/
│  │  └─ psi.js                 phase 6 — optional PageSpeed enrichment
│  ├─ report/
│  │  ├─ payloads.js            detail and summary payload builders
│  │  ├─ actionPlan.js          prioritised fix list, Markdown and CSV
│  │  ├─ pdf.js                 prints the HTML report to PDF via Chromium
│  │  ├─ csv.js
│  │  ├─ json.js
│  │  ├─ jsonIsland.js          safe JSON embedding for the HTML report
│  │  ├─ html.js                standalone offline report
│  │  ├─ report.css             inlined into the export
│  │  └─ reportView.js          inlined into the export
│  ├─ logs/
│  │  ├─ parser.js              phase 7 — combined/common formats, gzip, streamed
│  │  ├─ verify.js              reverse DNS + forward confirm, IP ranges
│  │  └─ analyzer.js            per-bot rollup + never-crawled join
│  └─ util/
│     ├─ url.js                 normalise, dedupe, same-origin
│     ├─ hash.js                body fingerprinting
│     ├─ text.js                readable text extraction
│     ├─ errors.js              classifyError → stable codes
│     └─ logger.js
├─ public/
│  ├─ index.html
│  ├─ css/  tokens.css · base.css · components.css · screens.css
│  ├─ js/   router.js · api.js · sse.js · screens/*.js · components/*.js
│  └─ vendor/ chart.umd.js
└─ test/
   ├─ fixtures/                 static HTML pages for deterministic tests
   └─ *.test.js
```

---

## 5. Scan pipeline — stage by stage

### Stage 0 — Domain prep (once per unique domain)

```
1. GET  https://{domain}/robots.txt
   → parse into per-token rule groups
   → cache in memory for the whole scan
   → record: exists, size, sitemap directives, crawl-delay per token
2. Sitemap discovery
   → robots.txt Sitemap: lines
   → /sitemap.xml, /sitemap_index.xml, /sitemap.xml.gz
   → recurse sitemap indexes, max depth 3, max 50k URLs
   → build Set<normalisedUrl> for membership testing
3. Connection facts
   → DNS resolve time, IP, TLS version, cert issuer + expiry
   → HTTP/2 or HTTP/1.1, compression (br / gzip), server header
```

Failure here is non-fatal. Missing robots.txt = allow all (per spec). Missing
sitemap = the domain gets `NO_SITEMAP`; when a sitemap *is* found, URLs absent
from it get `NOT_IN_SITEMAP`. The two are mutually exclusive — reporting "not in
sitemap" for a site with no sitemap is noise.

**A 5xx on robots.txt is treated as allow-all, not disallow-all.** Google's spec
says a 5xx means "temporarily disallow everything". Applying that here would take
one flaky response and report an entire site as blocked, which is exactly the
confident-and-wrong output this tool exists to avoid. The status is recorded on
the `domains` row and logged at `warn`; scoring proceeds as if robots.txt were
absent.

Stage 0 is memoised on the **in-flight promise**, not a completed flag. With six
URLs starting at once, a flag lets five of them proceed before sitemap discovery
has finished, and all five are then wrongly reported as missing from the sitemap.

### Stage 1 — Baseline render

Playwright Chromium, UA = Googlebot Smartphone, viewport 412×892, mobile emulation on.

```
page.on('request' | 'response' | 'requestfailed')
                              → record EVERY request: url, resourceType,
                                 status, fromCache, size, timing
                                 (events rather than page.route interception:
                                  same data, and route() disables the HTTP cache
                                  and adds a round trip per subresource)
page.on('console')            → capture errors + warnings
page.on('pageerror')          → capture uncaught JS exceptions
page.on('response')           → capture redirect chain

goto(url, { waitUntil: 'networkidle', timeout: 30000 })
await settle(1500)            → let hydration finish

capture:
  finalUrl, status, redirectChain[]
  document.documentElement.outerHTML     → rendered DOM
  readableText(document.body)            → rendered text
  all <a href> same-origin               → rendered links
  h1..h6, title, meta robots, canonical, hreflang
  all <script type="application/ld+json">
  timings: ttfb, domContentLoaded, load, total
  screenshot (optional, config-gated)
  resourceLog[]                          → feeds stage 4
```

Timeout policy: `networkidle` fails on pages with polling/websockets. Fall back to
`domcontentloaded` + 3s settle after one retry, and flag `RENDER_TIMEOUT`.

### Stage 2 — Raw HTML fetch

```
undici request, no redirects followed automatically (manual chain walk, max 5)
UA = Googlebot Smartphone (same as stage 1, so the diff isolates JS, not UA)
Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8
Accept-Encoding: gzip, deflate, br
timeout 15s

capture:
  status, headers (esp. X-Robots-Tag, Content-Type, Cache-Control, CF-Ray)
  raw body (cap 5 MB)
  cheerio parse → title, meta robots, canonical, hreflang, h1..h6,
                  readable text, same-origin links, JSON-LD blocks
  bodyHash = sha256(normalisedText)
```

### Stage 3 — Parity diff

```js
parity = {
  wordRaw, wordRendered,
  parityPct: wordRendered === 0 ? 100 : round(wordRaw / wordRendered * 100),
  linkRaw, linkRendered, linkDelta,
  titleMatch, h1Match,
  jsonldRaw, jsonldRendered,
  verdict: parityPct >= 70 ? 'ssr'
         : parityPct >= 30 ? 'hybrid'
         : 'csr-only'
}
```

`verdict === 'csr-only'` → emit `JS_ONLY_CONTENT`, high severity, and mark every
non-rendering bot as `CONTENT_BLIND` for this URL.

### Stage 4 — Resource accessibility

This is the check that literally answers *"Google mera CSS/JS dekh pa raha hai?"*

```
input: resourceLog[] from stage 1, filtered to type ∈ {stylesheet, script, font, xhr, fetch, image}
dedupe by URL across the whole scan — a shared bundle is tested once

for each unique resource:
  a) robotsVerdict = robots.isAllowed(resourceUrl, 'Googlebot')
  b) if allowed → HEAD (fallback GET) with Googlebot UA → status
  c) blocked = !robotsVerdict || status >= 400

rollup per URL:
  blockedCss, blockedJs, blockedFont, blockedImage
  blockedCss > 0 → CSS_BLOCKED (critical)
  blockedJs  > 0 → JS_BLOCKED  (critical)
```

Cross-origin resources (CDNs, analytics, fonts) are tested against **their own**
robots.txt, not the target site's. Third-party blocks are reported at lower
severity since they are outside the owner's control.

### Stage 5 — Multi-bot access probe

```
for each enabled bot (up to 38):
  robotsVerdict = robots.isAllowed(url, bot.robotsToken)
  if (!robotsVerdict) → record ROBOTS_DISALLOW, skip network call
  else:
    raw HTTP GET with bot.uaString + bot.extraHeaders
    record status, contentLength, bodyHash, elapsedMs

  compare vs Chrome baseline (a separate control fetch with a real Chrome UA):
    status !== baseline.status                 → STATUS_DIVERGENCE
    bodyHash !== baseline.bodyHash
      && lengthDelta > 15%                     → CLOAKING_SUSPECT
    status ∈ {401,403}                         → WAF_BLOCK
    status === 429                             → RATE_LIMITED
    body matches challenge signatures          → CHALLENGE_PAGE
    status 200 && body matches 404 signatures  → SOFT_404
```

Bots with `rendersJS: false` additionally inherit the stage-3 parity verdict.
A bot can pass access and still be blind — those are different failures and the
report must show them separately.

**Sampling.** Deep mode probes all 38 bots on all URLs. Standard mode probes a
core set (Googlebot Smartphone, Bingbot, GPTBot, ClaudeBot, PerplexityBot,
Chrome baseline) on all URLs plus the full 38 on a stratified sample of 100 URLs.

### Stage 6 — Indexability rules

Runs against combined stage 1+2 facts. Includes cross-URL checks (duplicate
titles, duplicate H1s, orphan detection) which execute **after** all URLs finish —
a second pass over the result set.

### Stage 7 — Scoring

See `SCORING.md`. Pure function: `(facts) => { score, grade, categories[], problems[] }`.
No I/O. Fully unit-testable.

---

## 6. Concurrency and rate limiting

```
Global render concurrency   : 6   (config: engine.renderConcurrency)
Global raw-fetch concurrency: 20  (config: engine.fetchConcurrency)
Per-domain requests/sec     : 10  (config: engine.perDomainRps) — HARD CAP
Retry policy                : 2 retries, exponential backoff 1s → 4s
Respect Retry-After         : always
Respect robots crawl-delay  : yes, per token, overrides perDomainRps if larger
```

Token bucket keyed by registrable domain. A scan spanning multiple domains gets
parallelism across domains but never exceeds the cap within one.

**Checkpointing.** Every completed URL is written to SQLite immediately. A scan
killed mid-run resumes from the last completed URL — no work is lost and no URL
is fetched twice.

---

## 7. Modes

| Mode | Renders | Bots per URL | 1000 URLs |
|---|---|---|---|
| `quick` | No | 6 core | ~4 min |
| `standard` | Yes | 6 core all + 38 on 100-URL sample | ~20 min |
| `deep` | Yes | 38 all | ~47 min |

---

## 8. Error handling

| Situation | Behaviour |
|---|---|
| DNS failure | URL marked `unreachable`, score 0, `DNS_FAIL`, scan continues |
| TLS error | `TLS_ERROR`, retry once with relaxed check to confirm cause |
| Render timeout | Retry with `domcontentloaded`, flag `RENDER_TIMEOUT`, still score |
| 5xx | Retry 2×, then record; do not abort scan |
| Browser crash | Pool replaces the context, requeue the URL once |
| Disk full | Pause scan, surface a banner, allow resume |
| Malformed robots.txt | Log warning, treat unparseable lines as ignored (per Google spec) |

**Nothing aborts a whole scan except explicit user cancel or DB failure.**

---

## 9. Log analyzer (phase 7)

Separate from the crawler. Input: an Apache/Nginx `access.log`.

```
parse combined log format
for each line: extract ip, ts, method, path, status, bytes, ua, referer
match ua against bot registry (case-insensitive substring)
for claimed Googlebot/Bingbot hits:
  reverse DNS lookup on ip
  verify hostname matches crawl-*.googlebot.com | *.search.msn.com
  forward DNS the hostname back to ip and compare
  → verified | SPOOFED
```

Outputs: real crawl frequency per bot, crawl budget distribution, status code
mix per bot, never-crawled URL list, spoofed-bot traffic volume.

This is the only source of *real* bot behaviour in the system. It complements
the simulator: the simulator says what a bot *would* get, the log says what bots
*actually took*.

---

## 10. Configuration

`config.default.json` is committed. `config.json` overrides it and is gitignored.

The keys below are the ones this doc originally specified. `config.default.json`
is the authoritative list and carries additional tunables added during the build
— every one exists because a value would otherwise have been hardcoded.

```json
{
  "server":  { "port": 7788, "host": "127.0.0.1" },
  "bots":    { "chromeVersion": "140.0.0.0" },
  "engine":  {
    "renderConcurrency": 6,
    "fetchConcurrency": 20,
    "perDomainRps": 10,
    "renderTimeoutMs": 30000,
    "fetchTimeoutMs": 15000,
    "settleMs": 1500,
    "maxRedirects": 5,
    "maxBodyBytes": 5242880,
    "maxRobotsBytes": 524288,
    "contextRecycleAfter": 25,
    "retries": 2,
    "retryBackoffMs": 1000,
    "botProbeConcurrency": 6,
    "sampleSize": 100,
    "maxUrlsPerScan": 10000
  },
  "capture": { "screenshots": false, "rawHtml": false, "renderedHtml": false },
  "scoring": {
    "thinContentWords": 250, "parityPassPct": 70, "parityCsrPct": 30,
    "slowTtfbMs": 1500, "fastTtfbMs": 500, "verySlowTtfbMs": 3000,
    "cloakingLengthDeltaPct": 15, "thirdPartyWeight": 0.3,
    "titleMinChars": 15, "titleMaxChars": 65,
    "descMinChars": 50, "descMaxChars": 160,
    "minInternalLinks": 3, "certExpiryWarnDays": 14,
    "softNotFoundWords": 80, "mainInRawThreshold": 0.6
  },
  "sitemap": { "maxUrls": 50000, "maxDepth": 3, "discoverTimeoutMs": 60000 },
  "psi":     { "enabled": false, "strategy": "mobile", "cacheTtlHours": 24 },
  "safety":  {
    "requireOwnershipAck": true, "customUaSuffix": null,
    "transparentUa": false, "transparentUaSuffix": "RillexBotVision/1.0"
  },
  "paths":   { "dataDir": "data", "dbFile": "data/rillex.db" },
  "logging": { "level": "info" },
  "events":  { "maxPerScan": 5000, "progressThrottleMs": 500, "keepAliveMs": 15000,
               "stageEventMaxInFlight": 20 },
  "logs":    { "ipRangeTtlDays": 30, "maxLines": 5000000 }
}
```

`RILLEX_DB_FILE` overrides `paths.dbFile` and `RILLEX_LOG_LEVEL` overrides
`logging.level`, so a test run or a one-off scan can use a throwaway database
without touching `config.json`.

**Clamped at the config layer, rejected at the API layer.** `engine.perDomainRps`
(1–50), `engine.renderConcurrency` (1–16), `engine.fetchConcurrency` (1–64) and
`bots.chromeVersion` are clamped with a logged warning when read from a
hand-edited `config.json`, so a bad file still boots but can never actually crawl
out of range. `PUT /api/settings` refuses the same values outright.

---

## 11. Cross-references

- Bot definitions and exact UA strings → `BOTS.md`
- Scoring weights, formulas, problem codes → `SCORING.md`
- SQLite schema → `DATA-MODEL.md`
- REST + SSE contracts → `API.md`
- UI tokens, components, screens → `DESIGN.md`
- Build order and task checklist → `WORK.md`
