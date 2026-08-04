# DESIGN.md — dark console design system

> Source of truth for `public/css/`. Direction: **dark technical console** —
> dense, monospace-forward, built to read 1000 rows without eye fatigue.
> Reference feel: Screaming Frog / Grafana / a good terminal. Not a marketing SaaS.

---

## 1. Principles

1. **Data first, chrome last.** Every pixel of decoration competes with a data point. No gradients, no glow, no drop shadows except a single elevation for overlays.
2. **Density is a feature.** 32px table rows. The user is scanning 1000 URLs, not admiring a hero section.
3. **Colour means status, never decoration.** If a colour is not encoding pass/warn/fail/tier, it should be a neutral.
4. **Monospace for data, sans for chrome.** Any value the user might compare, copy, or diff is monospace and tabular-aligned.
5. **No layout shift.** Live-updating rows must reserve their space. A dashboard that jumps while a scan runs is unusable.
6. **Never colour alone.** Every status colour is paired with an icon, a label, or a shape. Roughly 8% of male users cannot distinguish the red/green pair reliably.

---

## 2. Colour tokens

All colours are CSS custom properties on `:root`. Dark is the only theme in v1;
tokens are structured so a light theme can be added later without touching
component CSS.

```css
:root {
  /* Surfaces — near-black, low chroma, stepped */
  --bg-0:        #0B0D0F;   /* page canvas */
  --bg-1:        #12151A;   /* sidebar, panel */
  --bg-2:        #191D24;   /* card, table container */
  --bg-3:        #212630;   /* raised, row hover, input */
  --bg-4:        #2A313D;   /* active row, pressed */

  /* Borders */
  --line:        #262C36;   /* default hairline */
  --line-strong: #333B48;   /* emphasis, focused input */
  --line-faint:  #1C212A;   /* internal table dividers */

  /* Text */
  --fg-0:        #E8EDF4;   /* primary values, headings */
  --fg-1:        #9AA6B6;   /* labels, secondary */
  --fg-2:        #626D7D;   /* muted, placeholders, units */
  --fg-3:        #414A57;   /* disabled */

  /* Status — the only saturated colours in the system */
  --ok:          #3DD68C;
  --ok-dim:      #8BD450;
  --warn:        #F5B544;
  --warn-hot:    #FF8A3D;
  --bad:         #FF5C5C;
  --crit:        #E0417A;   /* cloaking / spam-policy risk only */

  /* Tier accents — bot rendering capability */
  --tier-render: #4DA3FF;   /* chromium — renders JS */
  --tier-partial:#F5B544;   /* partial JS */
  --tier-raw:    #FF6B6B;   /* raw HTML only */

  /* Interactive */
  --accent:      #4DA3FF;
  --accent-dim:  #1E5A94;
  --accent-bg:   rgba(77,163,255,0.12);
  --focus-ring:  rgba(77,163,255,0.45);

  /* Status backgrounds — 12% alpha over bg-2 */
  --ok-bg:       rgba(61,214,140,0.12);
  --warn-bg:     rgba(245,181,68,0.12);
  --bad-bg:      rgba(255,92,92,0.12);
  --crit-bg:     rgba(224,65,122,0.12);
}
```

**Contrast floors, enforced:** `--fg-0` on `--bg-0` = 14.8:1. `--fg-1` on
`--bg-2` = 6.9:1. `--fg-2` on `--bg-2` = 3.6:1 — muted text must be ≥13px and is
never used for anything the user must read to act. Status colours on their own
`-bg` tint all clear 4.5:1.

### Score → colour mapping

| Score | Grade | Token | Chip background |
|---|---|---|---|
| 90–100 | excellent | `--ok` | `--ok-bg` |
| 75–89 | good | `--ok-dim` | `--ok-bg` |
| 50–74 | needs-work | `--warn` | `--warn-bg` |
| 25–49 | poor | `--warn-hot` | `--warn-bg` |
| 0–24 | critical | `--bad` | `--bad-bg` |

---

## 3. Typography

```css
--font-ui:   'Inter', -apple-system, 'Segoe UI', system-ui, sans-serif;
--font-mono: 'JetBrains Mono', 'SF Mono', 'Cascadia Mono', Consolas, monospace;
```

Both fonts ship as local `.woff2` in `public/fonts/`. **No Google Fonts CDN** —
the tool must work fully offline. If the files are absent the stack falls back
gracefully to system fonts.

