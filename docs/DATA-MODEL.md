# DATA-MODEL.md — SQLite schema

> Source of truth for `src/db/migrate.js`. Engine: `better-sqlite3`, WAL mode.

---

## 1. Connection setup

```js
const db = new Database('data/rillex.db');
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');
db.pragma('cache_size = -64000');   // 64 MB
```

WAL is mandatory — the orchestrator writes while the HTTP server reads.
Without it, dashboard requests block the crawl.

Migrations are **idempotent**: every statement uses `IF NOT EXISTS`. Version is
tracked in `meta`. `migrate.js` runs on every boot; it must be safe to run twice.

---

## 2. Tables

### `meta`

```sql
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- rows: schema_version, created_at, app_version
```

### `bots`

Seeded from `src/bots/profiles.json` on first migration. Runtime source of truth
after that — Settings edits this table, not the JSON.

```sql
CREATE TABLE IF NOT EXISTS bots (
  key                TEXT PRIMARY KEY,
  name               TEXT NOT NULL,
  company            TEXT NOT NULL,
  tier               TEXT NOT NULL CHECK (tier IN ('search','ai','social','control')),
  ua_string          TEXT,
  robots_token       TEXT NOT NULL,
  fallback_tokens    TEXT NOT NULL DEFAULT '[]',
  renders_js         INTEGER,
  render_engine      TEXT NOT NULL DEFAULT 'none' CHECK (render_engine IN ('chromium','partial','none')),
  mobile             INTEGER NOT NULL DEFAULT 0,
  probe_mode         TEXT NOT NULL DEFAULT 'http' CHECK (probe_mode IN ('http','robots-only')),
  extra_headers      TEXT NOT NULL DEFAULT '{}',
  robots_compliance  TEXT NOT NULL DEFAULT 'documented',
  verify_method      TEXT,
  verify_pattern     TEXT,
  ip_range_url       TEXT,
  is_core            INTEGER NOT NULL DEFAULT 0,
  enabled            INTEGER NOT NULL DEFAULT 1,
  sort_order         INTEGER NOT NULL DEFAULT 500,
  notes              TEXT
);
CREATE INDEX IF NOT EXISTS idx_bots_tier ON bots(tier, sort_order);
```

### `scans`

```sql
CREATE TABLE IF NOT EXISTS scans (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL,
  target_domain   TEXT,
  mode            TEXT NOT NULL CHECK (mode IN ('quick','standard','deep')),
  status          TEXT NOT NULL DEFAULT 'created'
                  CHECK (status IN ('created','running','paused','completed','cancelled','failed')),
  bot_keys        TEXT NOT NULL DEFAULT '[]',
  config_json     TEXT NOT NULL DEFAULT '{}',
  weights_version TEXT NOT NULL DEFAULT '1',
  url_total       INTEGER NOT NULL DEFAULT 0,
  url_done        INTEGER NOT NULL DEFAULT 0,
  url_failed      INTEGER NOT NULL DEFAULT 0,
  avg_score       REAL,
  median_score    REAL,
  summary_json    TEXT,
  error           TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  started_at      TEXT,
  finished_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_scans_status ON scans(status, created_at DESC);
```

`summary_json` holds the scan-level rollup from `SCORING.md` §7.

### `domains`

Stage-0 facts, one row per unique registrable domain per scan.

```sql
CREATE TABLE IF NOT EXISTS domains (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id           INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  domain            TEXT NOT NULL,
  robots_exists     INTEGER NOT NULL DEFAULT 0,
  robots_status     INTEGER,
  robots_body       TEXT,
  robots_bytes      INTEGER,
  sitemap_urls      TEXT NOT NULL DEFAULT '[]',
  sitemap_url_count INTEGER NOT NULL DEFAULT 0,
  crawl_delay_json  TEXT NOT NULL DEFAULT '{}',
  ip_address        TEXT,
  dns_ms            INTEGER,
  tls_version       TEXT,
  tls_issuer        TEXT,
  tls_expires_at    TEXT,
  http_version      TEXT,
  server_header     TEXT,
  compression       TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (scan_id, domain)
);
```

