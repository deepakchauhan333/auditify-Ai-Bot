import {
  resolveLinkTargets, linkCounts, outlinkCounts, internalEdges, writeGraph,
} from '../db/queries/links.js';
import { getDb } from '../db/index.js';
import { getConfig } from '../config.js';
import { clusterNearDuplicates } from '../util/nearDuplicate.js';
import { logger } from '../util/logger.js';

/** Damping and iteration count for the internal link score — PageRank's classic values. */
const DAMPING = 0.85;
const ITERATIONS = 20;

/**
 * Breadth-first depth from the pages that were seeded rather than discovered.
 * "Clicks from an entry point" is the number a crawler's budget actually cares
 * about, and it is the number Screaming Frog reports as crawl depth.
 */
export function computeDepths(seedIds, edges, allIds) {
  const adjacency = new Map();
  for (const edge of edges) {
    if (!adjacency.has(edge.from_id)) adjacency.set(edge.from_id, []);
    adjacency.get(edge.from_id).push(edge.to_id);
  }

  const depth = new Map();
  let frontier = seedIds.filter(id => allIds.has(id));
  for (const id of frontier) depth.set(id, 0);

  let level = 0;
  while (frontier.length) {
    level++;
    const next = [];
    for (const id of frontier) {
      for (const target of adjacency.get(id) ?? []) {
        if (depth.has(target)) continue;
        depth.set(target, level);
        next.push(target);
      }
    }
    frontier = next;
  }
  return depth;
}

/**
 * Internal link score. This is PageRank over the site's own link graph — a
 * measure of which pages the site itself promotes. It says nothing about
 * external authority, which needs a link index this project deliberately does
 * not have.
 */
export function computeLinkScore(ids, edges) {
  if (!ids.length) return new Map();

  const outgoing = new Map();
  const incoming = new Map();
  for (const id of ids) {
    outgoing.set(id, 0);
    incoming.set(id, []);
  }
  for (const edge of edges) {
    if (!outgoing.has(edge.from_id) || !incoming.has(edge.to_id)) continue;
    outgoing.set(edge.from_id, outgoing.get(edge.from_id) + 1);
    incoming.get(edge.to_id).push(edge.from_id);
  }

  const base = 1 / ids.length;
  let rank = new Map(ids.map(id => [id, base]));

  for (let pass = 0; pass < ITERATIONS; pass++) {
    const next = new Map();
    // Rank held by pages with no outgoing links would otherwise leak out of the
    // system each pass; it is redistributed evenly instead.
    let dangling = 0;
    for (const id of ids) {
      if (outgoing.get(id) === 0) dangling += rank.get(id);
    }

    for (const id of ids) {
      let sum = 0;
      for (const source of incoming.get(id)) {
        const out = outgoing.get(source);
        if (out > 0) sum += rank.get(source) / out;
      }
      next.set(id, (1 - DAMPING) / ids.length + DAMPING * (sum + dangling / ids.length));
    }
    rank = next;
  }

  // Normalised to 0–100 against the strongest page, which is what a reader can
  // actually compare.
  const max = Math.max(...rank.values());
  const scaled = new Map();
  for (const [id, value] of rank) scaled.set(id, max > 0 ? Number(((value / max) * 100).toFixed(2)) : 0);
  return scaled;
}

/** Groups URLs whose readable content is byte-identical after normalisation. */
function duplicateGroups(rows) {
  const byHash = new Map();
  for (const row of rows) {
    if (!row.content_hash) continue;
    if (!byHash.has(row.content_hash)) byHash.set(row.content_hash, []);
    byHash.get(row.content_hash).push(row.url_id);
  }
  const duplicateOf = new Map();
  for (const ids of byHash.values()) {
    if (ids.length < 2) continue;
    // The lowest id is the canonical representative of the cluster.
    const [first, ...rest] = ids.sort((a, b) => a - b);
    for (const id of rest) duplicateOf.set(id, first);
  }
  return duplicateOf;
}

