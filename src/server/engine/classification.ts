import type { FailureClass } from '../../shared/contracts.js';

export type ObservedOutcome = 'failure' | 'success' | 'infrastructure' | 'inconclusive';

export function classifyOutcomes(outcomes: ObservedOutcome[]): FailureClass {
  if (outcomes.length === 0 || outcomes.every((item) => item === 'inconclusive')) return 'inconclusive';
  if (outcomes.some((item) => item === 'infrastructure')) return 'infrastructure-failure';
  const definite = outcomes.filter((item) => item === 'failure' || item === 'success');
  if (definite.length !== outcomes.length || definite.length === 0) return 'inconclusive';
  if (definite.every((item) => item === 'failure')) return 'reproducible-failure';
  if (definite.every((item) => item === 'success')) return 'reproducible-success';
  return 'intermittent';
}
