export const SCHEMA_VERSION = '1';

/**
 * Every statement is idempotent — migrate() runs on every boot and must be safe
 * to run twice. Source of truth: docs/DATA-MODEL.md §2.
 */
export const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS meta (
     key   TEXT PRIMARY KEY,
     value TEXT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS bots (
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
   )`,
  `CREATE INDEX IF NOT EXISTS idx_bots_tier ON bots(tier, sort_order)`,

  `CREATE TABLE IF NOT EXISTS scans (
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
   )`,
  `CREATE INDEX IF NOT EXISTS idx_scans_status ON scans(status, created_at DESC)`,

  `CREATE TABLE IF NOT EXISTS domains (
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
   )`,

  `CREATE TABLE IF NOT EXISTS urls (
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
   )`,
  `CREATE INDEX IF NOT EXISTS idx_urls_scan_state ON urls(scan_id, state)`,
  `CREATE INDEX IF NOT EXISTS idx_urls_domain     ON urls(scan_id, domain)`,

  `CREATE TABLE IF NOT EXISTS url_results (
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

     facts_json            TEXT,
     psi_lcp_ms            INTEGER,
     psi_cls               REAL,
     psi_inp_ms            INTEGER,
     psi_perf_score        INTEGER,
     psi_fetched_at        TEXT,

     error                 TEXT,
     created_at            TEXT NOT NULL DEFAULT (datetime('now')),
     UNIQUE (url_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_res_scan_score  ON url_results(scan_id, score)`,
  `CREATE INDEX IF NOT EXISTS idx_res_scan_grade  ON url_results(scan_id, grade)`,
  `CREATE INDEX IF NOT EXISTS idx_res_scan_parity ON url_results(scan_id, parity_pct)`,
  `CREATE INDEX IF NOT EXISTS idx_res_title       ON url_results(scan_id, title)`,
  `CREATE INDEX IF NOT EXISTS idx_res_h1          ON url_results(scan_id, h1)`,
  // Column views: duplicate-description and response-code filters.
  `CREATE INDEX IF NOT EXISTS idx_res_desc        ON url_results(scan_id, meta_description)`,
  `CREATE INDEX IF NOT EXISTS idx_res_status      ON url_results(scan_id, http_status)`,

  `CREATE TABLE IF NOT EXISTS category_scores (
     id            INTEGER PRIMARY KEY AUTOINCREMENT,
     url_result_id INTEGER NOT NULL REFERENCES url_results(id) ON DELETE CASCADE,
     category      TEXT NOT NULL,
     earned        REAL NOT NULL,
     max           REAL NOT NULL,
     checks_json   TEXT NOT NULL DEFAULT '[]'
   )`,
  `CREATE INDEX IF NOT EXISTS idx_catscore_result ON category_scores(url_result_id)`,

  `CREATE TABLE IF NOT EXISTS bot_results (
     id               INTEGER PRIMARY KEY AUTOINCREMENT,
     scan_id          INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
     url_id           INTEGER NOT NULL REFERENCES urls(id)  ON DELETE CASCADE,
     bot_key          TEXT    NOT NULL REFERENCES bots(key),

     robots_verdict   TEXT NOT NULL CHECK (robots_verdict IN ('allowed','disallowed','no-robots')),
     matched_rule     TEXT,
     http_status      INTEGER,
     content_length   INTEGER,
     body_hash        TEXT,
     elapsed_ms       INTEGER,

     outcome          TEXT NOT NULL CHECK (outcome IN ('ok','blocked','blind','divergent','error','skipped')),
     content_blind    INTEGER NOT NULL DEFAULT 0,
     matches_baseline INTEGER NOT NULL DEFAULT 1,
     length_delta_pct REAL,
     flags_json       TEXT NOT NULL DEFAULT '[]',
     error            TEXT,
     UNIQUE (url_id, bot_key)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_botres_scan_bot ON bot_results(scan_id, bot_key, outcome)`,
  `CREATE INDEX IF NOT EXISTS idx_botres_url      ON bot_results(url_id)`,

  `CREATE TABLE IF NOT EXISTS resources (
     id             INTEGER PRIMARY KEY AUTOINCREMENT,
     scan_id        INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
     resource_url   TEXT NOT NULL,
     resource_type  TEXT NOT NULL,
     is_third_party INTEGER NOT NULL DEFAULT 0,
     robots_verdict TEXT,
     http_status    INTEGER,
     blocked        INTEGER NOT NULL DEFAULT 0,
     block_reason   TEXT,
     matched_rule   TEXT,
     bytes          INTEGER,
     checked_at     TEXT NOT NULL DEFAULT (datetime('now')),
     UNIQUE (scan_id, resource_url)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_resources_blocked ON resources(scan_id, blocked, resource_type)`,

  `CREATE TABLE IF NOT EXISTS url_resources (
     url_id      INTEGER NOT NULL REFERENCES urls(id)      ON DELETE CASCADE,
     resource_id INTEGER NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
     PRIMARY KEY (url_id, resource_id)
   )`,

  /**
   * The internal link graph. Every site-wide analysis a crawler is expected to
   * do — orphan pages, crawl depth, internal PageRank, "which pages link here" —
   * is a query over this table. Counts on url_results cannot answer any of them.
   *
   * `in_raw` records whether the link was present in the raw HTML: a link only
   * added by JavaScript does not exist for any AI crawler.
   */
  `CREATE TABLE IF NOT EXISTS links (
     id           INTEGER PRIMARY KEY AUTOINCREMENT,
     scan_id      INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
     from_url_id  INTEGER NOT NULL REFERENCES urls(id) ON DELETE CASCADE,
     to_url       TEXT NOT NULL,
     to_url_id    INTEGER,
     anchor       TEXT,
     nofollow     INTEGER NOT NULL DEFAULT 0,
     in_raw       INTEGER NOT NULL DEFAULT 1,
     UNIQUE (from_url_id, to_url)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_links_from   ON links(scan_id, from_url_id)`,
  `CREATE INDEX IF NOT EXISTS idx_links_to     ON links(scan_id, to_url)`,
  `CREATE INDEX IF NOT EXISTS idx_links_target ON links(scan_id, to_url_id)`,

  /** Per-URL graph metrics, computed in the cross-URL pass after every URL is done. */
  `CREATE TABLE IF NOT EXISTS url_graph (
     url_id        INTEGER PRIMARY KEY REFERENCES urls(id) ON DELETE CASCADE,
     scan_id       INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
     inlinks       INTEGER NOT NULL DEFAULT 0,
     inlinks_raw   INTEGER NOT NULL DEFAULT 0,
     outlinks      INTEGER NOT NULL DEFAULT 0,
     unique_anchors INTEGER NOT NULL DEFAULT 0,
     crawl_depth   INTEGER,
     link_score    REAL NOT NULL DEFAULT 0,
     duplicate_of  INTEGER,
     content_hash  TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_graph_scan  ON url_graph(scan_id, inlinks)`,
  `CREATE INDEX IF NOT EXISTS idx_graph_depth ON url_graph(scan_id, crawl_depth)`,
  `CREATE INDEX IF NOT EXISTS idx_graph_dupe  ON url_graph(scan_id, content_hash)`,

  `CREATE TABLE IF NOT EXISTS problems (
     id                 INTEGER PRIMARY KEY AUTOINCREMENT,
     scan_id            INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
     url_id             INTEGER NOT NULL REFERENCES urls(id)  ON DELETE CASCADE,
     code               TEXT NOT NULL,
     severity           TEXT NOT NULL CHECK (severity IN ('critical','high','medium','low')),
     category           TEXT NOT NULL,
     points_lost        REAL NOT NULL DEFAULT 0,
     evidence_json      TEXT NOT NULL DEFAULT '{}',
     affected_bots_json TEXT NOT NULL DEFAULT '[]',
     verify_verdict     TEXT,
     verify_json        TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_prob_scan_code ON problems(scan_id, code, severity)`,
  `CREATE INDEX IF NOT EXISTS idx_prob_url       ON problems(url_id)`,

  `CREATE TABLE IF NOT EXISTS scan_events (
     id      INTEGER PRIMARY KEY AUTOINCREMENT,
     scan_id INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
     ts      TEXT NOT NULL DEFAULT (datetime('now')),
     level   TEXT NOT NULL CHECK (level IN ('debug','info','warn','error')),
     stage   TEXT,
     url_id  INTEGER,
     event   TEXT,
     message TEXT NOT NULL,
     data    TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_events_scan ON scan_events(scan_id, id DESC)`,

  `CREATE TABLE IF NOT EXISTS log_analysis (
     id            INTEGER PRIMARY KEY AUTOINCREMENT,
     name          TEXT NOT NULL,
     source_file   TEXT NOT NULL,
     line_count    INTEGER NOT NULL DEFAULT 0,
     date_from     TEXT,
     date_to       TEXT,
     summary_json  TEXT,
     created_at    TEXT NOT NULL DEFAULT (datetime('now'))
   )`,

  `CREATE TABLE IF NOT EXISTS log_hits (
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
   )`,
  `CREATE INDEX IF NOT EXISTS idx_loghits_bot  ON log_hits(analysis_id, bot_key, verified)`,
  `CREATE INDEX IF NOT EXISTS idx_loghits_path ON log_hits(analysis_id, path)`,

  /**
   * Only used when the server is exposed beyond loopback. Passwords are stored
   * as scrypt hashes; nothing here holds a plaintext credential.
   */
  `CREATE TABLE IF NOT EXISTS users (
     username      TEXT PRIMARY KEY,
     password_hash TEXT NOT NULL,
     created_at    TEXT NOT NULL DEFAULT (datetime('now')),
     last_login_at TEXT
   )`,

  /** In SQLite rather than memory so a restart does not sign everyone out. */
  `CREATE TABLE IF NOT EXISTS sessions (
     id           TEXT PRIMARY KEY,
     username     TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
     csrf_token   TEXT NOT NULL,
     created_at   TEXT NOT NULL DEFAULT (datetime('now')),
     last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
     expires_at   TEXT NOT NULL,
     ip           TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user    ON sessions(username)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at)`,

  /** Failed attempts, counted per username *and* per IP — see checkLockout. */
  `CREATE TABLE IF NOT EXISTS login_failures (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     username   TEXT,
     ip         TEXT,
     at         TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_failures_at ON login_failures(at)`,

  /**
   * Outbound links live apart from `links`. That table is the internal graph —
   * every row must resolve to a crawled URL for depth and PageRank to mean
   * anything — while these point at hosts we do not own and only ever get a
   * status code.
   */
  `CREATE TABLE IF NOT EXISTS external_links (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     scan_id     INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
     from_url_id INTEGER NOT NULL REFERENCES urls(id)  ON DELETE CASCADE,
     to_url      TEXT NOT NULL,
     anchor      TEXT,
     nofollow    INTEGER NOT NULL DEFAULT 0,
     UNIQUE (from_url_id, to_url)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_extlinks_scan ON external_links(scan_id, to_url)`,

  /** One row per distinct external URL per scan — checked once, not once per link. */
  `CREATE TABLE IF NOT EXISTS external_link_results (
     scan_id    INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
     url        TEXT NOT NULL,
     status     INTEGER,
     error      TEXT,
     redirected INTEGER NOT NULL DEFAULT 0,
     final_url  TEXT,
     checked_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (scan_id, url)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_extresults_broken ON external_link_results(scan_id, status)`,
];

/**
 * Columns added after v1 shipped. Applied with ALTER TABLE when absent so an
 * existing database upgrades in place instead of needing a rebuild.
 */

export const ADDED_COLUMNS = [
  { table: 'url_results', column: 'facts_json', definition: 'TEXT' },
  { table: 'url_results', column: 'psi_lcp_ms', definition: 'INTEGER' },
  { table: 'url_results', column: 'psi_cls', definition: 'REAL' },
  { table: 'url_results', column: 'psi_inp_ms', definition: 'INTEGER' },
  { table: 'url_results', column: 'psi_perf_score', definition: 'INTEGER' },
  { table: 'url_results', column: 'psi_fetched_at', definition: 'TEXT' },
  { table: 'resources', column: 'matched_rule', definition: 'TEXT' },
  { table: 'scan_events', column: 'event', definition: 'TEXT' },
  // Independent re-verification of high-severity findings.
  { table: 'problems', column: 'verify_verdict', definition: 'TEXT' },
  { table: 'problems', column: 'verify_json', definition: 'TEXT' },
  // MinHash sketch of the readable text. An exact content_hash finds
  // byte-identical pages only; near-duplicates need estimated Jaccard over this.
  { table: 'url_graph', column: 'content_sketch', definition: 'TEXT' },
  { table: 'url_graph', column: 'near_duplicate_of', definition: 'INTEGER' },
  // Link-following crawl frontier. Depth was held only in memory, so a resumed
  // spider restarted every queued URL at depth 0 and crawled past maxDepth.
  { table: 'urls', column: 'discovery_depth', definition: 'INTEGER' },
  { table: 'urls', column: 'found_on_url_id', definition: 'INTEGER' },
  // Parsed /llms.txt result per domain, for the AI-visibility report.
  { table: 'domains', column: 'llms_txt_json', definition: 'TEXT' },
];
