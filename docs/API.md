# API.md — REST and SSE contracts

> Source of truth for `src/server/routes/`. Base URL `http://127.0.0.1:7788`.
> All request and response bodies are JSON unless noted.

---

## 1. Conventions

- Prefix: `/api`
- Errors: `{ "error": { "code": "STRING_CODE", "message": "human readable", "details": {} } }`
- Status codes: `200` ok · `201` created · `202` accepted (async started) · `400` validation · `404` not found · `409` conflict (e.g. scan already running) · `500` server
- Timestamps: ISO 8601 UTC strings
- Pagination: `?page=1&limit=50`, response carries `{ items, page, limit, total, totalPages }`
- Bad input is always a `400` with a named code, never a `500`: `INVALID_JSON` (unparseable body), `TOO_LARGE`, `INVALID_VALUE`, `INVALID_ID`. A `500` is always `INTERNAL` with no internal detail.
- The server binds to `127.0.0.1` by default. Optional sign-in (`/api/auth/*`, see DEPLOY.md) exists for deployments; the server **refuses to start** on a non-loopback host unless auth is enabled and a user exists. The auth gate compares paths case-insensitively, as Express routes them.

---

## 2. Health and meta

### `GET /api/health`

```json
{ "ok": true, "version": "1.0.0", "schemaVersion": "1", "uptimeMs": 12345,
  "browser": { "ready": true, "contexts": 6 }, "db": { "path": "data/rillex.db", "sizeBytes": 1234567 } }
```

---

## 3. Bots

### `GET /api/bots`

Query: `?tier=search|ai|social|control` · `?enabled=true`

```json
{ "items": [
  { "key": "googlebot-smartphone", "name": "Googlebot Smartphone", "company": "Google",
    "tier": "search", "robotsToken": "Googlebot", "rendersJs": true,
    "renderEngine": "chromium", "probeMode": "http", "robotsCompliance": "documented",
    "isCore": true, "enabled": true, "sortOrder": 10 }
], "total": 38 }
```

### `PATCH /api/bots/:key`

Body: any subset of `{ enabled, uaString, robotsToken, rendersJs, renderEngine, isCore, sortOrder, notes }`.
Returns the updated bot. `key`, `tier` and `company` are immutable — reject with `400`.

### `POST /api/bots`

Create a custom bot. Requires `key`, `name`, `company`, `tier`, `robotsToken`, and either `uaString` or `probeMode: "robots-only"`. `409` if the key exists.

---

## 4. Discovery

### `POST /api/discover/sitemap`

```json
{ "domain": "example.com", "maxUrls": 5000 }
```

Response `200`:

```json
{ "domain": "example.com",
  "robotsFound": true,
  "sitemaps": ["https://example.com/sitemap.xml"],
  "urls": ["https://example.com/", "..."],
  "count": 842,
  "truncated": false,
  "warnings": ["sitemap index depth limit reached"] }
```

Runs synchronously with a 60s cap. Sitemap fetch failures return `200` with
`robotsFound: false` and an empty list plus a warning — a missing sitemap is a
finding, not an error.

### `POST /api/discover/validate-urls`

```json
{ "urls": ["example.com/a", "https://example.com/b", "not a url"] }
```

```json
{ "valid": [{ "input": "example.com/a", "normalized": "https://example.com/a", "domain": "example.com" }],
  "invalid": [{ "input": "not a url", "reason": "no scheme or host" }],
  "duplicates": 0,
  "domains": ["example.com"] }
```

Called live as the user pastes into the New Scan textarea. Must handle 1000
lines in under 200ms — do not hit the network here.

---

## 5. Scans

### `POST /api/scans`

Creates a scan in `created` state. Does **not** start it.

```json
{ "name": "example.com weekly",
  "urls": ["https://example.com/", "https://example.com/pricing"],
  "mode": "standard",
  "botKeys": ["googlebot-smartphone", "bingbot-desktop", "gptbot", "claudebot"],
  "config": {
    "engine":  { "renderConcurrency": 6, "perDomainRps": 10 },
    "capture": { "screenshots": false },
    "crawl":   { "followLinks": true, "maxDepth": 3, "exclude": ["/cart"] }
  },
  "ownershipAck": true }
```

`config` is a partial override deep-merged over the server config for this scan
only. It uses the **same nested shape** as `config.default.json` — never a
flattened form. The merged result is frozen into `scans.config_json` at creation
so a mid-scan settings change cannot alter a running scan's behaviour.