| Role | Font | Size | Weight | Line height | Tracking |
|---|---|---|---|---|---|
| Page title | ui | 20px | 600 | 1.3 | −0.01em |
| Section heading | ui | 15px | 600 | 1.4 | 0 |
| Card label | ui | 12px | 500 | 1.4 | 0.04em, uppercase |
| Body | ui | 13px | 400 | 1.6 | 0 |
| Table header | ui | 11px | 600 | 1.4 | 0.06em, uppercase |
| Table cell (text) | ui | 13px | 400 | 1.4 | 0 |
| Table cell (data) | mono | 12px | 400 | 1.4 | 0 |
| URL / path | mono | 12px | 400 | 1.4 | 0 |
| Metric value | mono | 26px | 500 | 1.1 | −0.02em |
| Code / evidence | mono | 12px | 400 | 1.6 | 0 |
| Micro label | ui | 11px | 500 | 1.3 | 0.03em |

**Weights: 400, 500, 600 only.** Never 700 — it smears on dark backgrounds.

**All numeric cells** get `font-variant-numeric: tabular-nums;`. Non-negotiable —
without it a column of scores will not align and the table becomes unreadable.

**Sentence case everywhere.** Uppercase is reserved for table headers and micro
labels, where it carries letter-spacing to stay legible.

---

## 4. Spacing, radius, motion

```css
--sp-1: 4px;  --sp-2: 8px;  --sp-3: 12px; --sp-4: 16px;
--sp-5: 24px; --sp-6: 32px; --sp-7: 48px;

--r-sm: 3px;   /* chips, badges, inputs */
--r-md: 6px;   /* cards, buttons */
--r-lg: 10px;  /* modals, drawers */

--dur-fast: 90ms;  --dur-base: 160ms;  --dur-slow: 260ms;
--ease: cubic-bezier(0.2, 0, 0.2, 1);
```

Only `opacity`, `transform`, `background-color` and `border-color` are animated.
Never animate `height`, `width`, or `top/left` — they trigger layout on tables
with 1000 rows.

`@media (prefers-reduced-motion: reduce)` sets every duration to `0ms`.

---

## 5. App shell

```
┌────────────┬────────────────────────────────────────────────────────┐
│            │  TOPBAR  52px                                          │
│  SIDEBAR   ├────────────────────────────────────────────────────────┤
│  216px     │                                                        │
│  fixed     │  CONTENT                                               │
│  --bg-1    │  --bg-0 · padding 24px · max-width 1680px              │
│            │                                                        │
└────────────┴────────────────────────────────────────────────────────┘
```

**Sidebar** — `--bg-1`, `border-right: 1px solid --line`.
Logo block 52px tall. Nav items 36px, 13px text, 8px icon gap.
Active item: `--accent-bg` background, 2px `--accent` left border, `--fg-0` text.
Hover: `--bg-2`. Bottom section pinned: scan count, DB size, version.

Nav order: Dashboard · New scan · Scans · URL explorer · Bot matrix ·
Site structure · Action plan · All issues · Problems · Reports · URL library ·
Log analyzer · Settings.

**Topbar** — `--bg-1`, `border-bottom: 1px solid --line`.
Left: breadcrumb + scan selector dropdown. Right: live scan indicator (pulsing
dot + "412 / 1000 · 41%"), then a compact progress bar. The indicator is present
on every screen so the user never loses track of a running scan.

**Content** — collapses the sidebar to a 56px icon rail below 1100px viewport
width. Below 820px the app shows a "this tool needs a wider window" notice; a
38-column matrix has no sensible mobile layout and pretending otherwise produces
a worse experience than saying so.

---

## 6. Components

### 6.1 Metric card

```
┌─────────────────────────┐
│ AVG SCORE          ⓘ    │  ← label: 12px/500/uppercase/--fg-2
│ 64                      │  ← value: mono 26px/500/--fg-0
│ ▲ +6.1 vs scan #12      │  ← delta: 12px, --ok or --bad
└─────────────────────────┘
```

`--bg-2`, `1px solid --line`, `--r-md`, padding `--sp-4`.
Grid: `repeat(auto-fit, minmax(190px, 1fr))`, gap `--sp-3`.
Value colour follows the score band when the metric *is* a score; otherwise `--fg-0`.
Delta arrow: ▲ improvement, ▼ regression, — unchanged. Direction of "good"
depends on the metric (higher score good, higher blocked-count bad) — encode
that per metric, don't assume up = green.

### 6.2 Score chip

Circular, 32px, used in tables and detail headers.

