# SCORING.md — scoring model and problem taxonomy

> Source of truth for `src/scoring/weights.json` and `src/scoring/problems.json`.
> The scorer is a **pure function** — no I/O, no DB, no network. Fully unit-testable.

---

## 1. Signature

```js
score(facts) => {
  score: 0..100,
  grade: 'excellent' | 'good' | 'needs-work' | 'poor' | 'critical',
  blocked: boolean,
  categories: [{ id, label, earned, max, checks: [...] }],
  problems: [{ code, severity, pointsLost, evidence, affectedBots }]
}
```

`facts` is the merged output of stages 1–6. The scorer never fetches anything.

---

## 2. Category weights — total exactly 100

| # | id | Label | Weight |
|---|---|---|---:|
| 1 | `access` | Crawl access | 25 |
| 2 | `render` | Render ability | 20 |
| 3 | `content` | Content visibility | 20 |
| 4 | `indexability` | Indexability signals | 15 |
| 5 | `parity` | Bot parity | 12 |
| 6 | `structure` | Structure & meta | 8 |
| | | **Total** | **100** |

Verify at load: `sum(weights) === 100`, else throw.

---

## 3. Checks — full table

Each check returns `{ pass: boolean, ratio: 0..1, evidence }`.
Binary checks return ratio 0 or 1. Graded checks return a fraction.
`earned = ratio × points`.

### Checks that do not apply

A check whose input was never collected returns `{ applicable: false }` and is
excluded from **both** `earned` and `max` for its category. The final score is
`round(sum(earned) / sum(applicableMax) × 100)`.

This matters for `quick` mode, which does not render: `resource.cssReachable`,
`resource.jsReachable`, `render.noFatalError`, `render.completed`,
`content.parity` and `content.mainInRaw` have no input, so the whole render
category and two content checks drop out. Scoring them as failures would report
every page in a quick scan as broken; scoring them as passes would invent a
result. Excluding them is the only honest option.

`max` is stored per category and returned by the API, so the UI can render
"not measured" instead of a bar. A `standard` or `deep` scan has
`applicableMax === 100` and the formula is the identity.

### 3.1 Access — 25 points

| Check id | Pts | Type | Pass condition |
|---|---:|---|---|
| `robots.allowed` | 8 | binary | robots.txt allows this URL for `Googlebot` |
| `http.ok` | 7 | binary | final status is 200 (or 304) |
| `access.noWafBlock` | 4 | binary | no bot received 401/403/429; no challenge page detected |
| `redirect.sane` | 3 | graded | 0 hops = 1.0 · 1 hop = 1.0 · 2 hops = 0.5 · 3+ = 0 · loop = 0 |
| `tls.valid` | 2 | binary | valid cert, not expiring within 14 days, no protocol downgrade |
| `perf.ttfb` | 1 | graded | ≤500ms = 1.0 · ≤1500ms = 0.6 · ≤3000ms = 0.2 · >3000ms = 0 |

### 3.2 Render — 20 points

| Check id | Pts | Type | Pass condition |
|---|---:|---|---|
| `resource.cssReachable` | 7 | graded | `1 − (blockedCss / totalCss)`; 0 CSS on page = 1.0 |
| `resource.jsReachable` | 7 | graded | `1 − (blockedJs / totalJs)`; 0 JS on page = 1.0 |
| `render.noFatalError` | 3 | graded | 0 uncaught errors = 1.0 · 1–2 = 0.5 · 3+ = 0 |
| `render.completed` | 3 | binary | render finished before timeout without fallback |

First-party blocked resources count at full weight. Third-party (cross-origin)
blocked resources count at **0.3 weight** — the site owner usually cannot fix a
CDN's robots.txt, and Googlebot tolerates missing third-party assets better.

### 3.3 Content — 20 points

| Check id | Pts | Type | Pass condition |
|---|---:|---|---|
| `content.rawPresent` | 8 | graded | `min(1, rawWords / config.scoring.thinContentWords)` — default 250 |
| `content.parity` | 7 | graded | `min(1, parityPct / config.scoring.parityPassPct)` — default 70 |
| `content.h1Present` | 3 | binary | exactly one non-empty `<h1>` in **raw** HTML |
| `content.mainInRaw` | 2 | binary | ≥60% of rendered text's top-3 longest paragraphs also present in raw |

