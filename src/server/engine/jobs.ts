import { randomUUID } from 'node:crypto';
import { relative, resolve } from 'node:path';
import type { Browser } from '@playwright/test';
import type { CandidateMap, Experiment, Journey, WorkspaceStatus } from '../../shared/contracts.js';
import type { FlagsmithConnection } from '../flagsmith/client.js';
import { listFeatureStates, toFlagMap } from '../flagsmith/client.js';
import { getResourceUsage, getStoreSummary, listJobSnapshots, saveExperiment, saveJobSnapshot } from '../store.js';
import { readMutationLease } from '../flagsmith/mutation-lease.js';
import type { ExperimentInput, InvestigationInput } from '../validation.js';
import { classifyOutcomes, type ObservedOutcome } from './classification.js';
import { buildCandidateWorkaround, reduceFailureInducingChanges, type ReductionResult } from './reducer.js';
import { launchBrowser, runReplay, setReproducibility } from './runner.js';

export type JobType = 'replay' | 'investigation';
export type JobStatus = 'queued' | 'running' | 'complete' | 'partial' | 'failed' | 'cancelled';
export type JobEvent = {
  seq: number;
  at: string;
  kind: 'started' | 'baseline' | 'experiment' | 'finding' | 'finished' | 'error';
  message: string;
  experimentId?: string;
  subset?: string[];
  outcome?: ObservedOutcome;
};
export type Job = {
  id: string;
  type: JobType;
  status: JobStatus;
  startedAt: string;
  finishedAt: string | null;
  experimentIds: string[];
  events: JobEvent[];
  summary: string | null;
  reduction: ReductionResult | null;
  workaround: { status: 'verified' | 'failed' | 'inconclusive'; changedFlags: string[]; experimentIds: string[]; summary: string } | null;
  controller: AbortController;
};

const jobs = new Map<string, Job>();
let activeMutation: Promise<unknown> = Promise.resolve();
let activeSandboxOperations = 0;

function snapshot(job: Job): Omit<Job, 'controller'> {
  const { controller: _controller, ...value } = job;
  return value;
}

function persist(job: Job): void {
  saveJobSnapshot(snapshot(job));
}

for (const saved of listJobSnapshots<Omit<Job, 'controller'>>()) {
  const recovered: Job = { ...saved, controller: new AbortController() };
  if (recovered.status === 'queued' || recovered.status === 'running') {
    recovered.status = 'partial';
    recovered.finishedAt = new Date().toISOString();
    recovered.summary = 'Switchback stopped during this run. Reconnect to the same sandbox so any pending configuration change can be restored before starting another run.';
    recovered.events.push({
      seq: recovered.events.length + 1,
      at: recovered.finishedAt,
      kind: 'error',
      message: recovered.summary,
    });
    persist(recovered);
  }
  jobs.set(recovered.id, recovered);
}

function enqueueSandbox<T>(task: () => Promise<T>): Promise<T> {
  const execute = async () => {
    activeSandboxOperations += 1;
    try { return await task(); }
    finally { activeSandboxOperations -= 1; }
  };
  const next = activeMutation.then(execute, execute);
  activeMutation = next.catch(() => undefined);
  return next;
}

export function withSandboxLock<T>(task: () => Promise<T>): Promise<T> { return enqueueSandbox(task); }
export function hasActiveSandboxOperation(): boolean { return activeSandboxOperations > 0; }

function makeJob(type: JobType): Job {
  const job: Job = {
    id: randomUUID(), type, status: 'queued', startedAt: new Date().toISOString(), finishedAt: null,
    experimentIds: [], events: [], summary: null, reduction: null, workaround: null, controller: new AbortController(),
  };
  jobs.set(job.id, job);
  persist(job);
  return job;
}

function sameCandidate(left: CandidateMap, right: CandidateMap): boolean {
  const entries = (candidate: CandidateMap) => Object.entries(candidate).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries(left)) === JSON.stringify(entries(right));
}