```css
.score-chip {
  width: 32px; height: 32px; border-radius: 50%;
  display: grid; place-items: center;
  font: 500 13px var(--font-mono); font-variant-numeric: tabular-nums;
  background: var(--ok-bg); color: var(--ok);
  border: 1px solid currentColor;
}
```

Blocked URLs render a 40px pill instead: `BLOCKED` in `--bad` on `--bad-bg`,
with a lock icon. Never show a number for a blocked URL in a summary position —
the number is misleading and that is the whole point of the hard-fail override.

### 6.3 Problem badge

```css
.badge { font: 500 11px var(--font-mono); padding: 2px 7px;
         border-radius: var(--r-sm); letter-spacing: 0.02em; white-space: nowrap; }
.badge--critical { background: var(--bad-bg);  color: var(--bad);  }
.badge--high     { background: var(--warn-bg); color: var(--warn-hot); }
.badge--medium   { background: var(--warn-bg); color: var(--warn); }
.badge--low      { background: var(--bg-3);    color: var(--fg-1); }
```

Text is the raw problem code (`CSS_BLOCKED`) — codes are short, greppable, and
stable across languages. Human-readable titles appear in the detail drawer and
in tooltips.

Table cells show at most 3 badges then `+4` in `--fg-2`.

### 6.4 Bot pill

```
┌──────────────────────────────┐
│ ● Googlebot Smartphone   JS  │
└──────────────────────────────┘
```

Leading dot coloured by `renderEngine`: `--tier-render` / `--tier-partial` /
`--tier-raw`. Trailing tag: `JS` (renders) · `RAW` (no JS) · `ROBOTS` (robots-only probe).
Robots-only pills get `border-style: dashed` so they read as "not fetched".

`variable` robots-compliance bots get a small warning glyph with a tooltip:
"This operator has documented cases of ignoring robots.txt."

### 6.5 Data table

The most important component. Spec:

```css
.dt { width: 100%; border-collapse: separate; border-spacing: 0;
      background: var(--bg-2); border: 1px solid var(--line); border-radius: var(--r-md); }
.dt thead th {
  position: sticky; top: 0; z-index: 2;
  background: var(--bg-3); color: var(--fg-2);
  font: 600 11px var(--font-ui); text-transform: uppercase; letter-spacing: 0.06em;
  height: 34px; padding: 0 var(--sp-3); text-align: left;
  border-bottom: 1px solid var(--line-strong); user-select: none;
}
.dt tbody td { height: 32px; padding: 0 var(--sp-3);
               border-bottom: 1px solid var(--line-faint); }
.dt tbody tr:hover  { background: var(--bg-3); }
.dt tbody tr[aria-selected="true"] { background: var(--bg-4);
                                      box-shadow: inset 2px 0 0 var(--accent); }
```

Rules:
- **No zebra striping.** Hairline dividers plus hover is enough and zebra fights the status-tint backgrounds.
- Sortable headers show ▲/▼ on the active column only; inactive show nothing until hover.
- Numeric columns right-aligned, `tabular-nums`.
- URL column: `text-overflow: ellipsis`, full URL in `title` attribute, click copies to clipboard with a toast.
- **Virtualised rendering above 200 rows.** Render a window of ~60 rows plus overscan. A naive 1000-row DOM with badges is ~15,000 nodes and scroll will stutter.
- Column widths fixed via `table-layout: fixed` — content must never resize columns mid-scan.
- Empty state: centred, `--fg-2`, one line plus a relevant action button. Never a blank table.

### 6.6 Bot matrix

The signature visual. Rows = bots, one horizontal stacked bar per row.

```
Googlebot Smartphone  ████████████████████░░  908 ok · 12 blocked · 80 divergent
GPTBot                ██████████░░░░░░░░░░░░  494 ok · 94 blocked · 412 blind
```

Segments in fixed order: `ok` (`--ok`) · `divergent` (`--warn`) · `blind`
(`--tier-raw`) · `blocked` (`--bad`) · `error` (`--fg-3`). Bar height 8px,
`--r-sm`, 2px `--bg-2` gap between segments. The five always sum to that bot's
`probedCount` — assert this.

Bot label column 200px, mono 12px, leading tier dot.
Hover a segment → tooltip with count and "click to filter". Click → navigates to
URL explorer pre-filtered to `botKey` + `outcome`.

Legend above the chart, always visible: JS renderers · partial · raw HTML only.

### 6.7 Parity bar

Inline in the URL detail, showing raw vs rendered content volume:

