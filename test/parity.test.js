import { describe, it, expect } from 'vitest';
import { computeParity, isContentBlind } from '../src/engine/parity.js';

const config = { scoring: { parityPassPct: 70, parityCsrPct: 30 } };
const page = words => ({ wordCount: words, title: 'T', h1: 'H', links: { sameOriginCount: 5 }, jsonld: [], text: '', paragraphs: [] });

describe('computeParity', () => {
  it('calls a page server-rendered when raw holds the rendered words', () => {
    const parity = computeParity({ raw: page(500), rendered: page(500), config });
    expect(parity.parityPct).toBe(100);
    expect(parity.verdict).toBe('ssr');
  });

  it('calls it hybrid between the two thresholds', () => {
    const parity = computeParity({ raw: page(250), rendered: page(500), config });
    expect(parity.parityPct).toBe(50);
    expect(parity.verdict).toBe('hybrid');
  });

  it('calls it client-rendered when raw is nearly empty', () => {
    const parity = computeParity({ raw: page(0), rendered: page(351), config });
    expect(parity.parityPct).toBe(0);
    expect(parity.verdict).toBe('csr-only');
  });

  it('does not report missing content for a page that renders no words at all', () => {
    expect(computeParity({ raw: page(0), rendered: page(0), config }).parityPct).toBe(100);
  });

  it('leaves parity unmeasured when the raw download hit the size cap', () => {
    // Words past the cut are unknown, so no ratio — and no AI bot is called blind.
    const parity = computeParity({ raw: page(2700), rendered: page(5000), rawTruncated: true, config });
    expect(parity).toBeNull();
    expect(isContentBlind(parity, { probeMode: 'http', rendersJS: false })).toBe(false);
  });

  it('is unmeasured in quick mode, where nothing renders', () => {
    expect(computeParity({ raw: page(100), rendered: null, config })).toBeNull();
  });
});