### `urls`

```sql
CREATE TABLE IF NOT EXISTS urls (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id        INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  url            TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  domain         TEXT NOT NULL,
  source         TEXT NOT NULL DEFAULT 'manual'
                 CHECK (source IN ('manual','csv','sitemap','discovered')),
  state          TEXT NOT NULL DEFAULT 'queued'
                 CHECK (state IN ('queued','running','done','failed','skipped')),
  attempts       INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (scan_id, normalized_url)
);
CREATE INDEX IF NOT EXISTS idx_urls_scan_state ON urls(scan_id, state);
CREATE INDEX IF NOT EXISTS idx_urls_domain     ON urls(scan_id, domain);
```

The `UNIQUE (scan_id, normalized_url)` constraint is the dedupe mechanism —
inserting 1000 URLs with duplicates uses `INSERT OR IGNORE` and the DB handles it.

**Normalisation rules** (`src/util/url.js`): lowercase scheme and host, strip
default port, strip fragment, strip credentials, sort query params, remove known
tracking params, preserve trailing-slash exactly as given (a trailing slash can
be a genuinely different page).

Tracking params removed: the `utm_` prefix, plus the exact names `gclid`,
`gclsrc`, `dclid`, `wbraid`, `gbraid`, `fbclid`, `msclkid`, `yclid`, `ttclid`,
`twclid`, `igshid`, `mc_cid`, `mc_eid`, `vero_id`, `vero_conv`, `_hsenc`,
`_hsmi`, `mkt_tok` — all unambiguous ad-click or campaign identifiers. Nothing
that could distinguish two real pages is stripped.

A scheme other than http/https is rejected by name even without `//`.
`mailto:a@b.com` would otherwise become `https://mailto:a@b.com`, which the URL
parser reads as user `mailto`, password `a`, host `b.com` — silently turning a
mail link into a crawlable page. A colon followed by digits is treated as a port,
so `example.com:8080/a` still normalises correctly. 57 cases in
`test/url.test.js`.

### `url_results`

One row per URL. The wide fact table everything else hangs off.

```sql
CREATE TABLE IF NOT EXISTS url_results (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id               INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  url_id                INTEGER NOT NULL REFERENCES urls(id)  ON DELETE CASCADE,

  score                 INTEGER NOT NULL,
  raw_score             INTEGER NOT NULL,
  grade                 TEXT NOT NULL,
  blocked               INTEGER NOT NULL DEFAULT 0,
  block_reason          TEXT,

  http_status           INTEGER,
  final_url             TEXT,
  redirect_chain_json   TEXT NOT NULL DEFAULT '[]',
  redirect_hops         INTEGER NOT NULL DEFAULT 0,
  content_type          TEXT,
  response_headers_json TEXT,

  ttfb_ms               INTEGER,
  dom_ready_ms          INTEGER,
  load_ms               INTEGER,
  total_ms              INTEGER,

  raw_word_count        INTEGER NOT NULL DEFAULT 0,
  rendered_word_count   INTEGER NOT NULL DEFAULT 0,
  parity_pct            REAL    NOT NULL DEFAULT 0,
  parity_verdict        TEXT,
  raw_link_count        INTEGER NOT NULL DEFAULT 0,
  rendered_link_count   INTEGER NOT NULL DEFAULT 0,

  title                 TEXT,
  title_rendered        TEXT,
  h1                    TEXT,
  h1_count              INTEGER NOT NULL DEFAULT 0,
  meta_description      TEXT,
  meta_robots           TEXT,
  x_robots_tag          TEXT,
  canonical             TEXT,
  canonical_state       TEXT,
  hreflang_json         TEXT NOT NULL DEFAULT '[]',
  jsonld_json           TEXT NOT NULL DEFAULT '[]',
  in_sitemap            INTEGER NOT NULL DEFAULT 0,

  css_total             INTEGER NOT NULL DEFAULT 0,
  css_blocked           INTEGER NOT NULL DEFAULT 0,
  js_total              INTEGER NOT NULL DEFAULT 0,
  js_blocked            INTEGER NOT NULL DEFAULT 0,
  img_total             INTEGER NOT NULL DEFAULT 0,
  img_no_alt            INTEGER NOT NULL DEFAULT 0,

  console_errors        INTEGER NOT NULL DEFAULT 0,
  page_errors           INTEGER NOT NULL DEFAULT 0,
  render_fallback       INTEGER NOT NULL DEFAULT 0,

  body_hash             TEXT,
  screenshot_path       TEXT,
  raw_html_path         TEXT,
  rendered_html_path    TEXT,

  facts_json            TEXT,      -- the scorer's full input, see below
  psi_lcp_ms            INTEGER,   -- phase 6, optional, never affects the score
  psi_cls               REAL,
  psi_inp_ms            INTEGER,
  psi_perf_score        INTEGER,
  psi_fetched_at        TEXT,

  error                 TEXT,
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (url_id)
);
CREATE INDEX IF NOT EXISTS idx_res_scan_score  ON url_results(scan_id, score);
CREATE INDEX IF NOT EXISTS idx_res_scan_grade  ON url_results(scan_id, grade);
CREATE INDEX IF NOT EXISTS idx_res_scan_parity ON url_results(scan_id, parity_pct);
CREATE INDEX IF NOT EXISTS idx_res_title       ON url_results(scan_id, title);
```

