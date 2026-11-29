import { describe, expect, it } from 'vitest';
import { buildCandidateWorkaround, reduceFailureInducingChanges } from '../../src/server/engine/reducer.js';

const verified = (changedFlags: string[]) => ({
  baseline: { classification: 'reproducible-success' as const, experimentIds: ['baseline-1', 'baseline-2'] as [string, string] },
  fullChangeSet: {
    classification: 'reproducible-failure' as const,
    experimentIds: ['failure-1', 'failure-2'] as [string, string],
    changedFlags,
    failureSignature: 'order-submit:Payment failed',
  },
});

describe('configuration reduction', () => {
  it('keeps non-cause proposed changes for the workaround candidate', () => {
    expect(buildCandidateWorkaround({ checkout_v2: true, tax_summary: true, gift_note: false }, ['tax_summary']))
      .toEqual({ checkout_v2: true, gift_note: false });
  });

  it('isolates a single problematic change from irrelevant flags', async () => {
    let id = 0;
    const result = await reduceFailureInducingChanges({
      changes: ['checkout_v2', 'tax_summary', 'gift_note'],
      budget: 12,
      preconditions: verified(['checkout_v2', 'tax_summary', 'gift_note']),
      test: async (subset) => ({
        subset,
        outcome: subset.includes('tax_summary') ? 'failure' : 'success',
        experimentId: `experiment-${++id}`,
        ...(subset.includes('tax_summary') ? { failureSignature: 'order-submit:Payment failed' } : {}),
      }),
    });
    expect(result.minimal).toEqual(['tax_summary']);
    expect(result.minimality).toBe('1-minimal');
    expect(result.trace.length).toBeGreaterThan(0);
    expect(result.trace.every((entry) => entry.subset.every((name) => ['checkout_v2', 'tax_summary', 'gift_note'].includes(name)))).toBe(true);
  });

  it('tests complementary subsets for a non-monotonic interaction', async () => {
    let id = 0;
    const result = await reduceFailureInducingChanges({
      changes: ['inline_comments', 'tax_summary', 'mention_delivery'],
      budget: 12,
      preconditions: verified(['inline_comments', 'tax_summary', 'mention_delivery']),
      test: async (subset) => ({
        subset,
        outcome: subset.includes('inline_comments') && subset.includes('mention_delivery') && !subset.includes('tax_summary') ? 'failure' : 'success',
        experimentId: `experiment-${++id}`,
        ...(subset.includes('inline_comments') && subset.includes('mention_delivery') && !subset.includes('tax_summary') ? { failureSignature: 'order-submit:Payment failed' } : {}),
      }),
    });
    expect(result.minimal).toEqual(['inline_comments', 'mention_delivery']);
    expect(result.minimality).toBe('1-minimal');
    expect(result.trace.some((entry) => entry.subset.length === 2 && entry.subset.includes('inline_comments') && entry.subset.includes('mention_delivery'))).toBe(true);
  });

  it('returns partial evidence when its experiment budget is exhausted', async () => {
    let id = 0;
    const result = await reduceFailureInducingChanges({
      changes: ['a', 'b', 'c', 'd', 'e', 'f'],
      budget: 1,
      preconditions: verified(['a', 'b', 'c', 'd', 'e', 'f']),
      test: async (subset) => ({ subset, outcome: 'success', experimentId: `experiment-${++id}` }),
    });
    expect(result.minimality).toBe('partial');
    expect(result.budgetExhausted).toBe(true);
    expect(result.trace).toHaveLength(1);
  });

  it('requires a verified passing baseline and an exact repeated failing set before claiming 1-minimality', async () => {
    await expect(reduceFailureInducingChanges({
      changes: ['one-flag'],
      budget: 4,
      preconditions: verified(['different-flag']),
      test: async (subset) => ({ subset, outcome: 'failure', experimentId: 'unused' }),
    })).rejects.toThrow(/exact repeated failing change set/);

    const result = await reduceFailureInducingChanges({
      changes: ['one-flag'],
      budget: 0,
      preconditions: verified(['one-flag']),
      test: async (subset) => ({ subset, outcome: 'failure', experimentId: 'unused' }),
    });
    expect(result.minimal).toEqual(['one-flag']);
    expect(result.minimality).toBe('1-minimal');
    expect(result.trace).toHaveLength(0);
  });

  it('does not isolate a different assertion failure as the reproduced target', async () => {
    let id = 0;
    const result = await reduceFailureInducingChanges({
      changes: ['checkout_v2', 'tax_summary'],
      budget: 8,
      preconditions: verified(['checkout_v2', 'tax_summary']),
      test: async (subset) => ({
        subset,
        outcome: 'failure',
        experimentId: `experiment-${++id}`,
        failureSignature: subset.includes('checkout_v2') ? 'inventory:Out of stock' : 'order-submit:Payment failed',
      }),
    });

    expect(result.minimality).toBe('partial');
    expect(result.trace[0]).toMatchObject({ outcome: 'inconclusive', failureSignature: 'inventory:Out of stock' });
    expect(result.trace[0]?.reason).toMatch(/not at the reproduced target failure/);
  });
});
