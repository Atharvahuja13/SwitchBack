import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, type Browser, type Page } from '@playwright/test';

// This isolated harness retains the actual recorder browser handle. It does not
// inject journey events, add a production debug endpoint, or modify flag states.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = await mkdtemp(resolve(tmpdir(), 'switchback-recorder-ui-'));
const outputDir = process.env.SWITCHBACK_RECORDER_PROOF_DIR ?? resolve(root, 'outputs/recorder-ui');
const port = Number(process.env.SWITCHBACK_RECORDER_TEST_PORT ?? 4194);
const origin = `http://127.0.0.1:${port}`;
process.env.SWITCHBACK_PORT = String(port);
process.env.SWITCHBACK_DATA_DIR = dataDir;
process.env.SWITCHBACK_CONFIG_DIR ??= resolve(root, '.switchback');
await mkdir(outputDir, { recursive: true });

const originalLaunch = chromium.launch.bind(chromium);
let recorder: Browser | null = null;
let controller: Browser | null = null;
let ui: Page | null = null;
let exitCode = 0;
chromium.launch = async (options) => {
  recorder = await originalLaunch(options);
  return recorder;
};

try {
  await import('../src/server/index.ts');
  await expect.poll(async () => {
    try { return (await fetch(`${origin}/health`)).status; } catch { return 0; }
  }, { timeout: 15_000 }).toBe(200);

  const recordVideo = process.env.SWITCHBACK_RECORD_DEMO === '1';
  controller = await originalLaunch({ headless: true, slowMo: recordVideo ? 180 : 0 });
  ui = await controller.newPage({ viewport: { width: 1440, height: 900 }, ...(recordVideo ? { recordVideo: { dir: outputDir, size: { width: 1440, height: 900 } } } : {}) });
  const pageErrors: string[] = [];
  ui.on('pageerror', (error) => pageErrors.push(error.message));
  await ui.goto(origin);
  if (recordVideo) await ui.waitForTimeout(3000);
  await ui.locator('#top').getByRole('button', { name: 'Launch interactive playground', exact: true }).click();
  await expect(ui.getByRole('button', { name: 'Sandbox ready', exact: true })).toBeVisible({ timeout: 30_000 });
  await ui.getByRole('button', { name: 'Journeys', exact: true }).click();
  await ui.getByRole('button', { name: 'Record journey', exact: true }).click();
  const journeyName = `Recorder UI acceptance ${Date.now()}`;
  await ui.getByLabel('Journey name').fill(journeyName);
  await ui.getByLabel('Application address').fill('http://127.0.0.1:4175/');
  if (process.env.SWITCHBACK_VERIFY_AUDIENCE === 'qa') await ui.getByLabel('Flagsmith audience').selectOption('qa');
  await ui.getByRole('button', { name: 'Start recording', exact: true }).click();
  await expect(ui.locator('.recording-panel')).toBeVisible({ timeout: 30000 });
  await expect.poll(() => recorder !== null, { timeout: 30_000 }).toBe(true);
  const recordedBrowser = recorder as unknown as Browser;
  await expect.poll(() => recordedBrowser.contexts()[0]?.pages().length ?? 0, { timeout: 30000 }).toBeGreaterThan(0);
  const sample = recordedBrowser.contexts()[0].pages()[0];
  const order = sample.getByTestId('place-order');
  await expect(order).toBeEnabled({ timeout: 20_000 });
  await order.click();
  const successText = 'Order confirmed · sample order SWB-1042';
  await expect(sample.getByText(successText, { exact: true })).toBeVisible();
  const evaluatedFlags = await sample.evaluate(() => {
    const evaluation = (window as unknown as { __SWITCHBACK_EVALUATION__?: { flags: Record<string, { enabled: boolean }> } }).__SWITCHBACK_EVALUATION__;
    return Object.fromEntries(Object.entries(evaluation?.flags ?? {}).map(([name, flag]) => [name, flag.enabled]));
  });
  expect(evaluatedFlags.checkout_v2).toBe(true);
  expect(evaluatedFlags.tax_summary).toBe(false);
  await sample.screenshot({ path: resolve(outputDir, 'recorded-checkout.png'), fullPage: true });
  await expect.poll(async () => {
    const result = await (await fetch(`${origin}/api/recordings/current`)).json();
    return result.recording?.recordedStepCount ?? 0;
  }).toBeGreaterThanOrEqual(1);
  await ui.getByLabel('Text that proves the journey succeeded').fill(successText);
  await ui.getByRole('button', { name: 'Stop & save', exact: true }).click();
  await expect(ui.locator('.journey-detail').getByRole('heading', { name: journeyName, exact: true })).toBeVisible();
  const { journeys } = await (await fetch(`${origin}/api/journeys`)).json();
  const journey = journeys.find((item: { name: string }) => item.name === journeyName);
  expect(journey).toBeTruthy();
  expect(journey.steps.map((step: { type: string }) => step.type)).toEqual(['click', 'assert-text']);
  expect(journey.steps[1].expected).toBe(successText);
  expect(journey.allowMutatingRequests).toBe(false);
  if (process.env.SWITCHBACK_VERIFY_AUDIENCE === 'qa') expect(journey.appUrl).toContain('switchback_cohort=qa');
  const current = await (await fetch(`${origin}/api/recordings/current`)).json();
  expect(current.recording).toBeNull();
  expect(recordedBrowser.isConnected()).toBe(false);
  expect(pageErrors).toEqual([]);
  await ui.screenshot({ path: resolve(outputDir, 'saved-journey.png'), fullPage: true });
  if (process.env.SWITCHBACK_VERIFY_FULL_FLOW === '1') {
    chromium.launch = originalLaunch;
    await ui.getByRole('button', { name: 'Help · resume playground guide', exact: true }).click();
    await ui.getByRole('button', { name: 'Run guided investigation', exact: true }).click();
    let completed: any;
    await expect.poll(async () => {
      const { jobs } = await (await fetch(`${origin}/api/jobs`)).json();
      completed = jobs.find((job: any) => job.type === 'investigation');
      if (completed && !['queued', 'running'].includes(completed.status)) return completed.status;
      return 'running';
    }, { timeout: 300_000, intervals: [2000] }).toBe('complete');
    expect(completed.workaround?.status).toBe('verified');
    expect(completed.reduction?.minimal).toEqual(['tax_summary']);
    const exported = await fetch(`${origin}/api/investigations/${completed.id}/export`);
    expect(exported.ok).toBe(true);
    const report = await exported.json();
    expect(report.experiments.length).toBeGreaterThanOrEqual(9);
    const status = await (await fetch(`${origin}/api/status`)).json();
    expect(status.pendingRestore).toBeNull();
    const { states } = await (await fetch(`${origin}/api/flags`)).json();
    const restored = Object.fromEntries(states.map((flag: any) => [flag.name, flag.enabled]));
    expect(restored).toEqual(evaluatedFlags);
    await writeFile(resolve(outputDir, 'investigation.json'), JSON.stringify(report, null, 2));
    await writeFile(resolve(outputDir, 'full-flow-proof.json'), JSON.stringify({ passed: true, job: completed, restored, pendingRestore: status.pendingRestore, pageErrors }, null, 2));
    await ui.screenshot({ path: resolve(outputDir, 'completed-investigation.png'), fullPage: true });
    if (recordVideo) {
      await ui.waitForTimeout(5000);
      await ui.locator('.investigation-graph').scrollIntoViewIfNeeded();
      await ui.waitForTimeout(5000);
    }
    expect(pageErrors).toEqual([]);
  }
  await writeFile(resolve(outputDir, 'proof.json'), JSON.stringify({
    passed: true,
    method: 'Actual UI start and save with real browser instrumentation; no inserted journey events',
    evaluatedFlags,
    journey,
    recorderClosed: true,
    pageErrors,
  }, null, 2));
  console.log('PASS actual UI recorder start, real checkout click, success assertion, UI save, persisted steps and browser cleanup.');
} catch (error) {
  exitCode = 1;
  console.error(error instanceof Error ? error.message : 'Recorder UI acceptance failed.');
  await ui?.screenshot({ path: resolve(outputDir, 'failure.png'), fullPage: true }).catch(() => undefined);
} finally {
  // Cancel only this isolated API's recording; never touch the normal workspace.
  await fetch(`${origin}/api/recordings/cancel`, { method: 'POST' }).catch(() => undefined);
  await recorder?.close().catch(() => undefined);
  if (process.env.SWITCHBACK_RECORD_DEMO === '1' && ui) {
    const video = ui.video();
    await ui.context().close();
    await video?.saveAs(resolve(outputDir, 'Switchback-live-demo.webm'));
  }
  await controller?.close().catch(() => undefined);
  chromium.launch = originalLaunch;
  await rm(dataDir, { recursive: true, force: true });
}
process.exit(exitCode);