```
Raw HTML       ██                                    47 words
Rendered DOM   ████████████████████████████████   1,284 words
Parity                                                  3.7%
```

Raw bar tinted by verdict: `ssr` → `--ok`, `hybrid` → `--warn`, `csr-only` →
`--bad`. Rendered bar always `--fg-3` as the reference length. This single visual
communicates the AI-blindness problem faster than any prose.

### 6.8 Diff viewer

Two panes side by side, mono 12px, synchronised scroll.
Left "Raw HTML — what AI crawlers see", right "Rendered DOM — what Googlebot sees".
Content present only in rendered gets `--ok-bg` background tint with a left
`--ok` border. Below 1100px the panes stack.

### 6.9 Drawer

Right-slide overlay, 720px wide (`min(720px, 92vw)`), `--bg-1`,
`border-left: 1px solid --line-strong`, `box-shadow: -16px 0 40px rgba(0,0,0,0.5)`.
Backdrop `rgba(0,0,0,0.55)`. Header sticky with URL, score chip, close button.
`Esc` closes. Focus trapped inside. On close, focus returns to the triggering row.
Slides via `transform: translateX()` — never `right:`.

### 6.10 Progress bar and live indicator

```css
.progress { height: 4px; background: var(--bg-3); border-radius: 2px; overflow: hidden; }
.progress > i { display: block; height: 100%; background: var(--accent);
                transition: width var(--dur-base) var(--ease); }
```

Live dot: 6px circle, `--accent`, 1.6s ease-in-out opacity pulse 1 → 0.4 → 1.
Paused: `--warn`, no animation. Reduced-motion: static dot.

### 6.11 Buttons

```css
.btn { height: 30px; padding: 0 var(--sp-3); border-radius: var(--r-sm);
       font: 500 13px var(--font-ui); border: 1px solid var(--line-strong);
       background: var(--bg-3); color: var(--fg-0); cursor: pointer;
       transition: background var(--dur-fast) var(--ease); }
.btn:hover  { background: var(--bg-4); }
.btn:active { transform: scale(0.98); }
.btn--primary { background: var(--accent); border-color: var(--accent); color: #04121F; }
.btn--danger  { background: transparent; border-color: var(--bad); color: var(--bad); }
.btn--ghost   { background: transparent; border-color: transparent; color: var(--fg-1); }
.btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
```

One `--primary` button per screen, maximum.

### 6.12 Inputs

```css
.input { height: 32px; padding: 0 var(--sp-3); background: var(--bg-3);
         border: 1px solid var(--line); border-radius: var(--r-sm);
         color: var(--fg-0); font: 400 13px var(--font-ui); }
.input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--focus-ring); outline: none; }
.input::placeholder { color: var(--fg-3); }
textarea.input { min-height: 200px; padding: var(--sp-3);
                 font: 400 12px var(--font-mono); line-height: 1.6; resize: vertical; }
```

The URL textarea shows a live line counter and a validity summary underneath:
`"1,000 URLs · 3 duplicates removed · 2 invalid"` — validity chips are clickable
to jump to the offending line.

### 6.13 Toast

Bottom-right stack, 280px, `--bg-3`, 1px `--line-strong`, `--r-md`, 4px left
border in the status colour. Auto-dismiss 4s (errors persist until dismissed).
Max 3 visible; older ones collapse into "+2 more".

### 6.14 Charts (Chart.js)

Vendored locally at `public/vendor/chart.umd.js`. Global defaults:

```js
Chart.defaults.font.family = "'JetBrains Mono', monospace";
Chart.defaults.font.size = 11;
Chart.defaults.color = '#626D7D';
Chart.defaults.borderColor = '#262C36';
Chart.defaults.plugins.legend.display = false;   // always custom HTML legends
Chart.defaults.animation.duration = 160;
```

Every `<canvas>` needs `role="img"` and a descriptive `aria-label`, plus fallback
text between the tags. Canvas cannot read CSS variables — pass literal hex from
a shared JS token object that mirrors `tokens.css`.

Chart types used: score distribution (bar, 5 buckets, bars coloured by band),
problem frequency (horizontal bar, top 12), crawl timeline (line, URLs/min),
parity scatter (raw words × rendered words, log scale, points coloured by verdict).

---

## 7. Screens

### S1 — Dashboard