function addEvent(job: Job, event: Omit<JobEvent, 'seq' | 'at'>): void {
  job.events.push({ ...event, seq: job.events.length + 1, at: new Date().toISOString() });
  persist(job);
}

export function getJob(id: string): Omit<Job, 'controller'> | null {
  const job = jobs.get(id);
  if (!job) return null;
  return snapshot(job);
}

export function cancelJob(id: string): boolean {
  const job = jobs.get(id);
  if (!job || !['queued', 'running'].includes(job.status)) return false;
  job.controller.abort();
  addEvent(job, { kind: 'finding', message: 'Cancellation requested. The active browser context will close and sandbox state will be restored.' });
  return true;
}

export function listJobs(): Array<Omit<Job, 'controller'>> {
  // Snapshots are loaded newest-first from SQLite, and new jobs are appended
  // to the map. Keep the API order consistently newest-first in both cases.
  return [...jobs.keys()].map((id) => getJob(id)!).sort((left, right) => right.startedAt.localeCompare(left.startedAt));
}

export function clearFinishedJobs(): void {
  for (const [id, job] of jobs) {
    if (!['queued', 'running'].includes(job.status)) jobs.delete(id);
  }
}

export async function shutdownJobs(): Promise<void> {
  for (const job of jobs.values()) {
    if (job.status === 'queued' || job.status === 'running') job.controller.abort();
  }
  await activeMutation;
}

function finalize(job: Job, status: JobStatus, summary: string): void {
  job.status = job.controller.signal.aborted ? 'cancelled' : status;
  job.summary = job.controller.signal.aborted ? 'Run cancelled. Any required sandbox recovery is shown in Settings.' : summary;
  job.finishedAt = new Date().toISOString();
  addEvent(job, { kind: 'finished', message: job.summary });
}

function createExperimentRunner(connection: FlagsmithConnection, journey: Journey, job: Job, identity: string, browser: Browser) {
  return async (candidate: CandidateMap, parentId: string | null, repeatOf?: Experiment): Promise<{ experiment: Experiment; outcome: ObservedOutcome }> => {
    const states = await listFeatureStates(connection);
    const result = await runReplay(browser, {
      connection,
      initialStates: states,
      journey,
      candidate,
      identity,
      investigationId: job.id,
      parentId,
      signal: job.controller.signal,
      repeatIds: repeatOf ? [repeatOf.id] : [],
    });
    if (repeatOf) result.experiment = setReproducibility(result.experiment, [repeatOf], result.outcome);
    saveExperiment(result.experiment);
    job.experimentIds.push(result.experiment.id);
    addEvent(job, {
      kind: 'experiment',
      message: `${result.experiment.status === 'failed' ? 'Failure assertion did not pass' : result.experiment.status === 'passed' ? 'Journey assertions passed' : 'Execution did not produce a conclusive browser result'}.`,
      experimentId: result.experiment.id,
      subset: result.experiment.changedFlags,
      outcome: result.outcome,
    });
    return result;
  };
}

function saveReproducibilityPair(first: Experiment, secondResult: { experiment: Experiment; outcome: ObservedOutcome }): Experiment {
  void first;
  void secondResult.outcome;
  // The second record is classified and linked before it is inserted.
  return secondResult.experiment;
}

export function startReplay(connection: FlagsmithConnection, journey: Journey, input: ExperimentInput): Job {
  const job = makeJob('replay');
  void enqueueSandbox(async () => {
    job.status = 'running';
    addEvent(job, { kind: 'started', message: 'Starting a real Flagsmith evaluation and isolated Playwright browser context.' });
    let browser: Browser | null = null;
    try {
      if (job.controller.signal.aborted) {
        finalize(job, 'cancelled', 'Replay cancelled before a browser was started.');
        return;
      }
      browser = await launchBrowser();
      const run = createExperimentRunner(connection, journey, job, input.identity, browser);
      const result = await run(input.candidate, input.parentId ?? null);
      const summary = result.outcome === 'failure'
        ? 'The recorded journey ran and at least one failure assertion did not pass.'
        : result.outcome === 'success'
          ? 'The recorded journey ran and all configured assertions passed.'
          : result.experiment.error ?? 'The run was inconclusive.';
      finalize(job, result.outcome === 'infrastructure' ? 'failed' : result.outcome === 'inconclusive' ? 'partial' : 'complete', summary);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Experiment could not run.';
      finalize(job, job.controller.signal.aborted ? 'cancelled' : 'failed', message);
      addEvent(job, { kind: 'error', message });
    } finally {
      await browser?.close().catch(() => undefined);
    }
  });
  return job;
}

