/**
 * Readability metrics computed from readable text alone — no dependency, no
 * network, no model.
 *
 * These are advisory only. Flesch was calibrated on English prose, so it says
 * nothing useful about a Japanese page or a pricing table, and the checks that
 * consume it are gated on having enough English-looking prose to be meaningful.
 */

const SENTENCE_SPLIT = /[.!?…]+[\s"')\]]+|[。！？]+/u;
const VOWEL_GROUPS = /[aeiouy]+/g;
const SILENT_E = /[^aeiou]e$/;

/** Latin letters as a share of all letters — a cheap "is this English prose" gate. */
function latinShare(text) {
  const letters = text.match(/\p{L}/gu);
  if (!letters || letters.length === 0) return 0;
  const latin = text.match(/[A-Za-z]/g);
  return (latin?.length ?? 0) / letters.length;
}

export function countSyllables(word) {
  const clean = word.toLowerCase().replace(/[^a-z]/g, '');
  if (clean.length <= 3) return clean.length ? 1 : 0;
  const trimmed = clean.replace(SILENT_E, match => match[0]);
  const groups = trimmed.match(VOWEL_GROUPS);
  return Math.max(1, groups?.length ?? 1);
}

export function splitSentences(text) {
  return text
    .split(SENTENCE_SPLIT)
    .map(sentence => sentence.trim())
    .filter(sentence => sentence.length > 1);
}

/**
 * Flesch Reading Ease. Above 60 is broadly "plain English"; below 30 reads like
 * a legal document. Returns null when the text is too short or not
 * predominantly Latin-script, because the formula would produce a confident
 * number from nothing.
 */
export function readability(text, { minWords = 120 } = {}) {
  const clean = String(text ?? '').trim();
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length < minWords) return null;
  if (latinShare(clean) < 0.6) return null;

  const sentences = splitSentences(clean);
  if (sentences.length < 3) return null;

  const syllables = words.reduce((sum, word) => sum + countSyllables(word), 0);
  const wordsPerSentence = words.length / sentences.length;
  const syllablesPerWord = syllables / words.length;
  const flesch = 206.835 - 1.015 * wordsPerSentence - 84.6 * syllablesPerWord;

  const longSentences = sentences.filter(sentence => sentence.split(/\s+/).filter(Boolean).length > 30);

  return {
    flesch: Number(Math.max(0, Math.min(100, flesch)).toFixed(1)),
    words: words.length,
    sentences: sentences.length,
    wordsPerSentence: Number(wordsPerSentence.toFixed(1)),
    syllablesPerWord: Number(syllablesPerWord.toFixed(2)),
    longSentences: longSentences.length,
    longestSentenceWords: sentences.reduce((max, sentence) => {
      const count = sentence.split(/\s+/).filter(Boolean).length;
      return count > max ? count : max;
    }, 0),
  };
}
