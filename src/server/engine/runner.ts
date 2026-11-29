import { randomUUID } from 'node:crypto';
import { sampleAudienceTraits } from '../../shared/audience.js';
import { isTransientIdentityEvaluation } from '../flagsmith/sdk-request.js';
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { BrowserEvidence, CandidateMap, Experiment, FlagMap, Journey, AssertionResult } from '../../shared/contracts.js';
import type { FlagsmithConnection, ManagedFeatureState } from '../flagsmith/client.js';
import { assertCandidateEvaluated, assertSafeOrigin, evaluateFlags, restoreFeatureStates, toFlagMap, writeCandidate } from '../flagsmith/client.js';
import { clearMutationLease, createMutationLease, mutationLeasePath, readMutationLease } from '../flagsmith/mutation-lease.js';
import { saveScreenshot } from '../store.js';
import { classifyOutcomes, type ObservedOutcome } from './classification.js';

const isSensitive = /password|passcode|secret|token|authorization|card|cvv|cvc|payment|email|phone|address|ssn|birth|tax/i;
const redact = (text: string) => text
  .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]')
  .replace(/(token|secret|password|key)=([^&\s]+)/gi, '$1=[redacted]')
  .replace(/https?:\/\/[^\s"']+/gi, (url) => {
    try { const parsed = new URL(url); return `${parsed.origin}${parsed.pathname}`; } catch { return '[url]'; }
  })
  .slice(0, 500);

export type RunOptions = {
  connection: FlagsmithConnection;
  initialStates: ManagedFeatureState[];
  journey: Journey;
  candidate: CandidateMap;
  identity: string;
  investigationId: string;
  parentId: string | null;
  signal?: AbortSignal;
  onStart?: () => void;
  repeatIds?: string[];
};

export type RunResult = {
  experiment: Experiment;
  outcome: ObservedOutcome;
};

class InconclusiveRunError extends Error {
  constructor(message: string) { super(message); this.name = 'InconclusiveRunError'; }
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('Investigation cancelled by the user.');
}

function asText(value: string): string {
  return value.replace(/[\u0000-\u001f]/g, '').slice(0, 500);
}

