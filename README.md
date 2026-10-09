# Rillex Bot Vision

Test any URL against 38 search-engine, AI, and social bot identities. Find out
exactly what each bot can and cannot see — scored 0–100, with a fixable problem
list.

Runs locally. Free. No accounts, no API keys, no cloud.

---

## What it answers

> "Is Google actually seeing my content, or just an empty shell?"
> "Can Googlebot fetch my CSS and JavaScript, or is robots.txt blocking the render?"
> "Can ChatGPT, Claude, and Perplexity read my pages at all?"
> "Which of my 1,000 URLs are silently invisible to which bots — and why?"

---

## The core idea

Every URL is fetched **twice**:

| Fetch | Method | Represents |
|---|---|---|
| **Raw** | Plain HTTP, no JavaScript | What GPTBot, ClaudeBot, PerplexityBot, CCBot and 12 other AI crawlers receive — **none of them run JavaScript** |
| **Rendered** | Headless Chromium, full JavaScript | What Googlebot's renderer and Bingbot's Edge renderer see |

Then the two are diffed:

```
parity = raw HTML word count ÷ rendered DOM word count
```

A React or Next.js client-rendered page typically scores **under 10%**. That
means Google may index it late and partially — and every AI crawler sees nothing
at all. No other free tool shows you this number.

Separately, every stylesheet and script the page loads is captured during the
render and tested against robots.txt for the `Googlebot` token. A blocked
stylesheet means Googlebot is rendering your page unstyled, with no visible
symptom on your end.

---

## Quick start

```bash
# 1. Install
npm install
npx playwright install chromium

# 2. Start
npm start

# 3. Open
http://localhost:7788
```

**On Windows, double-click `Start Rillex Bot Vision.bat`** (or a desktop shortcut
to it). It installs dependencies on first run, starts the server, waits until it
answers, and opens the browser. Clicking it again while it is running just
reopens the browser. Close its window to stop the server. Timing and the
auto-open live under `launcher` in `config.default.json`.

If the window is closed mid-scan, that scan stays `running`. Finish it with:

```bash
node src/cli.js resume --scan <id>
```

Or from the command line:

```bash
node src/cli.js scan --urls my-urls.txt --mode standard --out report.json
```

**Requirements:** Node.js 20+, ~2 GB disk (Chromium is ~450 MB), 8 GB RAM recommended.

---

## Scan modes

| Mode | Renders JS | Bots per URL | 1,000 URLs |
|---|---|---|---|
| `quick` | No | 6 core | ~4 min |
| `standard` | Yes | 6 on all + 38 on a 100-URL sample | ~20 min |
| `deep` | Yes | All 38 | ~47 min |

---

## The 38 bots

**Search (15)** — Googlebot Smartphone/Desktop/Image/Video, Google-InspectionTool,
GoogleOther, Storebot-Google, Google-CloudVertexBot, Bingbot Desktop/Mobile,
DuckDuckBot, YandexBot, Baiduspider, Applebot, SeznamBot

**AI / LLM (17)** — GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot,
Claude-SearchBot, Claude-User, PerplexityBot, Perplexity-User, Google-Extended,
Applebot-Extended, Meta-ExternalAgent, Amazonbot, Bytespider, CCBot, cohere-ai,
Diffbot, MistralAI-User

**Social (5)** — facebookexternalhit, Twitterbot, LinkedInBot, Slackbot, Discordbot

**Control (1)** — real Chrome. Always fetched, never disabled. Every bot's
response is compared against it, which is how cloaking and bot-blocking are detected.

---

## The score

| Category | Weight |
|---|---:|
| Crawl access — robots, status, WAF, redirects, TLS, TTFB | 25 |
| Render ability — CSS/JS reachable, JS errors, render completes | 20 |
| Content visibility — raw content present, raw/rendered parity, H1 | 20 |
| Indexability — noindex, canonical, sitemap, soft-404 | 15 |
| Bot parity — search-bot access, AI-bot access, no cloaking | 12 |
| Structure — title, description, JSON-LD, links, alt text, hreflang | 8 |
| **Total** | **100** |