Rules:
- `urls` is pasted text or an array of strings (anything else → `400 INVALID_VALUE`), at most `engine.maxUrlsPerScan` (100,000) → else `400 URL_LIMIT`.
- `config` may only touch `engine`, `capture`, `crawl` and `externalLinks` → else `400 SETTING_LOCKED`. Keys and types are checked against `config.default.json` (`400 UNKNOWN_SETTING` / `INVALID_VALUE`), the Settings limits apply (`400 UNSAFE_RATE`…), and the result is clamped — a request can never switch off the ownership check or exceed the rate cap.
- `ownershipAck` must be `true` when `safety.requireOwnershipAck` is on → else `400 OWNERSHIP_ACK_REQUIRED`.
- `chrome-baseline` is force-added to `botKeys` and cannot be removed. `botKeys: null` uses the mode's default (quick → core bots); an explicit list wins in every mode.

**Crawling a site (`config.crawl.followLinks: true`).** `urls` holds the start URL(s); internal links are followed breadth-first. A link is queued only when it is on the same origin (or, with `sameOriginOnly: false`, any subdomain of the same registrable domain), within `maxDepth` clicks, under `maxUrlLength`, not a skipped file type (`skipExtensions`), not a query-string URL when `ignoreQueryStrings`, matches an `include` pattern (if any) and no `exclude` pattern (regular expressions, case-insensitive; exclude wins), is not `nofollow` unless `followNofollow`, and — with `respectRobots` (the default) — is allowed by robots.txt for Googlebot. Each discovered URL's depth is stored, so a resume continues at the right depth. What was left out, by reason, is in `summary.crawl`.

Response `201`: the full scan object with `urlTotal` and the deduped count.

### `GET /api/scans`

Query: `?status=` `?page=` `?limit=`

```json
{ "items": [
  { "id": 14, "name": "example.com weekly", "targetDomain": "example.com",
    "mode": "deep", "status": "completed", "urlTotal": 1000, "urlDone": 1000,
    "urlFailed": 3, "avgScore": 64.2, "createdAt": "...", "finishedAt": "..." }
], "page": 1, "limit": 20, "total": 14, "totalPages": 1 }
```

### `GET /api/scans/:id`

Full scan object including `configJson`, `botKeys`, `weightsVersion`, and
`summaryJson` when completed.

### `POST /api/scans/:id/start`

`202 Accepted`. `409 SCAN_RUNNING` if already running; `409 SCAN_COMPLETED` / `409 SCAN_CANCELLED` if finished. Returns `{ "status": "running", "startedAt": "..." }`.

### `POST /api/scans/:id/pause` · `/resume` · `/cancel`

`200` with the new status. Pause lets in-flight URLs finish, then stops
dequeuing. Cancel is irreversible and marks remaining URLs `skipped`; cancelling a
finished scan is `409 SCAN_FINISHED`.

A scan left `running` by a server that stopped mid-crawl is marked `paused` at the
next boot (with a `scan:paused` event saying why), so `/resume` continues it from its
checkpoint. It is never restarted automatically.

### `DELETE /api/scans/:id`

Deletes the scan, cascades all child rows, removes filesystem artefacts. `409` if
the scan is running or paused. No `VACUUM`: it blocked every request for seconds on
a large database; `node src/cli.js vacuum` reclaims the disk space on demand.

### `POST /api/scans/:id/rescore`

Recomputes scores from stored facts using the current `weights.json`. No
crawling. Returns `{ "updated": 1000, "avgScoreBefore": 64.2, "avgScoreAfter": 61.8 }`.

---

## 6. Scan results

### `GET /api/scans/:id/summary`

```json
{ "scanId": 14, "avgScore": 64.2, "medianScore": 71,
  "distribution": { "excellent": 180, "good": 325, "needsWork": 292, "poor": 120, "critical": 83 },
  "blockedCount": 83, "aiBlindCount": 412, "cloakingCount": 2,
  "topProblems": [
    { "code": "JS_ONLY_CONTENT", "severity": "high", "count": 412, "urls": 412 },
    { "code": "CSS_BLOCKED", "severity": "critical", "count": 96, "urls": 96 }
  ],
  "botMatrix": [
    { "botKey": "googlebot-smartphone", "name": "Googlebot Smartphone", "tier": "search",
      "renderEngine": "chromium", "probeMode": "http", "probedCount": 1000,
      "ok": 906, "blocked": 12, "blind": 0, "divergent": 80, "error": 2 },
    { "botKey": "gptbot", "name": "GPTBot", "tier": "ai",
      "renderEngine": "none", "probeMode": "http", "probedCount": 1000,
      "ok": 494, "blocked": 94, "blind": 412, "divergent": 0, "error": 0 },
    { "botKey": "google-extended", "name": "Google-Extended", "tier": "ai",
      "renderEngine": "none", "probeMode": "robots-only", "probedCount": 1000,
      "ok": 1000, "blocked": 0, "blind": 0, "divergent": 0, "error": 0 }
  ],
  "worstUrls": [{ "urlId": 771, "url": "...", "score": 8, "topProblem": "NOINDEX" }],
  "timing": { "startedAt": "...", "finishedAt": "...", "durationMs": 2820000 } }
```