`raw_html_path` / `rendered_html_path` / `screenshot_path` are filesystem paths
under `data/`, populated only when the matching `config.capture.*` flag is on.
Never store multi-megabyte HTML in SQLite — it destroys query performance.

`facts_json` holds the exact object the scorer consumed. It is what makes
`POST /api/scans/:id/rescore` and the cross-URL duplicate pass possible without
re-crawling: the scorer is pure, so replaying stored facts through new weights
reproduces the score exactly. It is a few kB per URL — roughly 7 MB for a
1,000-URL scan — and is the only wide column here on purpose.

### `category_scores`

```sql
CREATE TABLE IF NOT EXISTS category_scores (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  url_result_id INTEGER NOT NULL REFERENCES url_results(id) ON DELETE CASCADE,
  category      TEXT NOT NULL,
  earned        REAL NOT NULL,
  max           REAL NOT NULL,
  checks_json   TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_catscore_result ON category_scores(url_result_id);
```

### `bot_results`

The big table: `urls × bots`. For 1000 URLs × 38 bots = 38,000 rows per scan.
Keep it narrow.

```sql
CREATE TABLE IF NOT EXISTS bot_results (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id         INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  url_id          INTEGER NOT NULL REFERENCES urls(id)  ON DELETE CASCADE,
  bot_key         TEXT    NOT NULL REFERENCES bots(key),

  robots_verdict  TEXT NOT NULL CHECK (robots_verdict IN ('allowed','disallowed','no-robots')),
  matched_rule    TEXT,
  http_status     INTEGER,
  content_length  INTEGER,
  body_hash       TEXT,
  elapsed_ms      INTEGER,

  outcome         TEXT NOT NULL CHECK (outcome IN ('ok','blocked','blind','divergent','error','skipped')),
  content_blind   INTEGER NOT NULL DEFAULT 0,
  matches_baseline INTEGER NOT NULL DEFAULT 1,
  length_delta_pct REAL,
  flags_json      TEXT NOT NULL DEFAULT '[]',
  error           TEXT,
  UNIQUE (url_id, bot_key)
);
CREATE INDEX IF NOT EXISTS idx_botres_scan_bot ON bot_results(scan_id, bot_key, outcome);
CREATE INDEX IF NOT EXISTS idx_botres_url      ON bot_results(url_id);
```

`outcome` precedence when several apply: `error` > `blocked` > `divergent` >
`blind` > `ok`. Exactly one value per row.