`content.rawPresent` and `content.parity` deliberately both read raw HTML.
Together they are worth 15 of 100 points, because for the entire AI-bot tier the
raw HTML *is* the page.

### 3.4 Indexability — 15 points

| Check id | Pts | Type | Pass condition |
|---|---:|---|---|
| `index.noNoindex` | 6 | binary | no `noindex` in meta robots **or** `X-Robots-Tag` header |
| `index.canonicalValid` | 4 | graded | self-canonical = 1.0 · valid same-host other = 0.6 · cross-domain = 0.2 · missing = 0.5 · malformed = 0 |
| `index.inSitemap` | 3 | binary | URL present in a discovered sitemap |
| `index.notSoft404` | 2 | binary | status 200 and body does not match soft-404 signatures |

**Soft-404 signatures** (any 2 of): title/H1 contains `not found` / `404` /
`page doesn't exist`; rendered word count < 80; no same-origin links other than
nav; canonical points to homepage while URL is deep.

Two implementation notes, both load-bearing:

- The word-count signal is evaluated **only when a render happened**. Falling
  back to the raw word count in `quick` mode would fire it on every
  client-rendered page, and combined with the no-internal-links signal that
  labels every CSR page a soft 404.
- "No same-origin links other than nav" uses the link count *after* chrome
  stripping. The scan-wide link counts deliberately include nav — AI crawlers
  discover pages through them — so this signal needs its own count.

### 3.5 Bot parity — 12 points

| Check id | Pts | Type | Pass condition |
|---|---:|---|---|
| `parity.searchBots` | 5 | graded | fraction of probed **search-tier** bots with status matching baseline |
| `parity.aiBots` | 4 | graded | fraction of probed **ai-tier** bots that are both allowed AND not content-blind |
| `parity.noCloaking` | 3 | binary | no bot's body hash diverges from baseline by >15% length |

`parity.aiBots` combines access and comprehension:

```js
aiOk = aiBots.filter(b =>
  b.robotsVerdict === 'allowed' &&
  b.httpStatus === 200 &&
  !b.contentBlind          // contentBlind = parity.verdict === 'csr-only'
).length
ratio = aiBots.length ? aiOk / aiBots.length : 1
```

A site that lets AI bots in but serves them an empty shell scores the same as one
that blocks them — because the outcome is identical.

`robots-only` profiles (`google-extended`, `applebot-extended`) count toward
`parity.aiBots` on their robots verdict alone.

### 3.6 Structure — 8 points

| Check id | Pts | Type | Pass condition |
|---|---:|---|---|
| `meta.title` | 2 | graded | present = 0.6 · +0.4 if 15–65 chars and not duplicated in scan |
| `meta.description` | 1 | graded | present = 0.6 · +0.4 if 50–160 chars |
| `structure.jsonld` | 2 | graded | ≥1 block = 0.5 · +0.5 if all blocks parse as valid JSON with `@type` |
| `structure.internalLinks` | 1 | graded | `min(1, sameOriginLinksInRaw / 3)` |
| `structure.imgAlt` | 1 | graded | fraction of `<img>` with non-empty `alt`; 0 images = 1.0 |
| `structure.hreflang` | 1 | graded | no hreflang = 1.0 · all reciprocal + valid codes = 1.0 · partial = 0.5 · invalid = 0 |

Full hreflang reciprocity needs every page in the annotation set, which a scan
may not contain. The per-URL implementation validates the language tags (regex
plus `Intl.Locale`) and uses the presence of a **self-referencing** alternate as
the reciprocity proxy: valid codes with a self-reference = 1.0, valid codes
without = 0.5, any invalid code = 0. A self-reference is required by Google and
its absence is the most common real failure.

---

## 4. Hard-fail override

Some failures make every other point meaningless. If any of these are true:

```
robots.allowed  === false
index.noNoindex === false
http.ok         === false  AND  status >= 400
http.ok         === false  AND  status === null      // no response at all
```