For every row in `botMatrix`:

```
ok + blocked + blind + divergent + error === probedCount
```

`probedCount` excludes `skipped` rows and is per-bot, not the scan URL total —
a bot enabled mid-scan has a lower `probedCount` than one enabled from the start.
The UI relies on this invariant to render stacked bars — assert it in a test.

`summary.crawl` (null for a list scan): `{ followLinks, discovered, skipped: { robots, "depth-limit", excluded, "not-included", "off-site", "file-type", "query-string", "url-too-long", nofollow, limit }, skippedTotal, samples }`, with up to 20 example URLs per reason.

### `GET /api/scans/:id/columns` · `GET /api/scans/:id/columns/:tab`

Screaming Frog-style column views. `/columns` lists the tabs with their filters and
sorts. `/columns/:tab?filter=&sort=&dir=&search=&page=&limit=` returns one row per
crawled URL plus every filter's count:

```json
{ "tab": "titles", "filter": "too-long", "items": [{ "urlId": 7, "url": "...", "title": "...", "titleLength": 71 }],
  "total": 12, "page": 1, "limit": 100, "totalPages": 1,
  "filters": [{ "id": "all", "label": "All", "count": 940 }, { "id": "missing", "label": "Missing", "count": 3 }] }
```

Tabs: `response-codes`, `titles`, `meta-description`, `h1`, `canonicals`, `directives`,
`hreflang`, `images`, `content`. Length limits come from the scan's own `scoring` config.
Unknown tab/filter/sort → `400 INVALID_TAB` / `INVALID_FILTER` / `INVALID_SORT`.

### `GET /api/scans/:id/ai-visibility`

Which AI crawlers can read the site, grouped by role: `training`, `search` (the index an
assistant cites from), `user-fetch` (live fetch for a user) and `control` (robots token
only). Per bot: `probed, ok, blocked, blind, divergent, error, robotsDisallowed, wafBlocked,
readablePct`. Also `answerReachPct` (mean readable % across fetching search and
live-fetch bots), `pages.jsOnly` (`null` when the scan did not render), `pages.nosnippet`,
`llmsTxt` per domain, and `findings`: plain-language `{ level: ok|info|warn|critical, text }`.

### `GET /api/scans/:id/urls`

Query: `?page` `?limit` `?sort=score|url|parity|ttfb` `?dir=asc|desc`
`?grade=` `?code=` `?botKey=` `?outcome=` `?search=`

```json
{ "items": [
  { "urlId": 771, "url": "https://example.com/products/x", "score": 31, "grade": "poor",
    "blocked": false, "httpStatus": 200, "ttfbMs": 1800, "parityPct": 3.7,
    "rawWords": 47, "renderedWords": 1284,
    "problems": [{ "code": "JS_ONLY_CONTENT", "severity": "high" },
                 { "code": "CSS_BLOCKED", "severity": "critical" }] }
], "page": 1, "limit": 50, "total": 1000, "totalPages": 20 }
```

### `GET /api/scans/:id/urls/:urlId`

The detail payload behind the drawer.