```
[breadcrumb: Scans / #14 example.com]              [live indicator]
─────────────────────────────────────────────────────────────────
Metric row (5):  Avg score · Blocked · AI-blind · Cloaking · Duration
─────────────────────────────────────────────────────────────────
[ Score distribution — bar chart ] [ Top problems — horizontal bar ]
─────────────────────────────────────────────────────────────────
[ Bot matrix — full width, 38 rows, stacked bars ]
─────────────────────────────────────────────────────────────────
[ Worst 20 URLs — compact table ]
```

### S2 — New scan

Single column, 720px, stepped sections separated by hairlines:

1. **Name** — auto-filled from the first URL's domain + date
2. **URLs** — four tabs: Paste · Upload CSV/TXT · Sitemap discovery · Single domain crawl. Live validation summary underneath.
3. **Mode** — three radio cards: Quick / Standard / Deep, each showing bot count and an estimated duration computed from the actual URL count.
4. **Bots** — collapsed by default showing "38 selected". Expanded: four tier groups with select-all per tier. `chrome-baseline` shown locked with a tooltip explaining why.
5. **Advanced** — collapsed. Concurrency, rate limit, timeouts, capture toggles. Each with its default shown in `--fg-2` and a reset link.
6. **Ownership** — checkbox: "I own this site or have permission to crawl it." Primary button disabled until checked.

### S3 — Live progress

Full-width progress bar with `done / total · pct · rate · ETA`.
Left: a live-filling result table (newest first, capped at 200 visible rows).
Right: a 320px event log panel, monospace 11px, auto-scroll with a pause-on-hover.
Sticky footer bar: Pause · Resume · Cancel · "Open dashboard".

Rows must animate in with opacity only. Never a height transition — it causes
scroll jump on a live-appending list.

### S4 — URL explorer

Filter bar: search · grade multi-select · problem code select · bot select ·
outcome select · "reset". Active filters render as removable chips, and the row
count updates as `"318 of 1000 URLs"`.

Table columns: `[score chip] URL | status | TTFB | raw/rendered words | parity |
problems | bots ok`. Click a row → drawer. Shift-click → range select.
Selection enables a bulk bar: "Export selected · Copy URLs · Re-scan selected".

### S5 — URL detail (drawer)

```
URL + score chip + grade + [copy] [open ↗]
─────────────────────────────────────────
Category bars (6, horizontal, earned/max)
─────────────────────────────────────────
Problems  — accordion, sorted by severity
            each: title · why · fix · evidence code block · affected bot pills
─────────────────────────────────────────
Content parity — parity bar + [view diff]
─────────────────────────────────────────
Blocked resources — table: url · type · reason · matched rule
─────────────────────────────────────────
Bots — 38-row table: pill · robots · status · outcome · flags
─────────────────────────────────────────
Technical — headers, redirect chain, timings, console errors, JSON-LD
```

Sections are collapsible and remember state in `localStorage`.

### S6 — Bot matrix

Full-page version of the dashboard widget, plus a mode toggle:
**Summary** (stacked bars) ↔ **Grid** (bots × URLs heatmap, one cell per pair,
2px cells, virtualised, hover for detail). The grid is the "aha" view for large
scans — patterns of vertical red stripes reveal a whole URL section blocked.

### S7 — Problems

Grouped by code, sorted by severity then count. Each card: badge, title, count,
affected-URL count, the `why` and `fix` copy, and a sample of 5 URLs with a
"view all" link into the explorer pre-filtered.

### S7b — All issues

The same findings ungrouped: one line per `url × problem`, virtualised. S7
answers "what is wrong with this site"; this answers "what do I hand over", which
is the list that gets filtered, exported and worked down. A 900-URL scan produces
roughly 12,000 lines, and forty cards with five sample URLs each cannot stand in
for it.

Row: severity tag, code badge, problem title, URL, the evidence flattened to one
line, and the page's own score. Clicking a row opens the URL report dialog.

Above the table, one chip per severity with the scan-wide count — clicking one
filters to it. Then a URL search and a problem dropdown.

"Download CSV" and "Copy this list" both follow the active filters, and the
button relabels to "Download these 92" when one is set. A download that ignored
the filters would hand over a different list from the one on screen.

### S2b — Scan history

Day-grouped cards, not a flat table. At ten scans a day a table sorted on a
relative "3h ago" column is unusable — every row reads the same and the only way
back to this morning's run is to remember its id.

Group heading per calendar day (Today · Yesterday · `Sat, 2 Aug`) with a count.
Each card leads with the clock time, then the scan name, status pill, target
domain, URL progress, mode and id, then the average score chip. The left border
carries the grade colour; running is `--accent`, cancelled and failed `--bad`.