**Hard-fail override:** if a page is disallowed in robots.txt, carries `noindex`,
or returns a 4xx, the score is capped at 20 and flagged `BLOCKED`. A page that
scores 95 on everything else but can never be indexed does not deserve a 95.

The pre-cap score is kept too, so you can see "this would score 88 without the
noindex tag."

---

## What it is, and what it is not

This is a **crawl simulator**, not a bot. It sends each bot's user-agent string
from *your* machine and reports what came back. It is not Googlebot — only Google
can make Googlebot crawl, and a WAF that allowlists crawlers by verified reverse
DNS will treat this tool differently from the real thing.

| | Source of truth |
|---|---|
| What a bot **would** receive | This simulator |
| What Google **actually did** | Search Console |
| What bots **actually took** | Your server access logs → the Log analyzer |

It also does not do backlinks, keyword volume or rank tracking. Those need
proprietary crawl indexes; there is no free API for them, and this tool has no
accounts or keys by design.

What it does do to full depth is the **crawler** side: fetch, render, robots,
the internal link graph, and everything derivable from them.

---

## Site crawl

**New scan → Crawl a site** (the default tab): give it one start URL and it
follows every internal link, the way Screaming Frog's spider mode does. Or paste
a URL list, upload a CSV, or start from the sitemap.

What a crawl follows, and why it skipped the rest:

| Option | Default | |
|---|---|---|
| Depth | 5 | clicks from the start URL |
| Stop after | 50,000 URLs | |
| Respect robots.txt | on | disallowed URLs are counted, never fetched |
| Include subdomains | off | on: blog.example.com counts as the same site |
| Skip URLs with a query string | off | the usual escape from faceted-navigation traps |
| Only follow / never follow | — | regular expressions; exclude wins |

Images, video, archives, fonts, CSS and JS links are not followed. The scan log
and the summary list how many URLs were left out for each reason, with examples.
Depth is stored per URL, so a resumed crawl carries on where it was.

From the link graph it derives what a per-page check cannot know:

- **Orphan pages** — nothing links to them, so a link-following crawler never arrives
- **Crawl depth** — clicks from an entry point, per page
- **Internal link score** — PageRank over your own links, 0–100
- **Inbound links in raw HTML** — a page whose only links are JavaScript-rendered is invisible to every AI crawler
- **Duplicate content clusters**, **broken internal links**, **links pointing at redirects**

### Data tabs and bulk exports

**Data** shows one field across every crawled page, Screaming Frog style:
Response codes, Page titles, Meta description, H1, Canonicals, Directives,
Hreflang, Images and Content, each with filters such as *missing*, *duplicate*,
*over max length* and *multiple*, and a count on every filter. Any view
downloads as CSV, as do every internal link (with anchor text, and whether the
link exists without JavaScript), every outbound link, and every redirect chain.

### AI visibility

Which AI crawlers can read the site, grouped by what they do with it: **model
training** (GPTBot, ClaudeBot, CCBot…), **AI search indexes** (OAI-SearchBot,
Claude-SearchBot, PerplexityBot…) and **live fetches for a user** (ChatGPT-User,
Claude-User…). Blocking training crawlers is a common, deliberate choice that
costs nothing in AI answers; blocking the search and live-fetch crawlers is what
keeps a site out of them — the report tells the two apart. It also counts pages
that are empty without JavaScript, pages with `nosnippet`, and checks for an
`/llms.txt` (reported as information only: it is a proposal no major AI
provider has confirmed using).

### Site structure

All of it is browsable as your own folder tree. Each row is a whole section —
URLs, average score, blocking issues, issues per URL, orphans, AI-blind pages,
average depth — ordered worst-first, so the part of the site that needs work is
the first row rather than something to hunt for.