```json
{ "urlId": 771, "url": "...", "finalUrl": "...", "score": 31, "rawScore": 31,
  "grade": "poor", "blocked": false,
  "categories": [
    { "id": "access", "label": "Crawl access", "earned": 21, "max": 25,
      "checks": [{ "id": "robots.allowed", "points": 8, "earned": 8, "ratio": 1, "evidence": null },
                 { "id": "perf.ttfb", "points": 1, "earned": 0.2, "ratio": 0.2, "evidence": { "ttfbMs": 1800 } }] }
  ],
  "http": { "status": 200, "contentType": "text/html; charset=utf-8",
            "redirectChain": [], "hops": 0, "headers": { "x-robots-tag": null } },
  "timing": { "ttfbMs": 1800, "domReadyMs": 3100, "loadMs": 5400, "totalMs": 6200 },
  "parity": { "rawWords": 47, "renderedWords": 1284, "parityPct": 3.7, "verdict": "csr-only",
              "rawLinks": 2, "renderedLinks": 41, "titleMatch": false, "h1Match": false },
  "meta": { "title": "...", "titleRendered": "...", "h1": null, "h1Count": 0,
            "metaDescription": "...", "metaRobots": null, "xRobotsTag": null,
            "canonical": "...", "canonicalState": "self", "inSitemap": true,
            "hreflang": [], "jsonld": [] },
  "resources": { "cssTotal": 4, "cssBlocked": 2, "jsTotal": 9, "jsBlocked": 0,
                 "blockedList": [{ "url": "https://example.com/assets/app.css",
                                   "type": "stylesheet", "reason": "robots-disallow",
                                   "matchedRule": "Disallow: /assets/", "isThirdParty": false }] },
  "render": { "consoleErrors": 3, "pageErrors": 1, "fallbackUsed": false,
              "errorSamples": ["TypeError: Cannot read properties of undefined"] },
  "bots": [
    { "botKey": "googlebot-smartphone", "name": "Googlebot Smartphone", "tier": "search",
      "renderEngine": "chromium", "robotsVerdict": "allowed", "matchedRule": null,
      "httpStatus": 200, "outcome": "ok", "contentBlind": false,
      "matchesBaseline": true, "lengthDeltaPct": 0.4, "elapsedMs": 410, "flags": [] },
    { "botKey": "gptbot", "name": "GPTBot", "tier": "ai", "renderEngine": "none",
      "robotsVerdict": "allowed", "httpStatus": 200, "outcome": "blind",
      "contentBlind": true, "matchesBaseline": true, "flags": ["CONTENT_BLIND"] },
    { "botKey": "google-extended", "name": "Google-Extended", "tier": "ai",
      "probeMode": "robots-only", "robotsVerdict": "allowed", "outcome": "ok",
      "httpStatus": null, "flags": ["ROBOTS_ONLY"] }
  ],
  "problems": [
    { "code": "CSS_BLOCKED", "severity": "critical", "category": "render", "pointsLost": 3.5,
      "title": "Googlebot cannot fetch your CSS",
      "why": "Two stylesheets are disallowed in robots.txt. Googlebot renders the page unstyled, which breaks layout-dependent content and the mobile-friendly assessment.",
      "fix": "Add `Allow: /assets/` above the `Disallow: /assets/` rule in robots.txt.",
      "evidence": { "blocked": ["https://example.com/assets/app.css"], "rule": "Disallow: /assets/" },
      "affectedBots": ["googlebot-smartphone", "googlebot-desktop", "bingbot-desktop"] }
  ],
  "artifacts": { "screenshotUrl": null, "rawHtmlUrl": null, "renderedHtmlUrl": null },
  "diff": { "available": true, "url": "/api/scans/14/urls/771/diff" } }
```

### `GET /api/scans/:id/urls/:urlId/diff`

Only when `config.capture.rawHtml` and `renderedHtml` are on.

```json
{ "raw": { "text": "...", "words": 47 },
  "rendered": { "text": "...", "words": 1284 },
  "hunks": [{ "type": "added", "text": "...", "words": 312 }],
  "parts": [{ "type": "common", "text": "...", "words": 47 },
            { "type": "added",  "text": "...", "words": 312 }] }
```

`hunks` is the summary — only what changed. `parts` is the full segmented text,
including `common` runs, and was added because the viewer needs it: DESIGN.md
§6.8 specifies the right pane shows the **rendered DOM** with JS-injected content
tinted. Rendering `hunks` alone leaves that pane blank for any page where raw and
rendered already agree.

### `GET /api/scans/:id/matrix`

Bot × outcome grid plus, optionally, per-URL detail for a single bot:

Query: `?botKey=gptbot` → returns the URL list for that bot with each outcome.

### `GET /api/scans/:id/resources`

Blocked resources for the whole scan, deduped: `{ items: [{ url, type, isThirdParty, robotsVerdict, matchedRule, status, reason }] }`.

### `GET /api/scans/:id/domains`

Stage-0 facts per domain: robots.txt status, sitemap count and URLs, crawl-delays
per token, IP, DNS time, TLS version/issuer/expiry, negotiated HTTP version.

### `GET /api/scans/:id/events`

The persisted event log, newest last. Used to backfill the live-progress screen
on load before the SSE stream takes over.

### `GET /api/scans/:id/urls/:urlId/screenshot` · `/raw.html` · `/rendered.html`

