import { describe, expect, it } from 'vitest';
import { classifyOutcomes } from '../../src/server/engine/classification.js';

describe('failure classification', () => {
  it('requires repeated matching outcomes to call a result reproducible', () => {
    expect(classifyOutcomes(['failure', 'failure'])).toBe('reproducible-failure');
    expect(classifyOutcomes(['success', 'success'])).toBe('reproducible-success');
  });

  it('keeps mixed and non-browser results distinct', () => {
    expect(classifyOutcomes(['failure', 'success'])).toBe('intermittent');
    expect(classifyOutcomes(['infrastructure'])).toBe('infrastructure-failure');
    expect(classifyOutcomes(['inconclusive'])).toBe('inconclusive');
  });
});