function noSecretsFromUrl(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.origin}${url.pathname}`;
  } catch { return '[unavailable URL]'; }
}

async function verifyBrowserEvaluation(page: Page, environmentKey: string, identity: string, expected: FlagMap): Promise<void> {
  try { await page.waitForFunction(() => window.__SWITCHBACK_EVALUATION__?.ready === true, undefined, { timeout: 10000 }); }
  catch { throw new InconclusiveRunError('The application did not expose a ready Flagsmith evaluation. Install the Switchback adapter and reload.'); }
  const bridge = await page.evaluate(() => window.__SWITCHBACK_EVALUATION__ ?? null);
  if (!bridge) throw new InconclusiveRunError('The application did not expose its Flagsmith evaluation to Switchback. Install the Switchback adapter and reload.');
  if (bridge.environmentKey !== environmentKey) throw new InconclusiveRunError('The application evaluated flags with a different Flagsmith environment key.');
  if (bridge.identity !== identity) throw new InconclusiveRunError('The application evaluated flags for a different identity than this experiment.');
  for (const [name, flag] of Object.entries(expected)) {
    const actual = bridge.flags[name];
    if (!actual || actual.enabled !== flag.enabled || actual.value !== flag.value) {
      throw new InconclusiveRunError(`The application and server SDK disagree about “${name}”; the browser result is inconclusive.`);
    }
  }
}

async function protectFormField(page: Page, selector: string): Promise<void> {
  const locator = page.locator(selector);
  const details = await locator.first().evaluate((element) => {
    const input = element as HTMLInputElement;
    const label = input.labels ? Array.from(input.labels).map((item) => item.innerText).join(' ') : '';
    return {
      tag: input.tagName,
      type: input.getAttribute('type') ?? '',
      name: input.getAttribute('name') ?? '',
      id: input.id,
      autocomplete: input.getAttribute('autocomplete') ?? '',
      label,
    };
  });
  if (details.type === 'password' || details.type === 'email' || details.type === 'tel' || details.type === 'file' ||
      details.autocomplete.toLowerCase().includes('cc-') || isSensitive.test(`${details.name} ${details.id} ${details.label}`)) {
    throw new Error(`Switchback blocks this sensitive form field (${details.type || details.tag}). Remove it from the journey.`);
  }
}

export async function preparePage(browser: Browser, appOrigin: string, flagsmithOrigin: string, allowMutatingRequests: boolean, evidence: BrowserEvidence, signal?: AbortSignal, evaluation?: { endpoint: string; environmentKey: string; identity: string; traits: Record<string, string | number | boolean> }): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, reducedMotion: 'reduce', serviceWorkers: 'block' });
  signal?.addEventListener('abort', () => { void context.close().catch(() => undefined); }, { once: true });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  page.setDefaultNavigationTimeout(12000);
  await context.route('**/*', async (route) => {
    try {
      assertNotAborted(signal);
      const request = route.request();
      const url = new URL(request.url());
      if (url.protocol === 'data:' || url.protocol === 'blob:' || url.protocol === 'about:') return route.continue();
      if (url.origin !== appOrigin && url.origin !== flagsmithOrigin) {
        evidence.blockedRequests += 1;
        return route.abort('blockedbyclient');
      }
      const sameOriginWriteApproved = url.origin === appOrigin && allowMutatingRequests;
      const transientEvaluation = evaluation && request.method() === 'POST' && url.origin === flagsmithOrigin && url.pathname === evaluation.endpoint && !url.search && request.headers()['x-environment-key'] === evaluation.environmentKey && isTransientIdentityEvaluation(request.postDataJSON(), evaluation.traits, evaluation.identity);
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method().toUpperCase()) && !sameOriginWriteApproved && !transientEvaluation) {
        evidence.blockedRequests += 1;
        return route.abort('blockedbyclient');
      }
      return route.continue();
    } catch (error) {
      if (signal?.aborted) return route.abort('aborted');
      evidence.blockedRequests += 1;
      return route.abort('blockedbyclient');
    }
  });
  page.on('console', (message) => { if (message.type() === 'error') evidence.consoleErrors.push(redact(message.text())); });
  page.on('pageerror', (error) => evidence.pageErrors.push(redact(error.message)));
  page.on('requestfailed', (request) => {
    const failure = request.failure()?.errorText ?? 'request failed';
    evidence.failedRequests.push({ method: request.method(), url: noSecretsFromUrl(request.url()), failure: redact(failure) });
  });
  page.on('dialog', (dialog) => { void dialog.dismiss(); });
  return { context, page };
}

async function executeJourney(page: Page, journey: Journey, appUrl: string, environmentKey: string, identity: string, expected: FlagMap): Promise<AssertionResult[]> {
  const assertions: AssertionResult[] = [];
  const base = new URL(appUrl);
  base.searchParams.set('switchback_identity', identity);
  await page.goto(base.toString(), { waitUntil: 'domcontentloaded' });
  await verifyBrowserEvaluation(page, environmentKey, identity, expected);

  for (const step of journey.steps) {
    if (step.type === 'navigate') {
      const target = new URL(step.path, base);
      if (target.origin !== base.origin) throw new Error('Navigation left the approved application origin and was stopped.');
      target.searchParams.set('switchback_identity', identity);
      if (base.searchParams.has('switchback_cohort')) target.searchParams.set('switchback_cohort', base.searchParams.get('switchback_cohort')!);
      await page.goto(target.toString(), { waitUntil: 'domcontentloaded' });
      await verifyBrowserEvaluation(page, environmentKey, identity, expected);
    } else if (step.type === 'click') {
      await page.locator(step.selector).click();
    } else if (step.type === 'fill') {
      if (!step.synthetic) throw new Error('Fill steps must use explicitly synthetic values.');
      await protectFormField(page, step.selector);
      await page.locator(step.selector).fill(step.value);
    } else if (step.type === 'select') {
      if (!step.synthetic) throw new Error('Select steps must use explicitly synthetic values.');
      await protectFormField(page, step.selector);
      await page.locator(step.selector).selectOption(step.value);
    } else {
      let actual = '';
      try {
        const locator = page.locator(step.selector);
        await locator.waitFor({ state: 'visible', timeout: 2500 });
        actual = (await locator.innerText()).slice(0, 500);
      } catch { actual = '[element not found or not visible]'; }
      assertions.push({ id: step.id, label: asText(step.label), passed: actual.includes(step.expected), expected: asText(step.expected), actual: asText(actual) });
    }
  }
  if (assertions.length === 0) throw new Error('The journey did not execute a visible success or failure assertion.');
  return assertions;
}

async function maskFormValues(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.querySelectorAll('input:not([type="hidden"]), textarea, [contenteditable="true"]').forEach((node) => {
      if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
        node.value = node.value ? '••••••••' : '';
      } else if (node instanceof HTMLElement && node.innerText) {
        node.innerText = '••••••••';
      }
    });
  }).catch(() => undefined);
}

export async function launchBrowser(): Promise<Browser> {
  return chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--no-sandbox'] });
}

export async function runReplay(browser: Browser, options: RunOptions): Promise<RunResult> {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const id = randomUUID();
  const evidence: BrowserEvidence = { consoleErrors: [], pageErrors: [], failedRequests: [], blockedRequests: 0 };
  let candidateFlags: FlagMap = {};
  let baselineFlags: FlagMap = {};
  let assertions: AssertionResult[] = [];
  let screenshotPath: string | null = null;
  let runError: string | null = null;
  let failureSignature: string | null = null;
  let outcome: ObservedOutcome = 'inconclusive';
  let origin = '';
  let context: BrowserContext | null = null;
  let page: Page | null = null;
  const baselineStates: ManagedFeatureState[] = options.initialStates;
  let changedNames: string[] = [];

  options.onStart?.();
  try {
    assertNotAborted(options.signal);
    origin = await assertSafeOrigin(options.journey.appUrl);
    const allowedUrl = new URL(options.journey.appUrl);
    if (allowedUrl.origin !== origin) throw new Error('Application origin validation failed.');
    if (readMutationLease()) throw new Error('A previous Flagsmith change still needs restoration. Reconnect to the approved sandbox before starting another run.');
    const original = toFlagMap(baselineStates);
    changedNames = Object.keys(options.candidate).filter((name) => original[name]?.enabled !== options.candidate[name]);
    const restoreStates = baselineStates.filter((state) => changedNames.includes(state.name));
    const traits = sampleAudienceTraits(options.journey.appUrl);
    baselineFlags = await evaluateFlags(options.connection, options.identity, traits);

    if (restoreStates.length > 0) {
      createMutationLease({
        version: 1,
        id,
        createdAt: startedAt,
        apiOrigin: new URL(options.connection.apiUrl).origin,
        environmentId: options.connection.environment.id,
        projectId: options.connection.environment.project,
        organisationId: options.connection.environment.organisation,
        states: restoreStates.map(({ id, featureId, name, enabled, value }) => ({ id, featureId, name, enabled, value })),
      }, mutationLeasePath());
    }
    await writeCandidate(options.connection, baselineStates, Object.fromEntries(changedNames.map((name) => [name, options.candidate[name]])));
    candidateFlags = await evaluateFlags(options.connection, options.identity, traits);
    assertCandidateEvaluated(options.candidate, candidateFlags);

    assertNotAborted(options.signal);
    const flagsmithOrigin = new URL(options.connection.apiUrl).origin;
    const runSignal = options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(60_000)])
      : AbortSignal.timeout(60_000);
    const pageContext = await preparePage(browser, origin, flagsmithOrigin, options.journey.allowMutatingRequests, evidence, runSignal, { endpoint: new URL(`${options.connection.apiUrl}/identities/`).pathname, environmentKey: options.connection.environmentKey, identity: options.identity, traits });
    context = pageContext.context;
    page = pageContext.page;
    assertions = await executeJourney(page, options.journey, options.journey.appUrl, options.connection.environmentKey, options.identity, candidateFlags);
    const failed = assertions.some((assertion) => !assertion.passed);
    outcome = failed ? 'failure' : 'success';
    if (failed) {
      const firstFailure = assertions.find((assertion) => !assertion.passed)!;
      failureSignature = `${firstFailure.id}:${firstFailure.label}`;
    }
    await maskFormValues(page);
    const screenshot = await page.screenshot({ type: 'png', animations: 'disabled', timeout: 5000 });
    screenshotPath = saveScreenshot(id, screenshot);
  } catch (error) {
    runError = error instanceof Error ? redact(error.message) : 'Browser replay failed.';
    outcome = options.signal?.aborted || error instanceof InconclusiveRunError || error instanceof Error && error.name === 'CandidateEvaluationError' ? 'inconclusive' : 'infrastructure';
    if (page) {
      await maskFormValues(page);
      try {
        const screenshot = await page.screenshot({ type: 'png', animations: 'disabled', timeout: 3000 });
        screenshotPath = saveScreenshot(id, screenshot);
      } catch { /* no page image exists for this failure */ }
    }
  } finally {
    if (context) await context.close().catch(() => undefined);
    // Restore every touched state and verify it. A durable lease remains if recovery fails.
    try {
      if (readMutationLease()?.id === id) {
        const restoreStates = baselineStates.filter((state) => changedNames.includes(state.name));
        await restoreFeatureStates(options.connection, restoreStates);
        clearMutationLease();
      }
    } catch (error) {
      runError = `Critical restore failure: ${error instanceof Error ? redact(error.message) : 'Flagsmith sandbox restore did not complete.'}`;
      outcome = 'infrastructure';
    }
  }

  const durationMs = Date.now() - started;
  const currentState = Object.fromEntries(Object.entries(candidateFlags).map(([name, flag]) => [name, flag]));
  const experiment: Experiment = {
    id,
    investigationId: options.investigationId,
    parentId: options.parentId,
    journeyId: options.journey.id,
    status: outcome === 'failure' ? 'failed' : outcome === 'success' ? 'passed' : options.signal?.aborted ? 'cancelled' : 'inconclusive',
    classification: 'inconclusive',
    baseline: baselineFlags,
    candidate: currentState,
    changedFlags: changedNames,
    identity: options.identity,
    assertions,
    evidence,
    screenshotPath,
    startedAt,
    durationMs,
    error: runError,
    failureSignature,
    reproductionRunIds: options.repeatIds ?? [],
    trace: `${options.journey.name}: evaluated ${Object.keys(candidateFlags).length} Flagsmith flags, changed ${changedNames.length}, observed ${outcome}.`,
  };
  return { experiment, outcome };
}

export function setReproducibility(experiment: Experiment, related: Experiment[], outcome: ObservedOutcome): Experiment {
  const observed: ObservedOutcome[] = [
    ...related.map((item) => item.status === 'failed' ? 'failure' : item.status === 'passed' ? 'success' : item.error?.startsWith('Critical restore failure:') ? 'infrastructure' : 'inconclusive'),
    outcome,
  ];
  const signatures = related.map((item) => item.failureSignature).concat(experiment.failureSignature);
  const classification = observed.every((item) => item === 'failure') && new Set(signatures.filter(Boolean)).size > 1
    ? 'intermittent'
    : classifyOutcomes(observed);
  return { ...experiment, classification, reproductionRunIds: related.map((item) => item.id), trace: `${experiment.trace} Reproducibility: ${classification} across ${observed.length} independent executions (${outcome}).` };
}