Timestamps are parsed as UTC before formatting. SQLite writes `datetime('now')`
as a bare `YYYY-MM-DD HH:MM:SS`, which browsers read as *local* time — a scan run
at 04:00 would otherwise be filed under the previous day.

### S8 — Reports

Export buttons (PDF · issues CSV · action plan CSV and Markdown · standalone
HTML · URLs CSV · bots CSV · JSON) with size estimates. Comparison is reached
from S2b: tick two cards → "Compare two scans" → the comparison view (delta
metrics, improved/regressed lists, problem deltas).

### S9 — Log analyzer

Upload zone → parse progress → results: per-bot verified vs spoofed table, crawl
timeline, status mix, and the "never crawled" join against a selected scan.

### S10 — Settings

Tabs: Bots (editable table, add custom bot) · Scoring (weight sliders with a live
sum indicator that turns `--bad` when ≠ 100) · Engine · Capture · Safety · About.

### S11 — Action plan

The prioritised fix list. One card per task: severity badge, what it is, why it
happens, numbered fix steps, a verify command, affected URLs, and a search link.
Filters across scored / advisory / structural / blocking / not-done; completion
ticks persist per scan in `localStorage`.

### S12 — Site structure

The site as its own folder tree. Breadcrumb path bar, a folder table where each
row is a whole section (URLs, average score, blocking issues, issues per URL,
orphans, AI-blind pages, average depth) and a page table for what lives directly
in the current folder. Clicking a folder is a new request for that one level, so
depth costs nothing.

Tabs beside the tree carry the reports that only exist once the link graph is
known: Orphans, Crawl depth (histogram + deepest pages + unreachable),
Duplicates (clustered by the URL they duplicate), Broken links, Most linked
(internal PageRank).

Folders are ordered worst-first — blocking issues, then average score, then size.
The screen exists to answer "which part of the site is broken", so the answer is
the first row, not something to scroll for.

---

## 8. Accessibility

- Every interactive element reachable by keyboard; visible `:focus-visible` ring at 2px `--focus-ring`.
- Tables: `<caption>` (visually hidden), `scope="col"` on headers, `aria-sort` on sortable columns.
- Drawer: `role="dialog"`, `aria-modal="true"`, focus trap, `Esc` to close, focus restored on close.
- Live regions: scan progress in `aria-live="polite"`, errors in `aria-live="assertive"`.
- Status is never colour-only — every score chip has a text number, every outcome has a label, every bot pill has a `JS`/`RAW`/`ROBOTS` tag.
- Charts have `role="img"` + `aria-label` + text fallback.
- Minimum font size 11px, and 11px is used only for uppercase letter-spaced labels.

---

## 9. Keyboard shortcuts

| Key | Action |
|---|---|
| `/` | Focus search |
| `j` / `k` | Next / previous row |
| `Enter` | Open drawer for the focused row |
| `Esc` | Close drawer or clear focus |
| `g d` | Go to dashboard |
| `g u` | Go to URL explorer |
| `g b` | Go to bot matrix |
| `n` | New scan |
| `?` | Shortcut help overlay |

---

## 10. Frontend architecture

**No framework, no build step.** Plain ES modules, served directly.

```
public/
├─ index.html            single shell, hash router
├─ css/
│  ├─ tokens.css         §2, §3, §4 — variables only
│  ├─ base.css           reset, typography, layout primitives
│  ├─ components.css     §6
│  └─ screens.css        §7
├─ js/
│  ├─ main.js            boot, router mount
│  ├─ router.js          hash router: #/scans/14/urls
│  ├─ api.js             typed fetch wrappers, one fn per endpoint
│  ├─ sse.js             EventSource with reconnect + Last-Event-ID
│  ├─ store.js           tiny observable store, no dependencies
│  ├─ components/        table.js · drawer.js · chart.js · badge.js · matrix.js …
│  └─ screens/           dashboard.js · newScan.js · progress.js · explorer.js …
└─ vendor/chart.umd.js
```

Rules:
- No CDN. Everything vendored. The tool must work with the network cable unplugged (except, obviously, the crawl itself).
- Components are factory functions returning `{ el, update, destroy }`. No classes, no globals.
- `destroy()` must remove every listener and cancel every `EventSource`. A long session that navigates between screens 50 times must not leak.
- All DOM built with `document.createElement` or template literals passed through an escaping helper. **Never** interpolate a crawled URL, title, or HTML snippet directly into `innerHTML` — scanned sites are untrusted input and this is a real XSS vector in a tool that displays attacker-controlled page titles.
