/**
 * Serialises data for embedding in a `<script type="application/json">` block.
 *
 * `</script` inside any crawled page title would close the block early and turn
 * scanned content into executable markup, so `<` is escaped at the JSON level —
 * still valid JSON, impossible to break out of. The Unicode line and paragraph
 * separators are escaped too: they terminate a line in JavaScript source but not
 * in JSON, so an unescaped one turns the island into a syntax error.
 *
 * The separators are built with fromCharCode rather than written as escapes so
 * that no editor or formatter can normalise them back into literal characters.
 */
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);

const ESCAPES = {
  '<': '\\u003c',
  [LINE_SEPARATOR]: '\\u2028',
  [PARAGRAPH_SEPARATOR]: '\\u2029',
};

const UNSAFE = new RegExp(`[<${LINE_SEPARATOR}${PARAGRAPH_SEPARATOR}]`, 'g');

export function jsonIsland(data) {
  return JSON.stringify(data).replace(UNSAFE, character => ESCAPES[character]);
}

export function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