Captured artefacts, served only when the matching `config.capture.*` flag was on
for that scan. Sent as `Content-Disposition: attachment` with
`Content-Security-Policy: default-src 'none'; sandbox` — a captured page must
never execute in the app's own origin.

### `POST /api/scans/:id/psi`

Phase 6. Body `{ "limit": 25 }`. Fetches Core Web Vitals for the lowest-scoring
URLs. `503 PSI_UNAVAILABLE` when `psi.enabled` is false or the service is
unreachable. Never affects the score.

### `GET /api/scans/:id/action-plan`

The prioritised fix list. `?format=markdown` returns Markdown for pasting into a
ticket; `?sampleUrls=n` changes how many example URLs each task carries.

```json
{ "scanId": 5, "scanName": "example.com", "urlTotal": 1000,
  "totals": { "tasks": 23, "scored": 16, "advisories": 7,
              "critical": 2, "high": 5, "medium": 4, "low": 5,
              "avgScoreGain": 30.4, "pointsRecoverable": 30461.8, "siteWide": 9 },
  "tasks": [
    { "rank": 1, "code": "WAF_BLOCK_AI", "title": "AI crawlers are blocked at the server",
      "severity": "high", "advisory": false, "category": "parity",
      "effort": "medium", "effortLabel": "Half a day",
      "why": "…", "cause": "…", "fix": "…",
      "how": ["Decide first whether you want AI crawlers to read this site.", "…"],
      "verify": "curl -A '<bot UA>' -I <url>",
      "urlCount": 1000, "urlSharePct": 100, "occurrences": 1000, "siteWide": true,
      "scoreGain": 8, "pointsPerUrl": 8, "pointsRecoverable": 7953,
      "evidence": { "statuses": [403] },
      "sampleUrls": [{ "urlId": 12, "url": "…" }],
      "searchUrl": "https://www.google.com/search?q=…" }
  ] }
```

`pointsRecoverable` is points summed over every affected URL — useful for
ranking, meaningless to display against a 0–100 scale. `scoreGain` is the number
to show: how far the scan's **average** score moves if the task is fixed
everywhere it occurs.

### `GET /api/scans/:id/structure`

One level of the site's folder tree. `?path=/blog` drills in; `?pageLimit=n`
caps the page list (default 500, hard max 2000). Each call returns one level
only — a 100k-URL scan is never sent to the browser whole.

A name is a folder only when something lives beneath it: `/about` alone is a
page, `/blog` is a folder because `/blog/post` exists, and `/blog` itself then
counts inside that folder so the row total matches what drilling in shows.

```json
{ "scanId": 5, "scanName": "example.com", "path": "/blog",
  "breadcrumbs": [{ "name": "/", "path": "/" }, { "name": "blog", "path": "/blog" }],
  "totals": { "name": "/blog", "path": "/blog", "urls": 412, "avgScore": 61.4,
              "worstScore": 20, "blocked": 3, "csrOnly": 118, "orphans": 9,
              "duplicates": 4, "issues": 1290, "blockingIssues": 84,
              "avgDepth": 3.1, "issuesPerUrl": 3.1 },
  "folders": [{ "name": "2024", "path": "/blog/2024", "urls": 96, "avgScore": 55.2, "…": "same shape as totals" }],
  "pages": [{ "urlId": 771, "url": "…", "score": 41, "grade": "poor", "blocked": false,
              "status": 200, "parityVerdict": "csr-only", "rawWords": 0,
              "inlinks": 3, "crawlDepth": 2, "linkScore": 18.4,
              "issues": 7, "blockingIssues": 2 }],
  "pageCount": 61 }
```

Folders come back worst-first — blocking issues, then average score, then size.
Pages come back worst-score-first, so `pageLimit` truncates the tail that matters
least. `404 NOT_FOUND` when the scan does not exist.

### `GET /api/scans/:id/structure-reports`

Everything derived from the link graph, in one payload so the screen can switch
views without another round trip. `?limit=n` caps each list (default 200).

```json
{ "orphans": [], "deepest": [], "unreachable": [], "mostLinked": [],
  "duplicates": [{ "canonical": "…", "count": 3, "urls": [{ "urlId": 88, "url": "…" }] }],
  "depthDistribution": [{ "depth": 0, "urls": 1 }, { "depth": 1, "urls": 24 }],
  "totals": { "urls": 1000, "graphed": 1000, "orphans": 9, "unreachable": 2,
              "duplicateUrls": 4, "maxDepth": 7 } }
```

