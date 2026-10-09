import { containsText } from '../util/text.js';
import { rendersJs } from './botProbe.js';
import { getConfig } from '../config.js';

const round1 = value => Math.round(value * 10) / 10;

/**
 * Fraction of the rendered page's most substantial paragraphs that also appear
 * in the raw HTML. Catches the case where raw and rendered word counts are
 * similar but the *actual article* is injected by JavaScript.
 */
export function mainContentInRaw(rawText, renderedParagraphs, { sample = 3 } = {}) {
  const top = (renderedParagraphs ?? []).slice(0, sample);
  if (!top.length) return { ratio: 1, found: 0, checked: 0 };
  const found = top.filter(paragraph => containsText(rawText, paragraph.text)).length;
  return { ratio: found / top.length, found, checked: top.length };
}

/**
 * The core diff. `parityPct` is raw word count over rendered word count — for
 * every AI crawler the raw HTML *is* the page, so a low number means the page
 * effectively does not exist for that entire tier.
 */
export function computeParity({ raw, rendered, rawTruncated = false, config = getConfig() } = {}) {
  if (!rendered) return null;
  // The raw body stopped at engine.maxBodyBytes — our download cap, not any
  // bot's. The words past the cut are unknown, so a ratio would be a confident
  // wrong number: an 8 MB server-rendered page came out as 54% "hybrid".
  // Unmeasured is the honest answer; LARGE_HTML still reports the size.
  if (rawTruncated) return null;

  const wordRaw = raw?.wordCount ?? 0;
  const wordRendered = rendered.wordCount ?? 0;

  // A rendered page with no readable content at all cannot be "missing" content
  // in raw; reporting 0% there would flag every legitimately empty page.
  const parityPct = wordRendered === 0 ? 100 : round1((wordRaw / wordRendered) * 100);

  const linkRaw = raw?.links?.sameOriginCount ?? 0;
  const linkRendered = rendered.links?.sameOriginCount ?? 0;
  const main = mainContentInRaw(raw?.text ?? '', rendered.paragraphs);

  const { parityPassPct, parityCsrPct } = config.scoring;
  const verdict = parityPct >= parityPassPct ? 'ssr' : parityPct >= parityCsrPct ? 'hybrid' : 'csr-only';

  return {
    wordRaw,
    wordRendered,
    parityPct,
    verdict,
    linkRaw,
    linkRendered,
    linkDelta: linkRendered - linkRaw,
    titleMatch: (raw?.title ?? null) === (rendered.title ?? null),
    h1Match: (raw?.h1 ?? null) === (rendered.h1 ?? null),
    jsonldRaw: raw?.jsonld?.length ?? 0,
    jsonldRendered: rendered.jsonld?.length ?? 0,
    mainInRawRatio: round1(main.ratio * 100) / 100,
    mainInRawFound: main.found,
    mainInRawChecked: main.checked,
  };
}

/** Bots that do not execute JavaScript inherit the csr-only verdict as blindness. */
export function isContentBlind(parity, bot) {
  if (!parity) return false;
  if (bot.probeMode === 'robots-only') return false;
  return parity.verdict === 'csr-only' && rendersJs(bot) === false;
}