The fourth condition was missing from the original spec and had to be added. A
URL with no status — DNS failure, redirect loop, timeout, refused connection —
fails only the checks that need a response, which is a little under half the
total. An unresolvable hostname therefore scored in the **fifties** and was
graded "needs-work". `blockReason` carries the specific code (`DNS_FAIL`,
`REDIRECT_LOOP`, `TIMEOUT`, `FETCH_FAILED`) rather than a generic `HTTP_ERROR`.

`GRAND-PROMPT.md` §8 says a DNS failure should "score 0". The cap here is the
documented hard-fail cap of 20, which produces the same operational outcome — a
`critical` grade and a red `BLOCKED` badge — through one mechanism instead of
two, and keeps `raw_score` meaningful.

then:

```js
score   = Math.min(rawScore, 20)
blocked = true
grade   = 'critical'
```

The UI shows a red `BLOCKED` badge and suppresses the category bars in favour of
a single reason line. Rationale: a page with a perfect 95 on everything else but
a `noindex` tag will never be indexed. Reporting 95 would be actively misleading.

The pre-override `rawScore` is still stored as `raw_score` so the user can see
"this page would score 88 if you removed the noindex."

---

## 5. Grade bands

| Score | Grade | Colour token | Meaning |
|---|---|---|---|
| 90–100 | `excellent` | `--ok` | Every bot sees everything |
| 75–89 | `good` | `--ok-dim` | Minor issues, nothing structural |
| 50–74 | `needs-work` | `--warn` | Some bots are partially blind |
| 25–49 | `poor` | `--warn-hot` | Serious crawl or render problems |
| 0–24 | `critical` | `--bad` | Not indexable as-is |

---

## 6. Problem taxonomy

Every problem row carries: `code`, `severity`, `category`, `title`, `why`,
`fix`, `evidence`, `affectedBots[]`.

`severity` ∈ `critical` | `high` | `medium` | `low`.
Severity drives sort order and colour; it does **not** drive point loss —
points come from the check table above. Keep the two decoupled so weights can be
retuned without rewriting the taxonomy.

### Critical

| Code | Trigger | Why it matters | Fix |
|---|---|---|---|
| `ROBOTS_DISALLOW` | robots.txt blocks the URL for Googlebot or another search-tier bot | The search engine never requests the page at all | Remove or narrow the `Disallow` rule |
| `NOINDEX` | meta robots or `X-Robots-Tag` contains noindex | Crawled but never indexed | Remove the directive |
| `CSS_BLOCKED` | ≥1 stylesheet disallowed or 4xx for Googlebot | Googlebot renders an unstyled page; layout-dependent content and mobile-friendliness break | Allow the asset path in robots.txt |
| `JS_BLOCKED` | ≥1 script disallowed or 4xx for Googlebot | Googlebot cannot execute the app; rendered DOM will be empty | Allow `/_next/`, `/static/`, `/assets/` |
| `CLOAKING_SUSPECT` | Bot body hash diverges >15% from Chrome baseline | Serving different content to bots violates Google's spam policy | Serve identical content to all agents |
| `HTTP_ERROR` | Final status ≥400 | Nothing to index | Fix routing / restore the page |
| `DNS_FAIL` | Hostname does not resolve | Unreachable | Fix DNS |
| `TLS_ERROR` | Invalid/expired cert or downgrade | Modern crawlers refuse the connection | Renew / fix chain |
| `REDIRECT_LOOP` | Chain revisits a URL | Infinite loop, request aborted | Fix redirect rules |
| `FETCH_FAILED` | Request never completed — timeout, refused, reset | A URL that times out has no status, so `HTTP_ERROR` cannot fire and the page would otherwise produce no problem row at all | Check availability, firewall rules and response time |

### High

