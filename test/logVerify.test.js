import { describe, it, expect, vi, afterEach } from 'vitest';
import dns from 'node:dns/promises';
import { verifyByReverseDns, isNonPublicIp, VERDICTS } from '../src/logs/verify.js';

const GOOGLEBOT = '\\.googlebot\\.com$';
const dnsError = code => Object.assign(new Error(code), { code });

afterEach(() => vi.restoreAllMocks());

describe('verifyByReverseDns', () => {
  it('calls a claimed Googlebot with no PTR record at all spoofed', async () => {
    vi.spyOn(dns, 'reverse').mockRejectedValue(dnsError('ENOTFOUND'));
    const result = await verifyByReverseDns('203.0.113.7', GOOGLEBOT);
    expect(result.verdict).toBe(VERDICTS.SPOOFED);
    expect(result.reason).toBe('NO_PTR');
  });

  it('does not accuse anyone when DNS itself fails', async () => {
    vi.spyOn(dns, 'reverse').mockRejectedValue(dnsError('ETIMEOUT'));
    const result = await verifyByReverseDns('203.0.113.7', GOOGLEBOT);
    expect(result.verdict).toBe(VERDICTS.UNVERIFIED);
    expect(result.reason).toBe('DNS_ERROR');
  });

  it('leaves a proxy or load-balancer address unverified without a lookup', async () => {
    const reverse = vi.spyOn(dns, 'reverse');
    for (const ip of ['10.0.0.5', '192.168.1.20', '127.0.0.1', '172.20.3.4']) {
      expect((await verifyByReverseDns(ip, GOOGLEBOT)).reason).toBe('NON_PUBLIC_IP');
    }
    expect(reverse).not.toHaveBeenCalled();
  });

  it('calls a PTR outside the crawler domain spoofed', async () => {
    vi.spyOn(dns, 'reverse').mockResolvedValue(['host-7.cheap-vps.example']);
    expect((await verifyByReverseDns('203.0.113.7', GOOGLEBOT)).reason).toBe('HOSTNAME_MISMATCH');
  });

  it('verifies a PTR that resolves forward to the same address', async () => {
    vi.spyOn(dns, 'reverse').mockResolvedValue(['crawl-66-249-66-1.googlebot.com']);
    vi.spyOn(dns, 'resolve').mockResolvedValue(['66.249.66.1']);
    expect((await verifyByReverseDns('66.249.66.1', GOOGLEBOT)).verdict).toBe(VERDICTS.VERIFIED);
  });
});

describe('isNonPublicIp', () => {
  it('separates private ranges from public and documentation ones', () => {
    expect(isNonPublicIp('10.1.2.3')).toBe(true);
    expect(isNonPublicIp('::1')).toBe(true);
    expect(isNonPublicIp('66.249.66.1')).toBe(false);
    expect(isNonPublicIp('203.0.113.7')).toBe(false);
  });
});