**The matrix invariant:**

```
ok + blocked + blind + divergent + error === probedCount
```

`skipped` is deliberately outside the sum — a skipped row was never probed
(the scan was cancelled, or the bot was disabled mid-scan), so counting it
would misrepresent coverage. `probedCount` is therefore
`COUNT(*) WHERE outcome != 'skipped'`, not the scan's URL total.

Assert this in a test. The dashboard's stacked bars depend on it, and a scan
containing a single DNS failure will break a four-bucket-only version of the
assertion.

Robots-only profiles (`google-extended`, `applebot-extended`) can only ever
produce `ok` or `blocked`, since no request is made.

### `resources`

Deduped across the scan — a shared bundle is stored once and linked many times.

```sql
CREATE TABLE IF NOT EXISTS resources (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id        INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  resource_url   TEXT NOT NULL,
  resource_type  TEXT NOT NULL,
  is_third_party INTEGER NOT NULL DEFAULT 0,
  robots_verdict TEXT,
  http_status    INTEGER,
  blocked        INTEGER NOT NULL DEFAULT 0,
  block_reason   TEXT,
  matched_rule   TEXT,          -- the robots.txt line that blocked it, verbatim
  bytes          INTEGER,
  checked_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (scan_id, resource_url)
);
CREATE INDEX IF NOT EXISTS idx_res_blocked ON resources(scan_id, blocked, resource_type);

CREATE TABLE IF NOT EXISTS url_resources (
  url_id      INTEGER NOT NULL REFERENCES urls(id)      ON DELETE CASCADE,
  resource_id INTEGER NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
  PRIMARY KEY (url_id, resource_id)
);
```

### `problems`

```sql
CREATE TABLE IF NOT EXISTS problems (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id            INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  url_id             INTEGER NOT NULL REFERENCES urls(id)  ON DELETE CASCADE,
  code               TEXT NOT NULL,
  severity           TEXT NOT NULL CHECK (severity IN ('critical','high','medium','low')),
  category           TEXT NOT NULL,
  points_lost        REAL NOT NULL DEFAULT 0,
  evidence_json      TEXT NOT NULL DEFAULT '{}',
  affected_bots_json TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_prob_scan_code ON problems(scan_id, code, severity);
CREATE INDEX IF NOT EXISTS idx_prob_url       ON problems(url_id);
```

Problem **definitions** (title, why, fix text) live in `problems.json`, not the
DB. The DB stores only occurrences. This keeps copy editable without a migration.

### `scan_events`

Append-only log surfaced in the live-progress screen and retained for debugging.

```sql
CREATE TABLE IF NOT EXISTS scan_events (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  ts      TEXT NOT NULL DEFAULT (datetime('now')),
  level   TEXT NOT NULL CHECK (level IN ('debug','info','warn','error')),
  stage   TEXT,
  url_id  INTEGER,
  event   TEXT,          -- the SSE event name, so a reconnect can replay typed events
  message TEXT NOT NULL,
  data    TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_scan ON scan_events(scan_id, id DESC);
```

Cap at 5000 rows per scan — trim oldest `debug`/`info` on insert. The count check
runs every 200 inserts rather than on each one; counting on every write would
dominate the cost of the write itself.

`scan:progress` and `url:stage` are streamed but never stored. At 20 URLs/second
they would fill the cap in under a minute and bury the events worth keeping.

### `log_analysis` (phase 7)

```sql
CREATE TABLE IF NOT EXISTS log_analysis (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  source_file   TEXT NOT NULL,
  line_count    INTEGER NOT NULL DEFAULT 0,
  date_from     TEXT,
  date_to       TEXT,
  summary_json  TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS log_hits (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  analysis_id  INTEGER NOT NULL REFERENCES log_analysis(id) ON DELETE CASCADE,
  ts           TEXT NOT NULL,
  ip           TEXT NOT NULL,
  method       TEXT,
  path         TEXT NOT NULL,
  status       INTEGER,
  bytes        INTEGER,
  bot_key      TEXT,
  verified     TEXT CHECK (verified IN ('verified','spoofed','unverified','n/a')),
  rdns         TEXT
);
CREATE INDEX IF NOT EXISTS idx_loghits_bot  ON log_hits(analysis_id, bot_key, verified);
CREATE INDEX IF NOT EXISTS idx_loghits_path ON log_hits(analysis_id, path);
```

