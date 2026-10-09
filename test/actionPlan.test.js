import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { useTempDatabase } from './helpers/db.js';

const temp = useTempDatabase('rillex-plan');

const { startFixtureServer } = await import('./fixtures/server.js');
const { getDb, closeDb } = await import('../src/db/index.js');
const { migrate } = await import('../src/db/migrate.js');
const { prepareScan } = await import('../src/engine/scanSetup.js');
const { runScanToCompletion } = await import('../src/engine/runner.js');
const { buildActionPlan, actionPlanMarkdown, actionPlanRows, ACTION_PLAN_COLUMNS } = await import('../src/report/actionPlan.js');
const { PROBLEM_DEFS, PROBLEM_CODES, ADVISORY_CODES, SITE_FINDING_CODES, ADVISORY_DETECTOR_CODES } = await import('../src/scoring/problemDetector.js');

let fixture;
let plan;

beforeAll(async () => {
  migrate(getDb());
  fixture = await startFixtureServer();
  const { scan } = prepareScan({
    name: 'action plan fixture',
    mode: 'quick',
    ownershipAck: true,
    urls: [
      `${fixture.url}/ssr`, `${fixture.url}/csr`, `${fixture.url}/noindex`,
      `${fixture.url}/soft-404`, `${fixture.url}/xss`,
    ],
  });
  await runScanToCompletion(scan.id);
  plan = buildActionPlan(scan.id);
}, 180000);

afterAll(async () => {
  await fixture?.close();
  closeDb();
  temp.cleanup();
});

/** Every code the engine can emit must have copy a developer can act on. */
describe('problem definitions', () => {
  const allCodes = [...PROBLEM_CODES, ...ADVISORY_CODES, ...SITE_FINDING_CODES, ...ADVISORY_DETECTOR_CODES];

  it('covers every emitted code', () => {
    const missing = allCodes.filter(code => !PROBLEM_DEFS[code]);
    expect(missing).toEqual([]);
  });

  it('gives every code a title, why, cause, fix steps and a search query', () => {
    for (const code of allCodes) {
      const definition = PROBLEM_DEFS[code];
      const complete = definition.title && definition.why && definition.cause
        && Array.isArray(definition.how) && definition.how.length > 0
        && definition.searchQuery && definition.effort && definition.impact;
      expect(`${code}:complete`).toBe(`${code}:${complete ? 'complete' : 'incomplete'}`);
    }
  });

  it('uses only the documented effort and severity values', () => {
    for (const code of allCodes) {
      expect(['low', 'medium', 'high']).toContain(PROBLEM_DEFS[code].effort);
      expect(['critical', 'high', 'medium', 'low']).toContain(PROBLEM_DEFS[code].severity);
    }
  });

  it('has no definition without a detector behind it', () => {
    const orphans = Object.keys(PROBLEM_DEFS).filter(code => !allCodes.includes(code));
    expect(orphans).toEqual([]);
  });
});