/**
 * The cross-URL graph pass. Runs once, after every URL has been crawled, because
 * none of it can be known while URLs are still in flight.
 */
export function buildSiteGraph(scanId) {
  const db = getDb();
  const started = performance.now();

  const resolved = resolveLinkTargets(scanId);

  const urls = db
    .prepare("SELECT id, source FROM urls WHERE scan_id = ? AND state = 'done'")
    .all(scanId);
  if (!urls.length) return { urls: 0, resolved, orphans: 0, maxDepth: null, duplicates: 0 };

  const ids = urls.map(row => row.id);
  const idSet = new Set(ids);
  // Anything the user supplied is an entry point; discovered URLs are not.
  const seedIds = urls.filter(row => row.source !== 'discovered').map(row => row.id);

  const edges = internalEdges(scanId).filter(edge => idSet.has(edge.from_id) && idSet.has(edge.to_id));
  const inbound = new Map(linkCounts(scanId).map(row => [row.urlId, row]));
  const outbound = new Map(outlinkCounts(scanId).map(row => [row.urlId, row.outlinks]));
  const depths = computeDepths(seedIds.length ? seedIds : ids.slice(0, 1), edges, idSet);
  const scores = computeLinkScore(ids, edges);

  const hashes = db
    .prepare('SELECT url_id, body_hash AS content_hash FROM url_results WHERE scan_id = ? AND body_hash IS NOT NULL')
    .all(scanId);
  const hashByUrl = new Map(hashes.map(row => [row.url_id, row.content_hash]));
  const duplicateOf = duplicateGroups(hashes);

  // Mirrors the bodyHash rule: a client-rendered page has no raw text to hash,
  // so its rendered text is the only meaningful source.
  const sketched = db
    .prepare(
      `SELECT url_id AS id,
              json_extract(facts_json, '$.raw.contentSketch')      AS rawSketch,
              json_extract(facts_json, '$.rendered.contentSketch') AS renderedSketch
       FROM url_results WHERE scan_id = ? AND facts_json IS NOT NULL`,
    )
    .all(scanId)
    .map(row => ({ id: row.id, sketch: row.rawSketch ?? row.renderedSketch }))
    .filter(row => typeof row.sketch === 'string');
  const sketchByUrl = new Map(sketched.map(row => [row.id, row.sketch]));

  // Exact duplicates are reported by their own finding; skipping them here
  // keeps one page from carrying two findings that say the same thing.
  const nearDuplicateOf = clusterNearDuplicates(sketched, {
    threshold: getConfig().scoring.nearDuplicateMinSimilarity,
    skip: new Set(duplicateOf.keys()),
  });

  const rows = ids.map(id => ({
    urlId: id,
    inlinks: inbound.get(id)?.inlinks ?? 0,
    inlinksRaw: inbound.get(id)?.inlinksRaw ?? 0,
    uniqueAnchors: inbound.get(id)?.uniqueAnchors ?? 0,
    outlinks: outbound.get(id) ?? 0,
    crawlDepth: depths.has(id) ? depths.get(id) : null,
    linkScore: scores.get(id) ?? 0,
    duplicateOf: duplicateOf.get(id) ?? null,
    contentHash: hashByUrl.get(id) ?? null,
    contentSketch: sketchByUrl.get(id) ?? null,
    nearDuplicateOf: nearDuplicateOf.get(id) ?? null,
  }));
  writeGraph(scanId, rows);

  const orphans = rows.filter(row => row.inlinks === 0).length;
  const depthValues = rows.map(row => row.crawlDepth).filter(value => value !== null);
  const summary = {
    urls: rows.length,
    resolved,
    edges: edges.length,
    orphans,
    nearDuplicates: nearDuplicateOf.size,
    unreachable: rows.filter(row => row.crawlDepth === null).length,
    maxDepth: depthValues.length ? Math.max(...depthValues) : null,
    duplicates: duplicateOf.size,
    durationMs: Math.round(performance.now() - started),
  };
  logger.info({ scanId, ...summary }, 'site graph built');
  return summary;
}