| Code | Trigger | Why it matters | Fix |
|---|---|---|---|
| `JS_ONLY_CONTENT` | `parityPct < 30` | Every AI crawler sees an empty page. Googlebot indexes late or partially | Add SSR / SSG / prerendering |
| `WAF_BLOCK_AI` | ≥1 AI-tier bot got 401/403 | AI search engines cannot cite you | Allowlist the UA at the WAF, or accept if intentional |
| `WAF_BLOCK_SEARCH` | ≥1 search-tier bot got 401/403 | Direct ranking loss | Allowlist immediately |
| `CHALLENGE_PAGE` | Body matches Turnstile/hCaptcha/"Just a moment" | Bot indexes the challenge page, not your content | Exempt verified bot UAs from the challenge |
| `SOFT_404` | 200 status + not-found signatures | Wastes crawl budget, dilutes index quality | Return a real 404/410 |
| `RATE_LIMITED` | Any bot got 429 | Crawl budget throttled | Raise limits for verified bots |
| `RENDER_TIMEOUT` | Render exceeded timeout, fallback used | Googlebot has a finite render budget too | Reduce blocking scripts and network waterfall |

### Medium

| Code | Trigger | Fix |
|---|---|---|
| `AI_CRAWLERS_BLOCKED` | robots.txt blocks only AI or social bots; every search bot is allowed. Zero points — often deliberate | Keep it if intended; otherwise allow the answer and live-fetch crawlers |
| `REDIRECT_CHAIN` | 2+ hops | Point the first redirect at the final URL |
| `CANONICAL_MISMATCH` | Canonical points elsewhere on the same host | Verify this is intentional |
| `CANONICAL_CROSS_DOMAIN` | Canonical points off-host | Usually a template bug |
| `THIN_CONTENT` | Raw words < threshold | Expand or consolidate the page |
| `SLOW_TTFB` | TTFB > 1500ms | Cache / CDN / server tuning |
| `JS_FATAL_ERROR` | Uncaught exception during render | Fix the error — it may halt hydration |
| `PARTIAL_PARITY` | `30 ≤ parityPct < 70` | Move more content into the server response |
| `DUPLICATE_TITLE` | Same title on 2+ scanned URLs | Make titles unique |
| `DUPLICATE_H1` | Same H1 on 2+ scanned URLs | Make H1s unique |
| `MIXED_CONTENT` | HTTPS page loads HTTP subresources | Upgrade the resource URLs |

### Low

| Code | Trigger | Fix |
|---|---|---|
| `NO_H1` | No `<h1>` in raw HTML | Add one |
| `MULTIPLE_H1` | 2+ `<h1>` | Keep one primary |
| `MISSING_TITLE` | No `<title>` | Add one |
| `TITLE_LENGTH` | <15 or >65 chars | Rewrite |
| `MISSING_META_DESC` | No meta description | Add one |
| `NOT_IN_SITEMAP` | URL absent from sitemaps | Add it |
| `NO_SITEMAP` | No sitemap found for the domain | Publish one and reference it in robots.txt |
| `JSONLD_INVALID` | A JSON-LD block fails to parse | Fix the syntax |
| `JSONLD_MISSING` | No structured data | Add relevant schema |
| `IMG_NO_ALT` | Images without alt | Add alt text |
| `HREFLANG_INVALID` | Bad language code or no reciprocal | Fix the annotations |
| `FEW_INTERNAL_LINKS` | <3 same-origin links in raw HTML | AI crawlers discover pages only through raw-HTML links |
| `SOCIAL_PREVIEW_BROKEN` | Social bot blocked or no og: tags | Share cards render blank |

---

## 6b. The advisory layer

**87 further signals** are detected and reported but carry **zero points**.

| Module | Family | Count |
|---|---|---:|
| `advisories.js` | page hygiene — viewport, lang, charset, heading order, compression, HTTP/2, cache headers, text ratio, HTML size, render-blocking scripts, Open Graph, Twitter cards, breadcrumb schema, third-party weight, render time, URL hygiene | 16 |
| `checks/security.js` | HTTPS, HSTS, CSP, frame protection, nosniff, Referrer-Policy, Permissions-Policy, version leakage, cookie flags, `noopener`, protocol-relative and insecure links, insecure form actions, certificate expiry | 14 |
| `checks/markup.js` | duplicated singleton head elements, metadata reparented out of `<head>`, meta refresh, `<base href>`, duplicate ids, deprecated tags, inline styles, iframe-only content, favicon, meta keywords | 14 |
| `checks/indexability.js` | relative and missing canonicals, page-level nofollow, snippet-blocking directives, obsolete directives, pagination canonicals, AMP pairing, sitemap contradictions, hreflang completeness | 13 |
| `checks/linksAndMedia.js` | anchor text, internal nofollow, outlink count, image dimensions, alt length, lazy loading, formats, `srcset`, size, breakage, request count, page weight, preconnect, DOM ready, ETag | 17 |
| `checks/content.js` | readability, sentence length, placeholder text, H2s, empty headings, description length, title vs H1, and seven structured-data checks | 13 |
| | **Total** | **87** |