`orphans` is `inlinks === 0`; `unreachable` is a missing `crawl_depth` — no chain
of links leads there from any entry point.

`graphed` is how many URLs have a link-graph row. When it is `0` every list here
is empty because nothing was measured, not because nothing is wrong, and clients
must say so rather than reporting a clean result.

### `GET /api/scans/:id/broken-links`

```json
{ "items": [{ "fromUrl": "…", "toUrl": "…", "anchor": "Read more", "status": 404, "error": null }] }
```

Only links whose target was crawled in the same scan, so every row is confirmed
rather than inferred. `?limit=n`, default 500, hard max 2000.

### `GET /api/scans/:id/problems`

```json
{ "items": [
  { "code": "JS_ONLY_CONTENT", "severity": "high", "category": "content",
    "title": "...", "why": "...", "fix": "...",
    "count": 412, "urlCount": 412,
    "sampleUrls": [{ "urlId": 771, "url": "..." }] }
] }
```

### `GET /api/scans/:id/issues`

The same findings ungrouped — one entry per `url × problem`, which is the list a
developer works down and a client is sent. `/problems` answers what is wrong with
the site; this answers what has to be fixed, line by line. A 900-URL scan has
thousands of entries, so it is paginated (`limit` up to 2000, default 500).

Filters: `severity` (`critical|high|medium|low`), `code`, `category`, `search`
(URL substring). Sort: `severity` (default), `url`, `code`, `score` with `dir`.
An unknown `sort` or `severity` is a 400, never a silent full list.

`totals` counts the whole scan, not the current page, so the header cannot claim
a page count is the scan total.

```json
{ "items": [
  { "id": 8821, "urlId": 771, "url": "https://example.com/products/x",
    "code": "HTTP_ERROR", "severity": "critical", "category": "access",
    "advisory": false, "pointsLost": 25, "verifyVerdict": "confirmed",
    "score": 12, "grade": "critical", "blocked": true, "httpStatus": 502,
    "title": "Page returns an error status",
    "why": "A 4xx or 5xx final status means there is nothing to index at this URL.",
    "fix": "...", "how": ["Check the status …", "If the page moved, add a 301 …"],
    "evidence": "status: 502",
    "affectedBots": [], "searchUrl": "https://www.google.com/search?q=…" }
],
  "page": 1, "limit": 500, "total": 12774, "totalPages": 26,
  "totals": { "critical": 92, "high": 1790, "medium": 4331, "low": 6561, "all": 12774 } }
```

`evidence` is the stored evidence blob flattened to one readable line — a finding
without its measurement is an assertion, and a pretty-printed JSON block is
unreadable in a table row or a spreadsheet cell.

### `GET /api/library`

Every site any scan has touched, with distinct URL counts.

```json
{ "sites": [{ "domain": "rillex.com", "urls": 1001, "scans": 2, "lastCrawledAt": "…", "avgScore": 68.2 }],
  "totals": { "urls": 1080, "sites": 5, "scans": 18 } }
```

### `GET /api/library/:domain`

One site's URLs, deduplicated across scans and grouped by first path segment.
`?limit=n` caps it (default 20,000, hard max 50,000) and sets `truncated`.

```json
{ "domain": "rillex.com", "urlCount": 1001, "truncated": false,
  "plain": "https://rillex.com/
https://rillex.com/ar/blog
…",
  "folders": [{ "name": "/games", "count": 322, "plain": "…", "urls": [{ "url": "…", "score": 71, "status": 200 }] }] }
```

`plain` is built server-side at every level because the screen's whole purpose is
pasting it somewhere else, and joining a 20,000-item array in the browser is work
done twice.

### `GET /api/library/:domain/urls.txt`

The same list as `text/plain`, one URL per line. `?download=1` adds a
`Content-Disposition` header.

---

## 7. Live progress — Server-Sent Events

### `GET /api/scans/:id/stream`

`Content-Type: text/event-stream`. Keep-alive comment every 15s.
Client reconnects with `Last-Event-ID`; the server replays from `scan_events`.

Event names and payloads:

```
event: scan:started
data: { "scanId": 14, "urlTotal": 1000, "botCount": 38, "mode": "deep", "startedAt": "..." }

event: scan:progress
data: { "done": 412, "failed": 3, "total": 1000, "pct": 41.2,
        "rate": 0.38, "etaMs": 1547000, "activeUrls": 6,
        "runningAvgScore": 63.9 }

event: url:stage
data: { "urlId": 771, "url": "https://example.com/x", "stage": "render", "stageIndex": 1, "stageTotal": 6 }

event: url:done
data: { "urlId": 771, "url": "...", "score": 31, "grade": "poor",
        "topProblem": "CSS_BLOCKED", "elapsedMs": 6200 }

event: url:failed
data: { "urlId": 772, "url": "...", "error": "DNS_FAIL", "attempts": 3 }

event: scan:log
data: { "level": "warn", "stage": "resource", "message": "3 third-party resources blocked", "ts": "..." }

event: scan:paused    data: { "scanId": 14, "done": 412 }
event: scan:resumed   data: { "scanId": 14 }
event: scan:finished  data: { "scanId": 14, "avgScore": 64.2, "durationMs": 2820000, "summary": { ... } }
event: scan:error     data: { "scanId": 14, "error": "DB_WRITE_FAILED", "fatal": true }
```

Throttle `scan:progress` to at most one event per 500ms. At 20 URLs/second an
unthrottled stream will lock up the browser tab.

`url:stage` is high-volume — emit it only when ≤20 URLs are in flight, and drop
it entirely in `quick` mode.

---

## 8. Export

### `GET /api/scans/:id/export.csv`

`Content-Type: text/csv`, `Content-Disposition: attachment`.
One row per URL. Columns:

```
url, final_url, score, raw_score, grade, blocked, http_status, redirect_hops,
ttfb_ms, total_ms, raw_words, rendered_words, parity_pct, parity_verdict,
title, h1, meta_robots, x_robots_tag, canonical, canonical_state, in_sitemap,
css_total, css_blocked, js_total, js_blocked, console_errors, page_errors,
bots_ok, bots_blocked, bots_blind, bots_divergent,
problems_critical, problems_high, problems_medium, problems_low, problem_codes
```

Stream it — do not build the whole string in memory for 10,000 rows.

### `GET /api/scans/:id/export.json`

Full nested dump: scan + summary + every URL detail payload. Streamed as
newline-delimited JSON when `?ndjson=1`.

### `GET /api/scans/:id/export.html`

A single self-contained HTML file: inlined CSS, inlined Chart.js, inlined data
as a `<script type="application/json">` block. Must open offline with no server
and no network. This is the shareable deliverable.

### `GET /api/scans/:id/export.bots.csv`

One row per `url × bot` — the wide matrix, for pivot-table analysis.

### `GET /api/scans/:id/export.issues.csv`

One row per finding, with the numbered fix already in the row so nobody has to
look a code up. `export.csv` is one row per URL with the codes crammed into a
single cell, which cannot be sorted by severity or filtered to one issue.

```
severity, code, problem, url, what_we_found, why_it_matters, how_to_fix,
category, points_lost, url_score, http_status, verified, guidance_url
```

Takes the same `severity`, `code`, `category` and `search` filters as
`GET /issues`, and the filename carries the severity when one is set. A download
that ignored the filters on screen would hand over a different list from the one
that was reviewed. Streamed — a 900-URL scan is roughly 12,000 rows and 10 MB.

### `GET /api/scans/:id/export.pdf`

The standalone HTML report printed to A4 through the Chromium already shipped
for rendering — no PDF library, and the output cannot drift from the HTML report
because it *is* the HTML report. The report's print stylesheet switches to a
light theme. `?landscape=1` for wide tables.

### `GET /api/scans/:id/export.tasks.csv`

One row per action-plan task, with the fix steps flattened into a numbered cell.
Columns: `rank, code, title, severity, advisory, category, effort,
urls_affected, url_share_pct, occurrences, avg_score_gain,
points_per_affected_url, why, cause, how, verify, sample_urls, search_url`.

### `GET /api/scans/:id/export.columns.csv?tab=&filter=&search=`

The column view on screen as CSV — same tab, filter and search. `400` for an unknown tab or filter.

### `GET /api/scans/:id/export.links.csv` · `export.external-links.csv` · `export.redirects.csv`

Bulk exports, streamed. Links: `from_url, to_url, anchor, nofollow, in_raw_html, to_status` —
`in_raw_html = 0` marks a link that exists only after JavaScript. External links add the
outbound check's `status, error, final_url`. Redirects: one row per redirecting URL with
the whole chain, hop by hop.

### `GET /api/scans/:id/export.md`

The action plan as Markdown, for a ticket or a PR description.

---

## 9. Comparison

### `POST /api/compare`

```json
{ "scanA": 12, "scanB": 14 }
```

