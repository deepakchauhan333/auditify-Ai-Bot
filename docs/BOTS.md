# BOTS.md — bot registry specification

> Source of truth for `src/bots/profiles.json`.
> **38 profiles across 4 tiers: 15 search · 17 AI · 5 social · 1 control.**

---

## 1. Profile schema

```jsonc
{
  "key": "googlebot-smartphone",     // stable unique id, kebab-case, never changes
  "name": "Googlebot Smartphone",    // display name
  "company": "Google",
  "tier": "search",                  // search | ai | social | control
  "uaString": "Mozilla/5.0 (Linux; Android 6.0.1; ...)",
  "robotsToken": "Googlebot",        // token matched in robots.txt User-agent:
  "fallbackTokens": [],              // additional tokens that also apply (e.g. Google-Extended → Googlebot)
  "rendersJS": true,                 // does this bot execute JavaScript?
  "renderEngine": "chromium",        // chromium | none | partial
  "mobile": true,                    // mobile viewport emulation
  "extraHeaders": {},                // e.g. { "From": "googlebot(at)googlebot.com" }
  "verifyMethod": "reverse-dns",     // reverse-dns | ip-range | none  (log analyzer only)
  "verifyPattern": "\\.googlebot\\.com$",
  "ipRangeUrl": "https://developers.google.com/static/crawling/ipranges/googlebot.json",
  "core": true,                      // included in `standard` mode on every URL
  "enabled": true,
  "sortOrder": 10,
  "notes": "Primary indexing crawler. Mobile-first indexing default."
}
```

### `{CHROME}` placeholder

Google and Microsoft both document their UA as containing a rolling Chrome
version. Store the literal token `{CHROME}` in `profiles.json` and substitute at
load time from `config.bots.chromeVersion` (default `"140.0.0.0"`).

**Never hardcode a version in the JSON.** Official docs explicitly say to treat
it as a wildcard.

---

## 2. Tier A — Search engines (15 profiles)

| key | Name | robots token | rendersJS | core |
|---|---|---|---|---|
| `googlebot-smartphone` | Googlebot Smartphone | `Googlebot` | yes | yes |
| `googlebot-desktop` | Googlebot Desktop | `Googlebot` | yes | no |
| `googlebot-image` | Googlebot Image | `Googlebot-Image` | no | no |
| `googlebot-video` | Googlebot Video | `Googlebot-Video` | no | no |
| `google-inspectiontool` | Google-InspectionTool | `Google-InspectionTool` | yes | no |
| `googleother` | GoogleOther | `GoogleOther` | yes | no |
| `storebot-google` | Storebot-Google | `Storebot-Google` | yes | no |
| `google-cloudvertexbot` | Google-CloudVertexBot | `Google-CloudVertexBot` | no | no |
| `bingbot-desktop` | Bingbot Desktop | `bingbot` | yes | yes |
| `bingbot-mobile` | Bingbot Mobile | `bingbot` | yes | no |
| `duckduckbot` | DuckDuckBot | `DuckDuckBot` | no | no |
| `yandexbot` | YandexBot | `Yandex` | partial¹ | no |
| `baiduspider` | Baiduspider | `Baiduspider` | partial¹ | no |
| `applebot` | Applebot | `Applebot` | yes | no |
| `seznambot` | SeznamBot | `SeznamBot` | no | no |

¹ `rendersJS` is a boolean in the schema; "partial" is a `renderEngine` value.
These two profiles are stored as `rendersJS: false` with
`renderEngine: "partial"` — scored as raw-HTML consumers per §7, flagged amber in
the UI so the caveat is visible.

### Exact UA strings