function sameFailure(left: Experiment, right: Experiment): boolean {
  return left.status === 'failed' && right.status === 'failed' && !!left.failureSignature && left.failureSignature === right.failureSignature;
}

function pairClassification(first: Experiment, second: Experiment): ReturnType<typeof classifyOutcomes> {
  const left: ObservedOutcome = first.status === 'passed' ? 'success' : first.status === 'failed' ? 'failure' : first.error?.startsWith('Critical restore failure:') ? 'infrastructure' : 'inconclusive';
  const right: ObservedOutcome = second.status === 'passed' ? 'success' : second.status === 'failed' ? 'failure' : second.error?.startsWith('Critical restore failure:') ? 'infrastructure' : 'inconclusive';
  if (left === 'failure' && right === 'failure' && !sameFailure(first, second)) return 'intermittent';
  return classifyOutcomes([left, right]);
}

export function startInvestigation(connection: FlagsmithConnection, journey: Journey, input: InvestigationInput): Job {
  const job = makeJob('investigation');
  void enqueueSandbox(async () => {
    job.status = 'running';
    addEvent(job, { kind: 'started', message: 'Checking the known-good configuration before testing candidate flag changes.' });
    let browser: Browser | null = null;
    let executed = 0;
    try {
      const initialStates = await listFeatureStates(connection);
      const base = toFlagMap(initialStates);
      for (const name of input.changedFlags) {
        if (!base[name]) throw new Error(`“${name}” is not a default feature in the connected sandbox.`);
      }
      const target = Object.fromEntries(input.changedFlags.map((name) => [name, !base[name].enabled]));
      if (job.controller.signal.aborted) {
        finalize(job, 'cancelled', 'Investigation cancelled before a browser was started.');
        return;
      }
      browser = await launchBrowser();
      const run = createExperimentRunner(connection, journey, job, input.identity, browser);
      const runAndCount = async (candidate: CandidateMap, parent: string | null, repeatOf?: Experiment) => {
        if (executed >= input.maxExperiments) throw new Error('Experiment budget exhausted.');
        executed += 1;
        return run(candidate, parent, repeatOf);
      };

      // The starting configuration must pass twice before it can serve as a control.
      const baseRun1 = await runAndCount({}, null);
      if (baseRun1.outcome !== 'success') {
        finalize(job, baseRun1.outcome === 'infrastructure' ? 'failed' : 'partial', 'The initial baseline execution did not pass, so it cannot be used as a known-good configuration.');
        return;
      }
      const baseRun2 = await runAndCount({}, baseRun1.experiment.id, baseRun1.experiment);
      if (baseRun2.outcome !== 'success') {
        finalize(job, baseRun2.outcome === 'infrastructure' ? 'failed' : 'partial', 'The baseline was unstable or inconclusive; candidate search stopped.');
        return;
      }
      const baseClassification = pairClassification(baseRun1.experiment, baseRun2.experiment);
      if (baseClassification !== 'reproducible-success') {
        finalize(job, 'partial', `Baseline classification was ${baseClassification}; search stopped.`);
        return;
      }
      addEvent(job, { kind: 'baseline', message: 'Baseline was executed twice with all success assertions passing.', experimentId: baseRun2.experiment.id });
      const baselineConfirmed = saveReproducibilityPair(baseRun1.experiment, baseRun2);
      let lastFailureId: string | null = null;

      if (executed + 2 > input.maxExperiments) {
        finalize(job, 'partial', 'The baseline passed, but the budget is too small to verify the full candidate configuration twice.');
        return;
      }

      // Establish that all selected changes reproduce the same failure twice.
      const full1 = await runAndCount(target, baselineConfirmed.id);
      const full2 = await runAndCount(target, full1.experiment.id, full1.experiment);
      addEvent(job, { kind: 'finding', message: 'The full proposed change set was run twice.', experimentId: full2.experiment.id, subset: input.changedFlags });
      if (full1.outcome !== 'failure' || full2.outcome !== 'failure' || !sameFailure(full1.experiment, full2.experiment)) {
        const classification = pairClassification(full1.experiment, full2.experiment);
        const second = saveReproducibilityPair(full1.experiment, full2);
        finalize(job, classification === 'infrastructure-failure' ? 'failed' : 'partial', `The full change set did not reproduce the same failure twice (${classification}); no isolation search was run.`);
        void second;
        return;
      }
      const fullConfirmed = saveReproducibilityPair(full1.experiment, full2);
      lastFailureId = fullConfirmed.id;

      const remaining = input.maxExperiments - executed - 4;
      const minimumReductionRuns = input.changedFlags.length > 1 ? 1 : 0;
      if (remaining < minimumReductionRuns) {
        finalize(job, 'partial', 'The failure is reproducible, but the experiment budget left no room for configuration reduction and paired checks of the isolated cause and workaround.');
        return;
      }

      const result = await reduceFailureInducingChanges({
        changes: input.changedFlags,
        budget: remaining,
        preconditions: {
          baseline: {
            classification: 'reproducible-success',
            experimentIds: [baseRun1.experiment.id, baseRun2.experiment.id],
          },
          fullChangeSet: {
            classification: 'reproducible-failure',
            experimentIds: [full1.experiment.id, full2.experiment.id],
            changedFlags: input.changedFlags,
            failureSignature: full2.experiment.failureSignature!,
          },
        },
        test: async (subset) => {
          const patch = Object.fromEntries(subset.map((name) => [name, target[name]]));
          const parent = lastFailureId;
          const tested = await runAndCount(patch, parent);
          if (tested.outcome === 'failure' && tested.experiment.failureSignature === fullConfirmed.failureSignature) lastFailureId = tested.experiment.id;
          return {
            subset,
            outcome: tested.outcome,
            experimentId: tested.experiment.id,
            reason: tested.experiment.error ?? undefined,
            failureSignature: tested.experiment.failureSignature ?? undefined,
          };
        },
      });
      job.reduction = result;
      persist(job);
      const minimal = result.minimal;
      const finalCandidate = Object.fromEntries(minimal.map((name) => [name, target[name]]));
      const workaroundCandidate = buildCandidateWorkaround(target, minimal);
      const needsFinalPair = !sameCandidate(finalCandidate, target);
      // Even when the workaround is the original baseline, verify it with new
      // browser executions. Reusing the baseline pair would only show that the
      // baseline passed; it would not test the proposed workaround separately.
      const additionalRuns = (needsFinalPair ? 2 : 0) + 2;
      if (executed + additionalRuns <= input.maxExperiments && result.minimality === '1-minimal') {
        const final1 = needsFinalPair ? await runAndCount(finalCandidate, lastFailureId) : full1;
        const final2 = needsFinalPair ? await runAndCount(finalCandidate, final1.experiment.id, final1.experiment) : full2;
        const targetFailureSignature = fullConfirmed.failureSignature;
        const same = sameFailure(final1.experiment, final2.experiment) &&
          final1.experiment.failureSignature === targetFailureSignature &&
          final2.experiment.failureSignature === targetFailureSignature;
        const finalRecord = saveReproducibilityPair(final1.experiment, final2);
        addEvent(job, { kind: 'finding', message: same ? `Reproduced the original failure with the reduced ${minimal.length}-flag combination twice.` : 'The reduced combination did not reproduce the original failure assertion on both runs.', experimentId: finalRecord.id, subset: minimal });
        if (!same) {
          job.reduction = { ...result, minimality: 'partial' };
          finalize(job, 'partial', `The reduced set did not reproduce the original failure assertion twice; evidence is inconclusive. ${result.trace.length} reduction experiments ran.`);
          return;
        }
        addEvent(job, { kind: 'finding', message: 'Running two independent browser replays to verify the candidate workaround.', subset: Object.keys(workaroundCandidate) });
        const workaround1 = await runAndCount(workaroundCandidate, finalRecord.id);
        const workaround2 = await runAndCount(workaroundCandidate, workaround1.experiment.id, workaround1.experiment);
        const workaroundClassification = pairClassification(workaround1.experiment, workaround2.experiment);
        const workaroundRecord = saveReproducibilityPair(workaround1.experiment, workaround2);
        const workaroundVerified = workaroundClassification === 'reproducible-success';
        const workaroundFailed = workaroundClassification === 'reproducible-failure';
        const workaroundSummary = workaroundVerified
          ? Object.keys(workaroundCandidate).length > 0
            ? `The candidate workaround passed twice while retaining ${Object.keys(workaroundCandidate).length} non-cause change${Object.keys(workaroundCandidate).length === 1 ? '' : 's'}.`
            : 'The original baseline configuration passed twice in independent workaround replays.'
          : workaroundFailed
            ? 'The proposed workaround still reproduced a failure twice.'
            : `The workaround result was ${workaroundClassification}; it was not verified.`;
        job.workaround = {
          status: workaroundVerified ? 'verified' : workaroundFailed ? 'failed' : 'inconclusive',
          changedFlags: Object.keys(workaroundCandidate),
          experimentIds: [workaround1.experiment.id, workaround2.experiment.id],
          summary: workaroundSummary,
        };
        persist(job);
        addEvent(job, { kind: 'finding', message: workaroundSummary, experimentId: workaroundRecord.id, subset: Object.keys(workaroundCandidate), outcome: workaroundVerified ? 'success' : workaroundFailed ? 'failure' : 'inconclusive' });
        const summary = `A 1-minimal failure-inducing set of ${minimal.length} flag${minimal.length === 1 ? '' : 's'} was reproduced twice. ${workaroundSummary} ${result.trace.length} reduction experiments ran; this is evidence relative to the tested baseline, not a global minimum or universal causal proof.`;
        finalize(job, workaroundVerified ? 'complete' : workaroundClassification === 'infrastructure-failure' ? 'failed' : 'partial', summary);
      } else {
        finalize(job, 'partial', `Search stopped with ${minimal.length} remaining flag change${minimal.length === 1 ? '' : 's'} after ${result.trace.length} reduction experiments. ${result.budgetExhausted ? 'The experiment budget was exhausted.' : 'The search encountered an inconclusive or infrastructure result.'}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Investigation failed.';
      finalize(job, job.controller.signal.aborted ? 'cancelled' : 'failed', message);
      addEvent(job, { kind: 'error', message });
    } finally {
      await browser?.close().catch(() => undefined);
    }
  });
  return job;
}

export function getWorkspaceSummary(connectionSummary: WorkspaceStatus['environment']): WorkspaceStatus {
  const stored = getStoreSummary();
  const lease = hasActiveSandboxOperation() ? null : readMutationLease();
  const localStoragePath = relative(resolve('.'), stored.storagePath);
  const displayStoragePath = localStoragePath.startsWith('..') ? 'external local directory' : localStoragePath || '.';
  return {
    apiReady: true,
    connected: Boolean(connectionSummary),
    environment: connectionSummary,
    journeyCount: stored.journeyCount,
    experimentCount: stored.experimentCount,
    latestExperiment: stored.latestExperiment,
    storagePath: `${displayStoragePath} (local only)`,
    resourceUsage: getResourceUsage(),
    pendingRestore: lease ? { apiOrigin: lease.apiOrigin, environmentId: lease.environmentId, flagNames: lease.states.map((state) => state.name) } : null,
  };
}