```
/                    1,000 URLs   avg 68   4,130 blocking
  games/               322 URLs   avg 69   1,374 blocking   211 AI-blind
    provider/          130 URLs   avg 70     572 blocking
  blog/                  7 URLs   avg 71      22 blocking
```

Click a folder to go deeper; each level is one request, so a 100k-URL scan
explores as fast as a 100-URL one. Alongside the tree are the reports that only
exist once the whole graph is known: orphans, a crawl-depth histogram with the
deepest and unreachable pages, duplicate clusters, broken internal links, and
your strongest pages by internal link score.

---

## URL library

Every URL the tool has ever crawled, across every scan, in one place — grouped by
site and then by folder, deduplicated, as plain text.

```
rillex.com   1,001 URLs   27 folders
  /games       322   [copy]
  /zh           48   [copy]
  /blog          7   [copy]
```

One URL per line, nothing to strip out. Copy a folder, copy a whole site, filter
first, or take the list as a file:

```
/api/library/rillex.com/urls.txt
```

It exists because the question "give me those URLs" comes up constantly and the
answer should not involve exporting a CSV and deleting six columns.

---

## The action plan

The dashboard's headline output is a prioritised fix list you can hand to a
developer. Each task carries:

- **What it is** and **why it matters**
- **Why it happens** — the usual root cause, not a generic description
- **How to fix it** — numbered steps, framework-specific where it matters
- **How to verify** — a `curl` line or the tool that proves it worked
- Affected URLs, effort estimate, how much the average score improves, and a
  search link for further reading

Order is severity → score gain → URLs affected, so the top of the list is the
best use of the next hour. Tick tasks off as you go, or export the whole plan:

| Export | For |
|---|---|
| **PDF** | Sharing — scores, bot matrix and the full plan, printed from the HTML report |
| **Action plan CSV** | Your devs — one row per task, assignable in a spreadsheet |
| **Action plan Markdown** | Pasting into Jira, Notion, a PR or Slack |
| Standalone HTML · URLs CSV · Bot matrix CSV · JSON | Everything else |

---

## Problems it finds

**141 checks** across three families.

**40 scored problems** — the ones that move the 0–100 score:
`ROBOTS_DISALLOW` · `NOINDEX` · `CSS_BLOCKED` · `JS_BLOCKED` · `JS_ONLY_CONTENT` ·
`CLOAKING_SUSPECT` · `WAF_BLOCK_AI` · `WAF_BLOCK_SEARCH` · `CHALLENGE_PAGE` ·
`SOFT_404` · `RATE_LIMITED` · `RENDER_TIMEOUT` · `REDIRECT_CHAIN` ·
`CANONICAL_MISMATCH` · `THIN_CONTENT` · `SLOW_TTFB` · `DUPLICATE_TITLE` ·
`NO_H1` · `NOT_IN_SITEMAP` · `JSONLD_INVALID` · `FEW_INTERNAL_LINKS` · and 19 more.

**89 advisories** — worth a developer's time, deliberately worth zero points:

| Family | Covers |
|---|---|
| Security | HSTS, CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, cookie flags, version leakage, insecure form actions, `target=_blank` without `noopener`, certificate expiry |
| Markup validity | duplicate `<title>` / canonical / robots meta, metadata reparented out of `<head>`, meta refresh, `<base href>`, duplicate ids, deprecated tags, content trapped in an iframe |
| Indexability | robots.txt blocking only AI or social crawlers, relative canonical, missing canonical, page-level nofollow, `nosnippet` blocking AI citation, paginated pages canonicalising to page 1, noindex and redirects listed in the sitemap |
| hreflang | missing `x-default`, missing self-reference, hreflang contradicting the canonical |
| Links & media | empty and generic anchor text, internal nofollow, oversized and broken images, missing dimensions (CLS), legacy formats, no `srcset`, page weight, request count, preconnect, ETag |
| Content | HTML entities double-encoded into the title or description, Flesch readability, over-long sentences, placeholder text, missing H2s, meta description length, title identical to H1 |
| Structured data | missing required properties, empty values, duplicate singleton types, microdata without JSON-LD, schema URL not matching the canonical, FAQ markup with no visible questions |

