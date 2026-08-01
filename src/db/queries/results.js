import { getDb } from '../index.js';

const RESULT_COLUMNS = [
  'scan_id', 'url_id', 'score', 'raw_score', 'grade', 'blocked', 'block_reason',
  'http_status', 'final_url', 'redirect_chain_json', 'redirect_hops', 'content_type', 'response_headers_json',
  'ttfb_ms', 'dom_ready_ms', 'load_ms', 'total_ms',
  'raw_word_count', 'rendered_word_count', 'parity_pct', 'parity_verdict', 'raw_link_count', 'rendered_link_count',
  'title', 'title_rendered', 'h1', 'h1_count', 'meta_description', 'meta_robots', 'x_robots_tag',
  'canonical', 'canonical_state', 'hreflang_json', 'jsonld_json', 'in_sitemap',
  'css_total', 'css_blocked', 'js_total', 'js_blocked', 'img_total', 'img_no_alt',
  'console_errors', 'page_errors', 'render_fallback',
  'body_hash', 'screenshot_path', 'raw_html_path', 'rendered_html_path', 'facts_json', 'error',
];

const BOT_RESULT_COLUMNS = [
  'scan_id', 'url_id', 'bot_key', 'robots_verdict', 'matched_rule', 'http_status', 'content_length',
  'body_hash', 'elapsed_ms', 'outcome', 'content_blind', 'matches_baseline', 'length_delta_pct', 'flags_json', 'error',
];

let statements = null;

function prepared() {
  if (statements) return statements;
  const db = getDb();
  statements = {
    upsertResult: db.prepare(
      `INSERT INTO url_results (${RESULT_COLUMNS.join(', ')})
       VALUES (${RESULT_COLUMNS.map(c => '@' + c).join(', ')})
       ON CONFLICT (url_id) DO UPDATE SET ${RESULT_COLUMNS.filter(c => c !== 'url_id' && c !== 'scan_id')
        .map(c => `${c} = excluded.${c}`)
        .join(', ')}`,
    ),
    resultIdFor: db.prepare('SELECT id FROM url_results WHERE url_id = ?'),
    clearCategories: db.prepare('DELETE FROM category_scores WHERE url_result_id = ?'),
    insertCategory: db.prepare(
      `INSERT INTO category_scores (url_result_id, category, earned, max, checks_json)
       VALUES (@urlResultId, @category, @earned, @max, @checksJson)`,
    ),
    clearBots: db.prepare('DELETE FROM bot_results WHERE url_id = ?'),
    insertBot: db.prepare(
      `INSERT INTO bot_results (${BOT_RESULT_COLUMNS.join(', ')})
       VALUES (${BOT_RESULT_COLUMNS.map(c => '@' + c).join(', ')})`,
    ),
    clearProblems: db.prepare('DELETE FROM problems WHERE url_id = ?'),
    insertProblem: db.prepare(
      `INSERT INTO problems (scan_id, url_id, code, severity, category, points_lost, evidence_json, affected_bots_json)
       VALUES (@scanId, @urlId, @code, @severity, @category, @pointsLost, @evidenceJson, @affectedBotsJson)`,
    ),
    upsertResource: db.prepare(
      `INSERT INTO resources (scan_id, resource_url, resource_type, is_third_party, robots_verdict,
                              http_status, blocked, block_reason, matched_rule, bytes)
       VALUES (@scanId, @resourceUrl, @resourceType, @isThirdParty, @robotsVerdict,
               @httpStatus, @blocked, @blockReason, @matchedRule, @bytes)
       ON CONFLICT (scan_id, resource_url) DO UPDATE SET
         robots_verdict = excluded.robots_verdict,
         http_status = excluded.http_status,
         blocked = excluded.blocked,
         block_reason = excluded.block_reason,
         matched_rule = excluded.matched_rule,
         bytes = excluded.bytes`,
    ),
    resourceId: db.prepare('SELECT id FROM resources WHERE scan_id = ? AND resource_url = ?'),
    clearUrlResources: db.prepare('DELETE FROM url_resources WHERE url_id = ?'),
    linkResource: db.prepare('INSERT OR IGNORE INTO url_resources (url_id, resource_id) VALUES (?, ?)'),
    markUrlState: db.prepare('UPDATE urls SET state = ? WHERE id = ?'),
    bumpDone: db.prepare('UPDATE scans SET url_done = url_done + 1 WHERE id = ?'),
  };
  return statements;
}

export function resetStatements() {
  statements = null;
}

/**
 * The per-URL checkpoint, in one transaction and in the order parents-first.
 * `urls.state = 'done'` is inside the same transaction as the result insert, so
 * a kill -9 mid-write rolls back to `queued` and resume re-runs the URL cleanly
 * with no duplicates and no lost work.
 */