---

## 3. Write patterns

**Always batch.** `bot_results` receives 38 rows per URL — insert them in one
transaction with a prepared statement:

```js
const insert = db.prepare(`INSERT INTO bot_results (...) VALUES (...)`);
const insertMany = db.transaction(rows => { for (const r of rows) insert.run(r); });
insertMany(botRows);
```

Row-at-a-time inserts outside a transaction are ~100× slower and will make a
1000-URL deep scan take hours instead of minutes.

**Checkpoint order** per URL, in one transaction:

```
1. url_results          (parent — must exist first)
2. category_scores
3. bot_results
4. problems
5. url_resources links
6. UPDATE urls SET state='done'
7. UPDATE scans SET url_done = url_done + 1
```

If the process dies mid-transaction, SQLite rolls back and the URL stays
`queued` — resume re-runs it cleanly. This is why step 6 is inside the same
transaction as step 1.

---

## 4. Read patterns

**URL explorer** — the hot query. 1000 rows, sortable, filterable, paginated:

```sql
SELECT u.id, u.url, r.score, r.grade, r.blocked, r.http_status,
       r.parity_pct, r.ttfb_ms,
       (SELECT group_concat(p.code) FROM problems p
        WHERE p.url_id = u.id AND p.severity IN ('critical','high')) AS top_problems
FROM urls u
JOIN url_results r ON r.url_id = u.id
WHERE u.scan_id = ?
  AND (:grade   IS NULL OR r.grade = :grade)
  AND (:code    IS NULL OR EXISTS (SELECT 1 FROM problems p2
                                   WHERE p2.url_id = u.id AND p2.code = :code))
  AND (:search  IS NULL OR u.url LIKE '%' || :search || '%')
ORDER BY r.score ASC
LIMIT :limit OFFSET :offset;
```

**Bot matrix**:

```sql
SELECT bot_key, outcome, COUNT(*) AS n
FROM bot_results
WHERE scan_id = ?
GROUP BY bot_key, outcome;
```

**Top problems**:

```sql
SELECT code, severity, COUNT(*) AS n, COUNT(DISTINCT url_id) AS urls
FROM problems WHERE scan_id = ?
GROUP BY code, severity
ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1
                       WHEN 'medium' THEN 2 ELSE 3 END, n DESC;
```

**Cross-URL duplicate detection** (second pass, after all URLs done):

```sql
SELECT title, COUNT(*) AS n, group_concat(url_id) AS ids
FROM url_results WHERE scan_id = ? AND title IS NOT NULL AND title != ''
GROUP BY title HAVING n > 1;
```

---

## 5. Retention

Deleting a scan cascades to every child table via `ON DELETE CASCADE`.
Filesystem artefacts are **not** cascaded — `deleteScan()` must explicitly remove
`data/screenshots/{scanId}/` and `data/html/{scanId}/` before the DB delete.

Run `VACUUM` after deleting a scan; SQLite does not return freed pages to the OS
otherwise, and screenshot-heavy scans leave large holes.

---

## 6. Size estimates

| Scan size | `bot_results` rows | DB size (no artefacts) | With screenshots |
|---|---:|---:|---:|
| 100 URLs, deep | 3,800 | ~4 MB | ~60 MB |
| 1,000 URLs, standard | ~9,800 | ~18 MB | ~450 MB |
| 1,000 URLs, deep | 38,000 | ~45 MB | ~480 MB |
| 10,000 URLs, standard | ~98,000 | ~180 MB | not recommended |

Screenshots dominate. Default `config.capture.screenshots = false`.
