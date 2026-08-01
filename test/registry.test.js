import { describe, it, expect } from 'vitest';
import { loadRegistry, validateProfile, RegistryError, CONTROL_BOT_KEY, tierCounts, coreBotKeys } from '../src/bots/registry.js';
import { getConfig } from '../src/config.js';

const profiles = loadRegistry();
const config = getConfig();

describe('the 38 profiles', () => {
  it('has the documented tier split', () => {
    expect(tierCounts()).toEqual({ search: 15, ai: 17, social: 5, control: 1 });
    expect(profiles).toHaveLength(38);
  });

  it('has unique keys', () => {
    expect(new Set(profiles.map(p => p.key)).size).toBe(profiles.length);
  });

  it('substitutes the Chrome version and never hardcodes it', () => {
    const withChrome = profiles.filter(p => p.uaString?.includes('Chrome/'));
    expect(withChrome.length).toBeGreaterThan(5);
    for (const profile of withChrome) {
      expect(profile.uaString).toContain(`Chrome/${config.bots.chromeVersion}`);
      expect(profile.uaString).not.toContain('{CHROME}');
    }
  });

  it('gives every AI-tier profile rendersJS false or null', () => {
    // As of 2026 none of the AI crawlers executes JavaScript. This is the fact
    // the entire parity metric rests on.
    for (const profile of profiles.filter(p => p.tier === 'ai')) {
      expect(`${profile.key}=${profile.rendersJS}`).toBe(`${profile.key}=${profile.probeMode === 'robots-only' ? null : false}`);
      expect(profile.renderEngine).toBe('none');
    }
  });

  it('marks Yandex and Baidu partial but scores them as raw HTML', () => {
    for (const key of ['yandexbot', 'baiduspider']) {
      const profile = profiles.find(p => p.key === key);
      expect(profile.renderEngine).toBe('partial');
      expect(profile.rendersJS).toBe(false);
    }
  });

  it('keeps robots-only profiles free of a user agent', () => {
    const robotsOnly = profiles.filter(p => p.probeMode === 'robots-only');
    expect(robotsOnly.map(p => p.key)).toEqual(['google-extended', 'applebot-extended']);
    for (const profile of robotsOnly) {
      expect(profile.uaString).toBeNull();
      expect(profile.fallbackTokens.length).toBeGreaterThan(0);
    }
  });

  it('keeps the control profile enabled and always core', () => {
    const control = profiles.find(p => p.key === CONTROL_BOT_KEY);
    expect(control.enabled).toBe(true);
    expect(control.core).toBe(true);
    expect(control.robotsToken).toBe('*');
  });

  it('groups sortOrder by tier band', () => {
    const bands = { search: [10, 199], ai: [200, 399], social: [400, 499], control: [900, 999] };
    for (const profile of profiles) {
      const [min, max] = bands[profile.tier];
      expect(`${profile.key}:${profile.sortOrder >= min && profile.sortOrder <= max}`).toBe(`${profile.key}:true`);
    }
  });

  it('marks the operators with documented robots.txt violations', () => {
    const variable = profiles.filter(p => p.robotsCompliance === 'variable').map(p => p.key).sort();
    expect(variable).toEqual(['bytespider', 'ccbot', 'diffbot']);
  });

  it('names six core bots for standard mode', () => {
    expect(coreBotKeys().sort()).toEqual(
      ['bingbot-desktop', 'chrome-baseline', 'claudebot', 'googlebot-smartphone', 'gptbot', 'perplexitybot'],
    );
  });
});

describe('validation fails loudly', () => {
  const base = () => ({
    key: 'test-bot', name: 'Test', company: 'Test', tier: 'search',
    uaString: 'Test/1.0', robotsToken: 'Test', fallbackTokens: [],
    renderEngine: 'none', probeMode: 'http', robotsCompliance: 'none', sortOrder: 100,
  });

  const invalid = [
    ['a missing key', { key: undefined }],
    ['an unknown tier', { tier: 'nope' }],
    ['an empty robots token', { robotsToken: '' }],
    ['an unknown render engine', { renderEngine: 'webkit' }],
    ['an unknown probe mode', { probeMode: 'guess' }],
    ['no user agent on an http probe', { uaString: null }],
    ['a user agent on a robots-only probe', { probeMode: 'robots-only' }],
    ['fallbackTokens that are not an array', { fallbackTokens: 'Googlebot' }],
    ['a sortOrder outside its tier band', { sortOrder: 900 }],
  ];

  for (const [reason, patch] of invalid) {
    it(`rejects ${reason}`, () => {
      expect(() => validateProfile({ ...base(), ...patch }, new Set())).toThrow(RegistryError);
    });
  }

  it('rejects a duplicate key', () => {
    const seen = new Set();
    validateProfile(base(), seen);
    expect(() => validateProfile(base(), seen)).toThrow(/duplicate key/);
  });
});