```
googlebot-smartphone
Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{CHROME} Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)

googlebot-desktop
Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/{CHROME} Safari/537.36

googlebot-image
Googlebot-Image/1.0

googlebot-video
Googlebot-Video/1.0

google-inspectiontool
Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{CHROME} Mobile Safari/537.36 (compatible; Google-InspectionTool/1.0)

googleother
Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{CHROME} Mobile Safari/537.36 (compatible; GoogleOther)

storebot-google
Mozilla/5.0 (Linux; Android 8.0; Pixel 2 Build/OPD3.170816.012; Storebot-Google/1.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{CHROME} Mobile Safari/537.36

google-cloudvertexbot
Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Google-CloudVertexBot/1.0; +https://developers.google.com/search/docs/crawling-indexing/overview-google-crawlers) Chrome/{CHROME} Safari/537.36

bingbot-desktop
Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/{CHROME} Safari/537.36

bingbot-mobile
Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{CHROME} Mobile Safari/537.36 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)

duckduckbot
DuckDuckBot/1.1; (+http://duckduckgo.com/duckduckbot.html)

yandexbot
Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)

baiduspider
Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)

applebot
Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)

seznambot
Mozilla/5.0 (compatible; SeznamBot/4.0; +http://napoveda.seznam.cz/seznambot-intro/)
```

---

## 3. Tier B — AI / LLM crawlers (17 profiles)

**Critical fact, verified as of 2026: none of these render JavaScript.**
Every one of them receives only the raw HTML from stage 2. This makes
`parityPct` the single most important metric for this tier.

| key | Name | robots token | Purpose | core |
|---|---|---|---|---|
| `gptbot` | GPTBot | `GPTBot` | OpenAI training | yes |
| `oai-searchbot` | OAI-SearchBot | `OAI-SearchBot` | ChatGPT search index | no |
| `chatgpt-user` | ChatGPT-User | `ChatGPT-User` | ChatGPT live browse | no |
| `claudebot` | ClaudeBot | `ClaudeBot` | Anthropic training | yes |
| `claude-searchbot` | Claude-SearchBot | `Claude-SearchBot` | Anthropic search index | no |
| `claude-user` | Claude-User | `Claude-User` | Claude live fetch | no |
| `perplexitybot` | PerplexityBot | `PerplexityBot` | Perplexity index | yes |
| `perplexity-user` | Perplexity-User | `Perplexity-User` | Perplexity live fetch | no |
| `google-extended` | Google-Extended | `Google-Extended` | Gemini / Vertex AI training + grounding | no |
| `applebot-extended` | Applebot-Extended | `Applebot-Extended` | Apple Intelligence training | no |
| `meta-externalagent` | Meta-ExternalAgent | `meta-externalagent` | Meta AI training | no |
| `amazonbot` | Amazonbot | `Amazonbot` | Amazon / Alexa AI | no |
| `bytespider` | Bytespider | `Bytespider` | ByteDance AI | no |
| `ccbot` | CCBot | `CCBot` | Common Crawl → most LLM datasets | no |
| `cohere-ai` | cohere-ai | `cohere-ai` | Cohere | no |
| `diffbot` | Diffbot | `Diffbot` | Knowledge graph | no |
| `mistralai-user` | MistralAI-User | `MistralAI-User` | Mistral live fetch | no |

### Exact UA strings

```
gptbot
Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.1; +https://openai.com/gptbot

oai-searchbot
Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot

chatgpt-user
Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot

claudebot
Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)

claude-searchbot
Mozilla/5.0 (compatible; Claude-SearchBot/1.0; +https://www.anthropic.com/claude-searchbot)

claude-user
Mozilla/5.0 (compatible; Claude-User/1.0; +Claude-User@anthropic.com)

perplexitybot
Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot

perplexity-user
Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user

meta-externalagent
meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)

amazonbot
Mozilla/5.0 (Linux; like Android) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{CHROME} Safari/537.36 (compatible; Amazonbot/0.1; +https://developer.amazon.com/support/amazonbot)

bytespider
Mozilla/5.0 (Linux; Android 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 (compatible; Bytespider; spider-feedback@bytedance.com)

ccbot
CCBot/2.0 (https://commoncrawl.org/faq/)

cohere-ai
Mozilla/5.0 (compatible; cohere-ai/1.0; +https://cohere.com)

diffbot
Mozilla/5.0 (compatible; Diffbot/0.1; +http://www.diffbot.com)

mistralai-user
MistralAI-User/1.0 (+https://docs.mistral.ai/robots)
```