They are worth a developer's time but they do not move the score, because the
six categories are fixed at 100 and scores are compared scan over scan. Folding
these in would mean re-weighting every existing check, which silently changes
what a score means. The detectors are pure functions of the same `facts` the
scorer consumes, registered into one list in `src/scoring/advisories.js`; the
copy lives in `src/scoring/advisories.json` and `src/scoring/copy/*.json`, one
file per family.

Most of them read `facts.raw.signals`, a second extraction layer built by
`src/engine/htmlSignals.js`. It runs **before** chrome stripping, because
`extractReadable` removes script, nav and footer nodes from the document in
place and half these signals live in exactly those nodes.

### The failed-fetch gate

`detectAdvisories` returns an empty list when the fetch did not produce a 2xx
HTML response. A 403 challenge page genuinely has no canonical, no favicon and
no security headers, but reporting fifteen advisories about an error page buries
the one finding that matters — and every one of them would vanish the moment the
block was lifted. The scored layer already records why the page failed.

Advisories are persisted in the `problems` table like any other finding, with
`points_lost = 0`. They are identified by code membership in `ADVISORY_CODES`,
so no schema change was needed. `score()` returns them in `problems` with
`advisory: true`, sorted after every scored problem, and takes
`{ advisories: false }` to suppress them.

---

## 6c. Problem copy

Every code — scored or advisory — carries the same fields, and a test asserts
none is missing:

| Field | Purpose |
|---|---|
| `title` | What it is |
| `why` | Why it matters, in consequences not jargon |
| `cause` | Why it happens — the usual root cause |
| `fix` | One-line summary |
| `how` | Numbered steps, framework-specific where that matters |
| `verify` | A `curl` line or the tool that proves the fix worked |
| `impact`, `effort` | For prioritising |
| `searchQuery` | Built into a Google search URL at render time |

Search links rather than deep documentation links: doc URLs get restructured,
and a 404 in a report handed to a developer is worse than no link.

---

## 7. Scan-level rollups

Computed after all URLs finish, stored on the `scans` row.

```js
{
  avgScore,                    // mean of all url_results.score
  medianScore,
  distribution: { excellent, good, needsWork, poor, critical },  // counts
  blockedCount,                // hard-fail override triggered
  aiBlindCount,                // parityPct < 30
  cloakingCount,
  topProblems: [{ code, count, severity }],   // sorted by severity then count
  botMatrix: [{ botKey, ok, blocked, blind, divergent, error, probedCount }],
  worstUrls: [{ url, score, topProblem }]     // bottom 20
}
```

`botMatrix` powers the dashboard's headline visual. `ok` means allowed + 200 +
not content-blind + matches baseline. Anything else lands in one of the other
four buckets, and:

```
ok + blocked + blind + divergent + error === probedCount
```

`skipped` rows are excluded from `probedCount` — they were never probed, so
counting them would overstate coverage. Assert the invariant in a test.

---

## 8. Determinism requirement

Given identical `facts`, the scorer must return an identical result — no
`Date.now()`, no `Math.random()`, no environment reads. This is what makes
scan-over-scan comparison meaningful: a score change must mean the *site*
changed.

Test: run the scorer 100× over a fixture and assert byte-identical JSON output.

---

## 9. Retuning weights

`weights.json` is user-editable via Settings. On change:

1. Validate the new weights sum to 100 and every check's points sum to its category weight.
2. Do **not** retroactively rewrite historical scores — store `weights_version` on each scan and show it in the UI.
3. Offer a "rescore with current weights" action that recomputes from stored facts without re-crawling. This is possible precisely because the scorer is pure and all facts are persisted.