export function checkpointUrl({ scanId, urlId, resultRow, categories, botResults, problems, resources, state = 'done' }) {
  const db = getDb();
  const s = prepared();

  const run = db.transaction(() => {
    s.upsertResult.run({ ...resultRow, scan_id: scanId, url_id: urlId });
    const urlResultId = s.resultIdFor.get(urlId).id;

    s.clearCategories.run(urlResultId);
    for (const category of categories) {
      s.insertCategory.run({
        urlResultId,
        category: category.id,
        earned: category.earned,
        max: category.max,
        checksJson: JSON.stringify(category.checks),
      });
    }

    s.clearBots.run(urlId);
    for (const bot of botResults) {
      s.insertBot.run({
        scan_id: scanId,
        url_id: urlId,
        bot_key: bot.botKey,
        robots_verdict: bot.robotsVerdict,
        matched_rule: bot.matchedRule,
        http_status: bot.httpStatus,
        content_length: bot.contentLength,
        body_hash: bot.bodyHash,
        elapsed_ms: bot.elapsedMs,
        outcome: bot.outcome,
        content_blind: Number(!!bot.contentBlind),
        matches_baseline: Number(!!bot.matchesBaseline),
        length_delta_pct: bot.lengthDeltaPct,
        flags_json: JSON.stringify(bot.flags ?? []),
        error: bot.error ?? null,
      });
    }

    s.clearProblems.run(urlId);
    for (const problem of problems) {
      s.insertProblem.run({
        scanId,
        urlId,
        code: problem.code,
        severity: problem.severity,
        category: problem.category,
        pointsLost: problem.pointsLost,
        evidenceJson: JSON.stringify(problem.evidence ?? {}),
        affectedBotsJson: JSON.stringify(problem.affectedBots ?? []),
      });
    }

    s.clearUrlResources.run(urlId);
    for (const resource of resources ?? []) {
      s.upsertResource.run({
        scanId,
        resourceUrl: resource.url,
        resourceType: resource.type,
        isThirdParty: Number(!!resource.isThirdParty),
        robotsVerdict: resource.robotsVerdict ?? null,
        httpStatus: resource.status ?? null,
        blocked: Number(!!resource.blocked),
        blockReason: resource.blockReason ?? null,
        matchedRule: resource.matchedRule ?? null,
        bytes: resource.bytes ?? null,
      });
      const row = s.resourceId.get(scanId, resource.url);
      if (row) s.linkResource.run(urlId, row.id);
    }

    s.markUrlState.run(state, urlId);
    s.bumpDone.run(scanId);
  });

  run();
}

/** Rescore path: replaces score, categories and problems from stored facts, no crawling. */
export function rewriteScore({ scanId, urlId, scored }) {
  const db = getDb();
  const s = prepared();
  const run = db.transaction(() => {
    db.prepare(
      `UPDATE url_results SET score = @score, raw_score = @rawScore, grade = @grade,
                              blocked = @blocked, block_reason = @blockReason
       WHERE url_id = @urlId`,
    ).run({
      urlId,
      score: scored.score,
      rawScore: scored.rawScore,
      grade: scored.grade,
      blocked: Number(scored.blocked),
      blockReason: scored.blockReason,
    });

    const urlResultId = s.resultIdFor.get(urlId)?.id;
    if (!urlResultId) return;

    s.clearCategories.run(urlResultId);
    for (const category of scored.categories) {
      s.insertCategory.run({
        urlResultId,
        category: category.id,
        earned: category.earned,
        max: category.max,
        checksJson: JSON.stringify(category.checks),
      });
    }

    s.clearProblems.run(urlId);
    for (const problem of scored.problems) {
      s.insertProblem.run({
        scanId,
        urlId,
        code: problem.code,
        severity: problem.severity,
        category: problem.category,
        pointsLost: problem.pointsLost,
        evidenceJson: JSON.stringify(problem.evidence ?? {}),
        affectedBotsJson: JSON.stringify(problem.affectedBots ?? []),
      });
    }
  });
  run();
}

export function getResultRow(urlId) {
  return getDb().prepare('SELECT * FROM url_results WHERE url_id = ?').get(urlId) ?? null;
}

export function getCategories(urlResultId) {
  return getDb()
    .prepare('SELECT category, earned, max, checks_json FROM category_scores WHERE url_result_id = ? ORDER BY id')
    .all(urlResultId);
}

export function getBotResults(urlId) {
  return getDb()
    .prepare(
      `SELECT br.*, b.name, b.tier, b.render_engine, b.probe_mode
       FROM bot_results br JOIN bots b ON b.key = br.bot_key
       WHERE br.url_id = ? ORDER BY b.sort_order`,
    )
    .all(urlId);
}

export function getProblemRows(urlId) {
  return getDb().prepare('SELECT * FROM problems WHERE url_id = ? ORDER BY id').all(urlId);
}

export function getUrlResources(urlId) {
  return getDb()
    .prepare(
      `SELECT r.* FROM resources r
       JOIN url_resources ur ON ur.resource_id = r.id
       WHERE ur.url_id = ? ORDER BY r.blocked DESC, r.resource_type, r.resource_url`,
    )
    .all(urlId);
}

export function storedFacts(scanId) {
  return getDb()
    .prepare('SELECT url_id, facts_json FROM url_results WHERE scan_id = ? AND facts_json IS NOT NULL')
    .all(scanId);
}
