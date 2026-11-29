import type { CandidateMap } from '../../shared/contracts.js';

export type ReductionTrace = {
  subset: string[];
  outcome: 'failure' | 'success' | 'infrastructure' | 'inconclusive';
  experimentId: string;
  reason?: string;
  failureSignature?: string;
};

export type ReductionResult = {
  minimal: string[];
  minimality: '1-minimal' | 'partial' | 'not-isolated';
  trace: ReductionTrace[];
  budgetExhausted: boolean;
};

export type ReductionTest = (subset: string[]) => Promise<ReductionTrace>;

export type ReductionPreconditions = {
  baseline: {
    classification: 'reproducible-success';
    experimentIds: [string, string];
  };
  fullChangeSet: {
    classification: 'reproducible-failure';
    experimentIds: [string, string];
    changedFlags: string[];
    failureSignature: string;
  };
};

export function buildCandidateWorkaround(proposed: CandidateMap, failureInducing: string[]): CandidateMap {
  const cause = new Set(failureInducing);
  return Object.fromEntries(Object.entries(proposed).filter(([name]) => !cause.has(name)));
}

function chunks<T>(values: T[], count: number): T[][] {
  const result: T[][] = [];
  const size = Math.ceil(values.length / count);
  for (let i = 0; i < values.length; i += size) result.push(values.slice(i, i + size));
  return result;
}

/**
 * Classic delta debugging over changes from a known passing baseline.
 * It tests both chunks and their complements so it does not rely only on
 * removing one flag from the full failing set.
 */
export async function reduceFailureInducingChanges(input: {
  changes: string[];
  budget: number;
  preconditions: ReductionPreconditions;
  test: ReductionTest;
}): Promise<ReductionResult> {
  const all = [...new Set(input.changes)];
  if (all.length === 0) return { minimal: [], minimality: 'not-isolated', trace: [], budgetExhausted: false };
  const baselineIds = input.preconditions.baseline.experimentIds;
  const failureIds = input.preconditions.fullChangeSet.experimentIds;
  const confirmedNames = [...new Set(input.preconditions.fullChangeSet.changedFlags)].sort();
  const distinctEvidenceIds = new Set([...baselineIds, ...failureIds]);
  const expectedNames = [...all].sort();
  if (input.preconditions.baseline.classification !== 'reproducible-success' ||
      input.preconditions.fullChangeSet.classification !== 'reproducible-failure' ||
      !baselineIds[0] || !baselineIds[1] || baselineIds[0] === baselineIds[1] ||
      !failureIds[0] || !failureIds[1] || failureIds[0] === failureIds[1] ||
      distinctEvidenceIds.size !== 4 ||
      !input.preconditions.fullChangeSet.failureSignature ||
      confirmedNames.length !== expectedNames.length || confirmedNames.some((name, index) => name !== expectedNames[index])) {
    throw new Error('Reduction requires distinct experiment IDs for a reproducible passing baseline and the exact repeated failing change set.');
  }
  const trace: ReductionTrace[] = [];
  const cache = new Map<string, ReductionTrace>();
  const run = async (subset: string[]) => {
    const key = [...subset].sort().join('\u0000');
    const cached = cache.get(key);
    if (cached) return cached;
    if (trace.length >= input.budget) return null;
    const tested = await input.test([...subset]);
    const result = tested.outcome === 'failure' && tested.failureSignature !== input.preconditions.fullChangeSet.failureSignature
      ? {
          ...tested,
          outcome: 'inconclusive' as const,
          reason: `This subset failed at “${tested.failureSignature ?? 'an unidentified assertion'}”, not at the reproduced target failure “${input.preconditions.fullChangeSet.failureSignature}”.`,
        }
      : tested;
    cache.set(key, result);
    trace.push(result);
    return result;
  };

  let current = all;
  if (all.length === 0) return { minimal: [], minimality: 'not-isolated', trace, budgetExhausted: false };
  let granularity = 2;
  while (current.length >= 2) {
    if (trace.length >= input.budget) return { minimal: current, minimality: 'partial', trace, budgetExhausted: true };
    const parts = chunks(current, Math.min(granularity, current.length));
    let reduced = false;

    for (const part of parts) {
      const result = await run(part);
      if (!result) return { minimal: current, minimality: 'partial', trace, budgetExhausted: true };
      if (result.outcome === 'failure') {
        current = part;
        granularity = Math.max(2, granularity - 1);
        reduced = true;
        break;
      }
      if (result.outcome === 'infrastructure' || result.outcome === 'inconclusive') {
        return { minimal: current, minimality: 'partial', trace, budgetExhausted: false };
      }
    }
    if (reduced) continue;

    for (const part of parts) {
      const excluded = new Set(part);
      const complement = current.filter((item) => !excluded.has(item));
      if (complement.length === 0) continue;
      const result = await run(complement);
      if (!result) return { minimal: current, minimality: 'partial', trace, budgetExhausted: true };
      if (result.outcome === 'failure') {
        current = complement;
        granularity = Math.max(2, granularity - 1);
        reduced = true;
        break;
      }
      if (result.outcome === 'infrastructure' || result.outcome === 'inconclusive') {
        return { minimal: current, minimality: 'partial', trace, budgetExhausted: false };
      }
    }
    if (reduced) continue;
    if (granularity >= current.length) break;
    granularity = Math.min(current.length, granularity * 2);
  }

  return { minimal: current, minimality: current.length ? '1-minimal' : 'not-isolated', trace, budgetExhausted: false };
}