Advisories never move the score, so the 0–100 model stays comparable scan over scan.

**12 site-wide findings** — only knowable once the whole site is crawled:
orphan pages, crawl depth, unreachable URLs, broken internal links, exact and
**near-duplicate** content (MinHash + Jaccard similarity), JavaScript-only inbound
links, links to redirects and to non-indexable pages, **broken outbound links**,
outbound redirects, and URLs in the sitemap that nothing links to.

Each one comes with the evidence that triggered it, the list of bots it affects,
and a specific fix — 653 numbered steps in total, not generic advice.

Nothing is reported on a page whose fetch failed: a 403 challenge page genuinely
has no canonical and no security headers, and fifteen advisories about an error
page would bury the one finding that matters.

---

## Log analyzer

Upload a server `access.log` and the tool will:

- Identify every bot hit by user agent
- **Reverse-DNS verify** them — spoofed Googlebot traffic is extremely common
- Show real crawl frequency and crawl-budget distribution per bot
- Cross-reference against a scan to list URLs that bots have **never** visited

The simulator tells you what a bot *would* get. The log tells you what bots
*actually took*. Together they close the loop.

The raw numbers are there, but the screen leads with what they mean. Every
analysis gets a 0–100 score, a one-line verdict, and findings written for
somebody who has never opened a log file:

> **Something is faking a bot identity** — Traffic on your site is claiming to be
> a well-known crawler, but it is not. It came from computers that do not belong
> to the company it named.
>
> 31 of the visits — 9.8% of everything in this file
> 198.51.100.20 — claimed to be gptbot · 31 visits

Each one carries why it happens, numbered steps a non-technical person can hand
to a developer, how to check the fix worked, and a single line written to be
forwarded to a client as-is.

---

## What it deliberately does not do

- No Google Search Console integration
- No Bing Webmaster integration
- No IndexNow submission
- No accounts, no API keys, no OAuth, no cloud

The Telegram integration is the one place a credential exists, and it is your own
bot's token for your own group — opt-in, off by default, and the tool works
entirely without it.

Everything is computed from your own server. The one optional exception is
PageSpeed Insights (keyless, free) for Core Web Vitals — off by default, and it
never affects the score.

---

## Telegram

Post the whole audit into a group — a summary anyone can read on a phone, plus
the full fix list as an attachment.

```bash
node src/cli.js telegram
```

Then from the group: `/scan example.com`, `/sitemap example.com`, `/last`,
`/status`. Turn on *Post automatically when a scan finishes* and every scan lands
there whether it was started from the UI, the CLI or Telegram itself.

The bot polls Telegram outbound — no webhook, no port forward, no tunnel. The
server keeps binding to loopback only.

Only chats on `telegram.allowedChatIds` can start a scan. A bot in a group hears
everyone in it, and `/scan` makes this machine crawl a site from your IP, so the
allowlist is a gate rather than a preference.

Setup in five steps: [`docs/TELEGRAM.md`](docs/TELEGRAM.md).

---

## Verifying it against known faults

A tool that reports findings is easy. A tool that reports the *right* findings
has to be checked against faults whose answers you already know.

```bash
npm run demo:verify
```

That serves a deliberately broken site on `localhost:7799` — sixteen pages, each
declaring which codes it is built to trigger — scans it, and fails if any page
stops reporting what it claims. It has already earned its keep: the first run
showed a 64-bit SimHash putting two pages that differ by two words *thirteen
bits apart*, which is indistinguishable from unrelated. Near-duplicate detection
now uses a MinHash sketch and estimated Jaccard similarity instead, and the same
pair scores 0.88 against 0.00 for unrelated pages.

To browse the results rather than just assert on them:

```bash
npm run demo:site
```

Then scan `http://localhost:7799/sitemap.xml` from the New scan screen. Note that
the fixture blocks GPTBot in its robots.txt on purpose, so the bot matrix has
something real to show.

