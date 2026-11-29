import { describe, expect, it } from 'vitest';
import { assertCandidateEvaluated, assertSafeOrigin, CandidateEvaluationError, isProductionEnvironmentName, isSandboxEnvironmentName, normalizeApiUrl, sanitizeError } from '../../src/server/flagsmith/client.js';

describe('Flagsmith connection safety', () => {
  it('normalizes the SDK API base to the documented /api/v1 path', () => {
    expect(normalizeApiUrl('http://localhost:8000/')).toBe('http://localhost:8000/api/v1');
    expect(normalizeApiUrl('https://flags.example.test/api/v1/')).toBe('https://flags.example.test/api/v1');
    expect(() => normalizeApiUrl('https://flags.example.test/?token=private')).toThrow(/query string/);
  });

  it('fails closed on production or unclear environment names', () => {
    expect(isProductionEnvironmentName('Production')).toBe(true);
    expect(isProductionEnvironmentName('test-production')).toBe(true);
    expect(isSandboxEnvironmentName('Switchback Sandbox')).toBe(true);
    expect(isSandboxEnvironmentName('Development')).toBe(true);
    expect(isSandboxEnvironmentName('Staging')).toBe(false);
  });

  it('allows loopback targets and rejects link-local metadata addresses', async () => {
    await expect(assertSafeOrigin('http://127.0.0.1:4175')).resolves.toBe('http://127.0.0.1:4175');
    await expect(assertSafeOrigin('http://169.254.169.254/latest/meta-data')).rejects.toThrow(/private network/);
    await expect(assertSafeOrigin('file:///etc/passwd')).rejects.toThrow(/HTTP and HTTPS/);
  });

  it('redacts API credentials from error text', () => {
    expect(sanitizeError(new Error('Request failed with Api-Key abcdef123456'))).toBe('Request failed with Api-Key [redacted]');
    expect(sanitizeError(new Error('https://example.test/flags?token=private'))).not.toContain('private');
  });

  it('treats a candidate masked by an identity override as inconclusive', () => {
    expect(() => assertCandidateEvaluated({ checkout_v2: true }, { checkout_v2: { enabled: false, value: null } }))
      .toThrow(CandidateEvaluationError);
  });
});