### Special case — robots-only profiles

`google-extended` and `applebot-extended` have **no separate HTTP user agent**.
They are robots.txt control tokens only — the actual fetching is done by
Googlebot and Applebot respectively, and the token governs downstream AI use.
They sit in the AI tier because that is what they control, and because
`parity.aiBots` scoring must account for them.

```jsonc
{
  "key": "google-extended",
  "tier": "ai",
  "probeMode": "robots-only",
  "uaString": null,
  "robotsToken": "Google-Extended",
  "rendersJS": null,
  "renderEngine": "none"
}
```

The probe evaluates the robots.txt verdict and emits `allowed` / `disallowed`
with **no network request**. The UI must render these distinctly (dashed border,
`ROBOTS` tag) so they are never confused with a bot that was actually fetched.

Because no request is made, these profiles can only ever produce `ok` (allowed)
or `blocked` (disallowed) — never `blind`, `divergent`, or `error`.

### Compliance flag

Add a `robotsCompliance` field: `"documented"` | `"variable"` | `"none"`.

- `documented` — operator publicly commits to honouring robots.txt: OpenAI, Anthropic, Google, Apple, Perplexity, Meta, Amazon, Cohere, Mistral
- `variable` — documented cases of inconsistent behaviour: CCBot, Bytespider, Diffbot
- `none` — generic scrapers

The UI shows a warning icon on `variable` bots: blocking them in robots.txt may
not actually work, and server-level 403 is the reliable path.

---

## 4. Tier C — Social preview bots (5 profiles)

These fetch for link-preview cards. They do not render JS and mostly read only
`<head>` meta tags. Failures here mean broken share cards, not lost rankings —
so they carry low scoring weight but are worth reporting.

| key | Name | robots token | Reads |
|---|---|---|---|
| `facebookexternalhit` | facebookexternalhit | `facebookexternalhit` | og:* |
| `twitterbot` | Twitterbot | `Twitterbot` | twitter:* + og:* |
| `linkedinbot` | LinkedInBot | `LinkedInBot` | og:* |
| `slackbot` | Slackbot | `Slackbot` | og:* + oEmbed |
| `discordbot` | Discordbot | `Discordbot` | og:* |

```
facebookexternalhit
facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)

twitterbot
Twitterbot/1.0

linkedinbot
LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)

slackbot
Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)

discordbot
Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)
```

---

## 5. Tier D — Control group (1 profile)

| key | Name | tier | Purpose |
|---|---|---|---|
| `chrome-baseline` | Chrome (real user) | `control` | Baseline every bot is compared against |

```
chrome-baseline
Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{CHROME} Safari/537.36
```

`chrome-baseline` is **always fetched**, in every mode, and cannot be disabled.
Without it there is no cloaking detection and no divergence analysis.

Set `robotsToken: "*"` — it obeys the wildcard group like a real browser would
be subject to (informational only; a real browser ignores robots.txt).

---

## 6. Registry rules

