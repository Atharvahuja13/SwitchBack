import { expect, it } from 'vitest';
import { isTransientIdentityEvaluation } from '../../src/server/flagsmith/sdk-request';

it('allows only the expected transient synthetic SDK evaluation, not persistent traits or different identities', () => {
  const body = { identifier: 'switchback-qa', transient: true, traits: [{ trait_key: 'switchback_cohort', trait_value: 'qa' }] };
  const traits = { switchback_cohort: 'qa' };
  expect(isTransientIdentityEvaluation(body, traits, 'switchback-qa')).toBe(true);
  expect(isTransientIdentityEvaluation({ ...body, transient: false }, traits, 'switchback-qa')).toBe(false);
  expect(isTransientIdentityEvaluation({ ...body, identifier: 'real-user' }, traits)).toBe(false);
  expect(isTransientIdentityEvaluation(body, traits, 'switchback-other')).toBe(false);
  expect(isTransientIdentityEvaluation(body, { switchback_cohort: 'standard' }, 'switchback-qa')).toBe(false);
  expect(isTransientIdentityEvaluation({ ...body, extra: 'write' }, traits, 'switchback-qa')).toBe(false);
  expect(isTransientIdentityEvaluation({ ...body, traits: [...body.traits, ...body.traits] }, traits)).toBe(false);
});
