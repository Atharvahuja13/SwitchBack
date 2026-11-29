import { describe, expect, it } from 'vitest';
import { checkoutRemoteConfig, isSafeSampleAudienceQuery, sampleAudienceTraits } from '../../src/shared/audience';

describe('synthetic audience targeting and checkout remote configuration', () => {
  it('resets a sample to the standard cohort unless QA is explicitly selected', () => {
    expect(sampleAudienceTraits('http://127.0.0.1:4175/')).toEqual({ switchback_cohort: 'standard' });
    expect(sampleAudienceTraits('http://localhost:4175/?switchback_cohort=qa')).toEqual({ switchback_cohort: 'qa' });
  });
  it('does not invent identity traits for external applications or arbitrary input', () => {
    expect(sampleAudienceTraits('https://example.com/?switchback_cohort=qa')).toEqual({});
    expect(sampleAudienceTraits('http://127.0.0.1:8000/?switchback_cohort=qa')).toEqual({});
    expect(sampleAudienceTraits('bad')).toEqual({});
  });
  it('allows only the exact synthetic sample query in recordings', () => {
    expect(isSafeSampleAudienceQuery('http://127.0.0.1:4175/?switchback_cohort=qa')).toBe(true);
    for (const address of ['http://127.0.0.1:4175/?switchback_cohort=qa&token=secret', 'http://127.0.0.1:4175/?switchback_cohort=qa&switchback_cohort=standard', 'http://127.0.0.1:4175/?switchback_cohort=arbitrary', 'https://example.com/?switchback_cohort=qa']) expect(isSafeSampleAudienceQuery(address)).toBe(false);
  });
  it('uses typed remote values and rejects invalid rates or malformed configuration', () => {
    expect(checkoutRemoteConfig('{"taxRate":0.05,"delivery":"Preview delivery"}')).toEqual({ taxRate: 0.05, delivery: 'Preview delivery' });
    for (const value of [null, 'bad', '{}', '{"taxRate":-1,"delivery":"bad"}', '{"taxRate":2,"delivery":"bad"}']) {
      expect(checkoutRemoteConfig(value)).toEqual({ taxRate: 0.09, delivery: 'Standard delivery' });
    }
  });
});