```json
{ "scanA": { "id": 12, "name": "...", "mode": "standard", "avgScore": 58.1, "finishedAt": "..." },
  "scanB": { "id": 14, "name": "...", "mode": "standard", "avgScore": 64.2, "finishedAt": "..." },
  "modeMismatch": false,
  "avgScoreDelta": 6.1,
  "urls": { "improved": 210, "regressed": 64, "unchanged": 698, "added": 22, "removed": 9 },
  "problemDelta": [{ "code": "CSS_BLOCKED", "before": 96, "after": 0, "delta": -96 }],
  "botDelta": [{ "botKey": "gptbot", "okBefore": 300, "okAfter": 494, "delta": 194 }],
  "topRegressions": [{ "url": "...", "scoreBefore": 88, "scoreAfter": 41, "newProblems": ["NOINDEX"] }] }
```

URLs are matched on `normalized_url`. Scans of different sites produce a
`400 SCAN_MISMATCH`. `modeMismatch` is true when the modes differ: quick mode does not
render, so its scores are not comparable with a standard or deep scan.

---

## 10. Settings

### `GET /api/settings` · `PUT /api/settings`

Returns/accepts the merged `config.default.json` + `config.json`, in its nested
shape. `PUT` writes only the diff to `config.json`. Validation:

- `engine.perDomainRps` clamped to 1–50 — reject higher with `400 UNSAFE_RATE`
- `engine.renderConcurrency` clamped to 1–16
- `bots.chromeVersion` must match `\d+\.\d+\.\d+\.\d+`
- Changing `engine.*` mid-scan returns `409 SCAN_RUNNING`
- The body must be an object of known keys, each with its default's type (`400 UNKNOWN_SETTING` / `INVALID_VALUE`); numbers must be non-negative; `crawl.include` / `crawl.exclude` must be valid regular expressions
- `server`, `paths`, `auth` and `telegram` cannot be changed here → `400 SETTING_LOCKED` (edit `config.json`; Telegram has `/api/integrations/telegram`)
- Saving never copies environment-provided values (port, database path, tokens) into `config.json`

### `GET /api/settings/weights` · `PUT /api/settings/weights`

Scoring weights live in `src/scoring/weights.json`, **not** in `config.json` —
they are versioned independently so historical scans stay interpretable.

```json
{ "version": "1",
  "categories": [{ "id": "access", "weight": 25,
                   "checks": [{ "id": "robots.allowed", "points": 8 }] }] }
```

`PUT` validation, all mandatory:

- category weights sum to exactly 100
- each category's check points sum to that category's weight
- no check id added or removed (only point values are editable)

On a successful write the `version` is bumped. Existing scans keep their stored
`weights_version` and are **not** rescored — use `POST /api/scans/:id/rescore`
to apply the new weights to a specific scan.

---

## 11. Log analyzer (phase 7)

### `POST /api/logs` — analyse an access log (gzip accepted)

Two forms, no multipart parser and therefore no extra dependency:

- **Streamed body.** Any content type other than JSON is piped straight to disk;
  pass `?filename=access.log`. The browser sends the `File` as the request body,
  so a multi-gigabyte log never lands in memory on either side.
- **Local path.** `{"path": "C:/logs/access.log", "name": "March"}` analyses a
  file already on this machine. This is a local tool with filesystem access, and
  for the file sizes involved it is the form people will actually use. Refused
  with `403 PATH_INPUT_DISABLED` when the server is bound beyond loopback — then
  it would let any signed-in user read files off the server.
- A urlencoded or multipart body is `400 INVALID_UPLOAD` (it used to create an empty analysis).

Verification: a hit claiming to be a bot is `verified`, `spoofed` or `unverified`.
IP-range bots (OpenAI) are checked against the published list. Reverse-DNS bots
(Google, Bing, Apple, Yandex) are verified by a published list when one exists,
otherwise by PTR plus forward confirmation; an IP with **no PTR record at all** is
`spoofed`, a DNS timeout or server failure is `unverified`, and a private address
(a log written behind a proxy) is `unverified`.

### `GET /api/logs` — list analyses
### `GET /api/logs/:id` — summary: per-bot hit counts, verified vs spoofed, status mix, crawl timeline
### `GET /api/logs/:id/hits` — paginated raw hits, filterable by `botKey`, `verified`, `status`, `path`
### `GET /api/logs/:id/never-crawled?scanId=14` — URLs in a scan that appear zero times in the log (spoofed hits do not count as visits)
### `DELETE /api/logs/:id` — deletes the analysis and its uploaded copy; a file analysed by path is never touched

That last endpoint is the one worth building carefully: it joins simulated
coverage against real crawler behaviour and is the most actionable output in the
whole system.
