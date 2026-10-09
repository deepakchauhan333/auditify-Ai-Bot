/**
 * Canvas cannot read CSS custom properties, so Chart.js needs literal hex.
 * This object mirrors `css/tokens.css` exactly and is the only place outside
 * that file where a colour literal is allowed. `test/tokens.test.js` asserts the
 * two stay in sync.
 *
 * Imported by the dashboard in the browser and by the standalone HTML report
 * generator in Node, so both render identical charts.
 */
export const TOKENS = {
  bg0: '#0B0D0F',
  bg1: '#12151A',
  bg2: '#191D24',
  bg3: '#212630',
  bg4: '#2A313D',

  line: '#262C36',
  lineStrong: '#333B48',
  lineFaint: '#1C212A',

  fg0: '#E8EDF4',
  fg1: '#9AA6B6',
  fg2: '#626D7D',
  fg3: '#414A57',

  ok: '#3DD68C',
  okDim: '#8BD450',
  warn: '#F5B544',
  warnHot: '#FF8A3D',
  bad: '#FF5C5C',
  crit: '#E0417A',

  tierRender: '#4DA3FF',
  tierPartial: '#F5B544',
  tierRaw: '#FF6B6B',

  accent: '#4DA3FF',
  accentDim: '#1E5A94',
};

/** Grade → colour, matching DESIGN.md §2's score mapping. */
export const GRADE_COLORS = {};

export const SEVERITY_COLORS = {};

/** Fixed segment order for the bot-matrix stacked bar. */
export const OUTCOME_COLORS = {};

export const OUTCOME_ORDER = ['ok', 'divergent', 'blind', 'blocked', 'error'];

export const ENGINE_COLORS = {};

// The derived maps are filled in place rather than reassigned, so modules that
// imported them before a theme sync still see the synced colours.
function deriveColorMaps() {
  Object.assign(GRADE_COLORS, {
    excellent: TOKENS.ok,
    good: TOKENS.okDim,
    'needs-work': TOKENS.warn,
    poor: TOKENS.warnHot,
    critical: TOKENS.bad,
  });
  Object.assign(SEVERITY_COLORS, {
    critical: TOKENS.bad,
    high: TOKENS.warnHot,
    medium: TOKENS.warn,
    low: TOKENS.fg1,
  });
  Object.assign(OUTCOME_COLORS, {
    ok: TOKENS.ok,
    divergent: TOKENS.warn,
    blind: TOKENS.tierRaw,
    blocked: TOKENS.bad,
    error: TOKENS.fg3,
  });
  Object.assign(ENGINE_COLORS, {
    chromium: TOKENS.tierRender,
    partial: TOKENS.tierPartial,
    none: TOKENS.tierRaw,
  });
}

deriveColorMaps();

/**
 * A theme stylesheet loaded after tokens.css can redefine any colour variable,
 * but canvas charts and inline styles read TOKENS. Pulling the live values in
 * once at startup keeps them in step with whichever theme is active, without a
 * second hand-maintained palette per theme. Only 6-digit hex is accepted
 * because callers append an alpha byte (`${colour}1f`).
 */
export function syncTokensFromCss(readVar) {
  for (const key of Object.keys(TOKENS)) {
    const cssName = `--${key.replace(/([a-z])([A-Z0-9])/g, '$1-$2').toLowerCase()}`;
    const value = readVar(cssName).trim();
    if (/^#[0-9a-f]{6}$/i.test(value)) TOKENS[key] = value;
  }
  deriveColorMaps();
}

export function gradeOf(score) {
  if (score >= 90) return 'excellent';
  if (score >= 75) return 'good';
  if (score >= 50) return 'needs-work';
  if (score >= 25) return 'poor';
  return 'critical';
}