1. **`key` is immutable.** Renaming breaks historical scan comparison. To retire a bot set `enabled: false`, never delete the row.
2. **`sortOrder`** groups by tier: search 10–199, ai 200–399, social 400–499, control 900.
3. **Validation on load** (`registry.js`): every profile must have a unique `key`, a non-empty `robotsToken`, and either a `uaString` or `probeMode: "robots-only"`. Throw on violation — a malformed registry must fail loudly at startup, never silently skip a bot.
4. **User-added bots** are stored in the `bots` DB table, seeded from `profiles.json` on first migration. The Settings screen edits the DB, not the JSON. `profiles.json` is the seed, not the runtime source.
5. **Case-insensitive substring matching** for robots.txt tokens and for log-analyzer UA identification. Never exact-equality — UA strings carry version numbers that change.
6. **Longest-token-wins.** If a robots.txt has both `User-agent: Googlebot` and `User-agent: Googlebot-Image`, an image fetch must match the more specific group.

   **Correction:** this doc previously said `robots-parser` handles rule 6. It does
   not. The library selects a group by case-insensitive *exact* token equality, so
   `Googlebot-Image` does **not** fall back to a `Googlebot` group, and the token
   `Yandex` does **not** match a `User-agent: YandexBot` group. The matcher is
   implemented directly in `src/engine/robotsTxt.js` and scores candidate groups:

   | Relationship between group token and bot token | Specificity |
   |---|---|
   | exact match | `1000 + length` |
   | bot token contains the group token (`googlebot-image` vs `googlebot`) | `length` |
   | group token contains the bot token (`yandexbot` vs `yandex`) | `length − 1` |
   | `*` | `−1` |

   Highest specificity wins; every group tying at that score is merged. Within the
   selected group the longest matching path pattern wins, and `Allow` wins an exact
   length tie — that is what makes `Allow: /assets/public/` override
   `Disallow: /assets/`. Verified by 29 fixture tests in `test/robotsTxt.test.js`.

7. **`fallbackTokens` means AND, not OR.** It exists only for the robots-only
   profiles, where another agent performs the actual fetch. `google-extended`
   carries `["Googlebot"]`: if Googlebot is disallowed, Gemini grounding receives
   nothing regardless of the `Google-Extended` rule, so every listed token must
   allow the URL. Never set it on a profile that fetches for itself — it would
   break longest-token-wins.

---

## 7. Rendering matrix (drives the UI legend)

| renderEngine | Bots | What they receive |
|---|---|---|
| `chromium` | Googlebot (all JS variants), Bingbot, Applebot, GoogleOther, Storebot, InspectionTool | Fully rendered DOM after JS execution |
| `partial` | YandexBot, Baiduspider | Limited/delayed JS; treat as raw HTML for scoring, note the caveat |
| `none` | **All 17 AI-tier profiles**, all 5 social bots, Googlebot-Image/Video, DuckDuckBot, SeznamBot | Raw HTML only |

The dashboard bot matrix colours rows by this field. Blue = chromium,
amber = partial, red = none. This one legend explains most findings at a glance.

---

## 8. Verification data (log analyzer only)

Not used by the simulator — the simulator *is* the bot. Used by
`src/logs/analyzer.js` to check whether a claimed bot hit in a server log is real.

| Company | Method | Pattern |
|---|---|---|
| Google | reverse DNS + forward confirm | `crawl-*.googlebot.com`, `geo-crawl-*.geo.googlebot.com`, `*.google.com`, `*.googleusercontent.com` |
| Bing | reverse DNS + forward confirm | `*.search.msn.com` |
| Yandex | reverse DNS + forward confirm | `*.yandex.ru`, `*.yandex.net`, `*.yandex.com` |
| Apple | reverse DNS | `*.applebot.apple.com` |
| OpenAI | published IP ranges | `https://openai.com/gptbot.json` |
| Anthropic | published IP ranges | documented range list |
| Perplexity | published IP ranges | documented range list |

IP-range JSON files are fetched once and cached to `data/ipranges/` with a
30-day TTL. If the fetch fails, fall back to reverse DNS only and flag the
result `unverified` rather than `spoofed` — never accuse on missing data.

**Range URLs actually configured.** Only Google and OpenAI publish a range file
at a URL this project can state with confidence, so those are the only
`ipRangeUrl` values in `profiles.json`. Anthropic, Perplexity and the rest keep
`verifyMethod: "ip-range"` with `ipRangeUrl: null`, which makes every one of
their log hits resolve to `unverified`. Inventing a plausible-looking URL would
be worse: a 404 that silently degrades looks identical to a real check that
passed. Add the URL to the profile when you have verified it.

`verifyMethod` values in use: `reverse-dns` (Google, Bing, Yandex, Apple),
`ip-range` (OpenAI, Anthropic, Perplexity), `none` (everything else — their hits
report `n/a`, never `spoofed`).