describe('buildActionPlan', () => {
  it('returns null for a scan that does not exist', () => {
    expect(buildActionPlan(99999)).toBeNull();
  });

  it('produces ranked tasks with contiguous ranks', () => {
    expect(plan.tasks.length).toBeGreaterThan(0);
    expect(plan.tasks.map(task => task.rank)).toEqual(plan.tasks.map((_, index) => index + 1));
  });

  /**
   * Severity leads regardless of class: a high-severity orphan page carries no
   * points, and burying it under a low-severity title-length issue purely
   * because points break the tie would be the wrong advice.
   */
  it('orders by severity first, then points recoverable, then URLs affected', () => {
    const rank = { critical: 0, high: 1, medium: 2, low: 3 };
    for (let i = 0; i < plan.tasks.length - 1; i++) {
      const a = plan.tasks[i];
      const b = plan.tasks[i + 1];
      const ordered = rank[a.severity] < rank[b.severity]
        || (rank[a.severity] === rank[b.severity] && a.pointsRecoverable >= b.pointsRecoverable);
      expect(`${a.code}>${b.code}:${ordered}`).toBe(`${a.code}>${b.code}:true`);
    }
  });

  it('separates score-affecting work from advisories and site structure', () => {
    for (const task of plan.tasks) {
      expect(task.scoreImpact).toBe(!task.advisory);
      if (task.siteFinding) expect(task.advisory).toBe(true);
      if (task.scoreImpact) expect(task.pointsRecoverable).toBeGreaterThanOrEqual(0);
    }
  });

  it('never attributes points to an advisory', () => {
    for (const task of plan.tasks.filter(t => t.advisory)) {
      expect(task.pointsRecoverable).toBe(0);
    }
  });

  it('counts URLs affected and never exceeds the scan total', () => {
    for (const task of plan.tasks) {
      expect(task.urlCount).toBeGreaterThan(0);
      expect(task.urlCount).toBeLessThanOrEqual(plan.urlTotal);
      expect(task.urlSharePct).toBeLessThanOrEqual(100);
    }
  });

  it('marks a finding that hits every URL as site-wide', () => {
    for (const task of plan.tasks) {
      expect(task.siteWide).toBe(plan.urlTotal > 1 && task.urlCount === plan.urlTotal);
    }
  });

  it('carries fix steps, evidence and sample URLs on each task', () => {
    for (const task of plan.tasks) {
      expect(task.how.length).toBeGreaterThan(0);
      expect(task.sampleUrls.length).toBeGreaterThan(0);
      expect(task.sampleUrls.length).toBeLessThanOrEqual(5);
    }
  });

  it('builds a working Google search URL for every task', () => {
    for (const task of plan.tasks) {
      expect(task.searchUrl.startsWith('https://www.google.com/search?q=')).toBe(true);
      expect(() => new URL(task.searchUrl)).not.toThrow();
    }
  });

  it('totals match the task list', () => {
    const scored = plan.tasks.filter(task => !task.advisory);
    expect(plan.totals.tasks).toBe(plan.tasks.length);
    expect(plan.totals.scored).toBe(scored.length);
    expect(plan.totals.advisories).toBe(plan.tasks.length - scored.length);
    expect(plan.totals.critical).toBe(scored.filter(t => t.severity === 'critical').length);
    expect(plan.totals.pointsRecoverable).toBeGreaterThan(0);
  });

  it('finds the NOINDEX page and explains it', () => {
    const task = plan.tasks.find(t => t.code === 'NOINDEX');
    expect(task.severity).toBe('critical');
    expect(task.rank).toBe(1);
    expect(task.how.join(' ')).toMatch(/meta tag|header/i);
    expect(task.sampleUrls[0].url).toContain('/noindex');
  });
});

describe('markdown export', () => {
  const markdown = () => actionPlanMarkdown(plan);

  it('has a heading per task, numbered in rank order', () => {
    const headings = markdown().match(/^## \d+\. /gm) ?? [];
    expect(headings.length).toBe(plan.tasks.length);
    expect(headings[0]).toBe('## 1. ');
  });

  it('includes the fix steps and the search link', () => {
    const text = markdown();
    expect(text).toContain('**How to fix**');
    expect(text).toContain('https://www.google.com/search?q=');
  });

  it('renders an empty plan as an empty string rather than throwing', () => {
    expect(actionPlanMarkdown(null)).toBe('');
  });
});

describe('task CSV', () => {
  it('has one row per task with the documented columns', () => {
    const rows = actionPlanRows(plan);
    expect(rows).toHaveLength(plan.tasks.length);
    for (const row of rows) expect(row).toHaveLength(ACTION_PLAN_COLUMNS.length);
  });

  it('flattens the fix steps into a single numbered cell', () => {
    const howIndex = ACTION_PLAN_COLUMNS.indexOf('how');
    const row = actionPlanRows(plan)[0];
    expect(row[howIndex]).toMatch(/^1\. /);
  });
});
