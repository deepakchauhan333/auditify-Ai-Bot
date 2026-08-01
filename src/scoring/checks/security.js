/**
 * Security and transport hygiene.
 *
 * None of these move the 0–100 score — a page with no CSP is not less visible
 * to a crawler. They are here because this tool already holds every response
 * header and the full DOM, so reporting them costs one more pass over data that
 * has already been fetched, and because "the SEO crawler found our missing
 * HSTS" is a finding a team can act on the same day.
 */

const header = (facts, name) => facts.http?.headers?.[name] ?? null;

const isHttps = facts => String(facts.finalUrl ?? facts.url ?? '').startsWith('https:');

/** Version strings in Server / X-Powered-By hand an attacker the CVE list for free. */
const VERSIONED = /\d+\.\d+/;

export const SECURITY_CHECKS = [
  {
    code: 'INSECURE_PAGE',
    detect: facts => (isHttps(facts) ? null : { url: facts.finalUrl ?? facts.url }),
  },
  {
    code: 'NO_HSTS',
    detect: facts => {
      if (!isHttps(facts)) return null;
      const value = header(facts, 'strict-transport-security');
      if (!value) return {};
      const maxAge = /max-age=(\d+)/i.exec(value);
      // Under 180 days a browser's preload list will not accept the domain.
      return maxAge && Number(maxAge[1]) < 15552000 ? { header: value, maxAge: Number(maxAge[1]) } : null;
    },
  },
  {
    code: 'NO_XCTO',
    detect: facts => (/nosniff/i.test(header(facts, 'x-content-type-options') ?? '') ? null : {}),
  },
  {
    code: 'NO_FRAME_PROTECTION',
    detect: facts => {
      if (header(facts, 'x-frame-options')) return null;
      return /frame-ancestors/i.test(header(facts, 'content-security-policy') ?? '') ? null : {};
    },
  },
  {
    code: 'NO_CSP',
    detect: facts => (header(facts, 'content-security-policy') ? null : {}),
  },
  {
    code: 'NO_REFERRER_POLICY',
    detect: facts => (header(facts, 'referrer-policy') ? null : {}),
  },
  {
    code: 'NO_PERMISSIONS_POLICY',
    detect: facts => (header(facts, 'permissions-policy') ?? header(facts, 'feature-policy') ? null : {}),
  },
  {
    code: 'SERVER_VERSION_LEAK',
    detect: facts => {
      const leaked = ['server', 'x-powered-by', 'x-aspnet-version', 'x-generator']
        .map(name => [name, header(facts, name)])
        .filter(([, value]) => value && VERSIONED.test(value));
      return leaked.length ? { headers: Object.fromEntries(leaked) } : null;
    },
  },
  {
    code: 'INSECURE_COOKIES',
    detect: facts => {
      if (!isHttps(facts)) return null;
      const raw = facts.http?.setCookies ?? facts.http?.headers?.['set-cookie'];
      const cookies = Array.isArray(raw) ? raw : raw ? [raw] : [];
      if (!cookies.length) return null;

      const missing = cookies
        .map(cookie => {
          const name = String(cookie).split('=')[0]?.trim() ?? '?';
          const flags = [];
          if (!/;\s*secure/i.test(cookie)) flags.push('Secure');
          if (!/;\s*httponly/i.test(cookie)) flags.push('HttpOnly');
          if (!/;\s*samesite/i.test(cookie)) flags.push('SameSite');
          return flags.length ? { name, missing: flags } : null;
        })
        .filter(Boolean);
      return missing.length ? { cookies: missing.slice(0, 10) } : null;
    },
  },
  {
    code: 'UNSAFE_BLANK_LINKS',
    detect: facts => {
      const anchors = facts.raw?.signals?.anchors;
      if (!anchors?.blankUnsafe) return null;
      return { count: anchors.blankUnsafe, samples: anchors.blankUnsafeSamples };
    },
  },
  {
    code: 'PROTOCOL_RELATIVE_LINKS',
    detect: facts => {
      const count = facts.raw?.signals?.anchors?.protocolRelative ?? 0;
      return count ? { count } : null;
    },
  },
  {
    code: 'INSECURE_INTERNAL_LINKS',
    detect: facts => {
      const count = facts.raw?.signals?.anchors?.insecureInternal ?? 0;
      return count ? { count } : null;
    },
  },
  {
    code: 'INSECURE_FORM_ACTION',
    detect: facts => {
      const forms = facts.raw?.signals?.forms;
      return forms?.insecureAction ? { count: forms.insecureAction, total: forms.total } : null;
    },
  },
  {
    code: 'TLS_EXPIRING_SOON',
    detect: (facts, config) => {
      const days = facts.tls?.daysToExpiry;
      if (days === null || days === undefined) return null;
      // The scored TLS check already fires below certExpiryWarnDays; this is the
      // earlier, quieter warning that gives a team time to act.
      if (days <= config.scoring.certExpiryWarnDays) return null;
      return days <= config.scoring.certExpirySoonDays
        ? { daysToExpiry: days, issuer: facts.tls?.issuer ?? null }
        : null;
    },
  },
];