---

## Running audits for free, with no server

`.github/workflows/audit.yml` runs the crawler on GitHub's machines. Actions →
Audit → *Run workflow*, type a URL, and the report is attached to the run when it
finishes, with the headline numbers printed on the run page itself.

Free minutes come with every repository. `sites.txt` drives a weekly scheduled
run. Two optional secrets make every run post to Telegram as well.

No hosting, no cost, nothing to keep alive. What it cannot do is give anyone a
live dashboard to click around in — for that the tool has to be running
somewhere.

---

## Sharing it with other people

The tool binds `127.0.0.1` and has no accounts, which is right for one machine.
For a team there is an authentication layer: scrypt password hashing, sessions in
SQLite, CSRF tokens on every write, and per-IP plus per-username lockout.

```bash
node src/cli.js user add deepak
```

Setting `server.host` to anything but loopback makes the server **refuse to
start** unless authentication is on and an account exists. That is deliberate — a
public deployment does not publish a report viewer, it publishes a crawler
trigger, and a warning in a log gets missed.

Netlify and Vercel cannot host this: it needs Chromium, a process that lives for
the length of a scan, and a SQLite file that persists. A container or a VM can.
There is a `Dockerfile`.

Full guide, including the reverse-proxy configuration and a pre-flight
checklist: [`docs/DEPLOY.md`](docs/DEPLOY.md).

If the point is only to *show* results, `report --format html` produces one
self-contained file and needs no server at all.

---

## Please read

Only scan sites you own or have permission to test. A deep scan of 1,000 URLs
sends around 38,000 requests. The tool enforces a per-domain rate cap and honours
`Retry-After` and robots `crawl-delay`, but the responsibility is yours.

---

## Documentation

| Doc | Contents |
|---|---|
| [`GRAND-PROMPT.md`](GRAND-PROMPT.md) | Start here — the master brief |
| [`CLAUDE.md`](CLAUDE.md) | Coding conventions and hard rules |
| [`docs/SYSTEM.md`](docs/SYSTEM.md) | Architecture and pipeline |
| [`docs/BOTS.md`](docs/BOTS.md) | All 38 bot profiles and exact UA strings |
| [`docs/SCORING.md`](docs/SCORING.md) | Scoring model and problem taxonomy |
| [`docs/DATA-MODEL.md`](docs/DATA-MODEL.md) | SQLite schema |
| [`docs/API.md`](docs/API.md) | REST and SSE contracts |
| [`docs/DESIGN.md`](docs/DESIGN.md) | Dark console design system |
| [`docs/TELEGRAM.md`](docs/TELEGRAM.md) | Posting audits to a Telegram group |
| [`docs/DEPLOY.md`](docs/DEPLOY.md) | Authentication and deploying beyond localhost |
| [`docs/WORK.md`](docs/WORK.md) | Build plan and task checklist |

---

## Command line

```bash
node src/cli.js scan --urls urls.txt --mode deep --out report.json --yes
node src/cli.js scan --url https://example.com/ --follow --depth 3 --exclude '/cart' --yes   # crawl a site
node src/cli.js resume  --scan 14        # continue an interrupted scan
node src/cli.js rescore --scan 14        # re-apply current weights, no crawling
node src/cli.js report  --scan 14 --format html --out report.html
node src/cli.js list
```

`--yes` is the ownership acknowledgement. It is checked server-side too, not just
in the UI.

---

## Status

Implemented through `docs/WORK.md` phase 8.

```bash
npm test     # 23 files, 617 tests, no network, no live external site
```

The suite covers robots.txt precedence, URL normalisation, scorer determinism,
the bot-matrix invariant, parity verdicts against SSR/CSR/hybrid fixtures,
blocked-resource detection, cloaking, every API contract, report escaping, the
log analyzer, folder-tree aggregation, all 139 checks, MinHash near-duplicate
similarity, and a `SIGKILL` mid-scan followed by a clean resume.
