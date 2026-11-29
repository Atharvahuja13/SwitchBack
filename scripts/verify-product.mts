import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';

const root = process.cwd();
const data = await mkdtemp(resolve(tmpdir(), 'switchback-product-'));
const output = process.env.SWITCHBACK_PRODUCT_PROOF_DIR ?? resolve(root, 'outputs/product-acceptance');
const origin = 'http://127.0.0.1:4194';
process.env.SWITCHBACK_PORT = '4194';
process.env.SWITCHBACK_DATA_DIR = data;
process.env.SWITCHBACK_CONFIG_DIR = resolve(root, '.switchback');
await mkdir(output, { recursive: true });
await import('../src/server/index.ts');
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(10000);
const errors: string[] = [];
page.on('pageerror', (error) => errors.push(error.message));
const checks: string[] = [];
const json = async (path: string) => (await fetch(origin + path)).json();
const button = (name: string) => page.getByRole('button', { name, exact: true });
async function layout(label: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), label).toBeLessThanOrEqual(1);
  await page.screenshot({ path: resolve(output, `${label}.png`), fullPage: true, animations: 'disabled' });
}
async function nav(name: string, heading = name) {
  await button(name).click();
  await expect(page.getByRole('heading', { name: heading, exact: true }).first()).toBeVisible();
}
async function terminalJob() {
  let job: any;
  await expect.poll(async () => {
    job = (await json('/api/jobs')).jobs[0];
    return job && !['queued', 'running'].includes(job.status);
  }, { timeout: 90000 }).toBe(true);
  return job;
}
let failed = false;
try {
  await page.goto(origin + '/workspace');
  await expect(page.getByRole('heading', { name: 'Start with a real flag failure.' })).toBeVisible();
  await button('Recheck playground').click();
  await expect(page.getByText('INFRASTRUCTURE READY', { exact: true })).toBeVisible();
  await button('Open QuickConnect').click();
  await expect(page.getByLabel('Management API key')).toHaveAttribute('type', 'password');
  await page.getByLabel('Confirm temporary writes').fill('I authorize temporary changes to this isolated environment');
  await page.getByRole('checkbox').check();
  await expect(button('Validate connection')).toBeDisabled();
  await nav('Overview', 'Your investigation desk');
  await button('Launch sample app').click();
  await expect(button('Sandbox ready')).toBeVisible({ timeout: 100000 });
  checks.push('Empty first visit, live readiness recheck, external connection gate, bundled launch');

  await nav('Journeys');
  await button('Create manually').click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(button('Create manually')).toBeFocused();
  await button('Create manually').click();
  for (let i = 0; i < 15; i++) {
    await page.keyboard.press('Tab');
    expect(await page.getByRole('dialog').evaluate((node) => node.contains(document.activeElement))).toBe(true);
  }
  await button('Save journey').click();
  await expect(page.getByText('Add a name and application URL.')).toBeVisible();
  await page.getByLabel('Journey name').fill('Product acceptance checkout');
  await page.locator('.step-builder select').selectOption('navigate');
  await page.getByLabel('Path on the app origin').fill('/');
  await button('Add step').click();
  await button('Remove step').click();
  await page.locator('.step-builder select').selectOption('click');
  await page.getByLabel('Stable CSS selector').fill('[data-testid="place-order"]');
  await page.getByLabel('Step label').fill('Place sample order');
  await button('Add step').click();
  await button('Save journey').click();
  await expect(page.getByText('Add at least one visible text assertion to define a successful journey.')).toBeVisible();
  await page.locator('.step-builder select').selectOption('assert-text');
  await page.getByLabel('Stable CSS selector').fill('body');
  await page.getByLabel('Step label').fill('Order confirmed');
  await page.getByLabel('Expected text').fill('Order confirmed · sample order SWB-1042');
  await button('Add step').click();
  await button('Save journey').click();
  await expect(page.locator('.journey-detail')).toContainText('Product acceptance checkout');
  await button('Record journey').click();
  await page.getByRole('checkbox').last().check();
  await expect(button('Start recording')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await button('Record journey').click();
  await page.getByRole('checkbox').last().uncheck();
  await button('Start recording').click();
  await expect(page.locator('.recording-panel')).toBeVisible({ timeout: 30000 });
  await page.locator('.recording-panel').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect.poll(async () => (await json('/api/recordings/current')).recording).toBeNull();
  checks.push('Manual editor, validation, step add/remove, save, recorder consent, Escape, focus restore and keyboard trap');

  await button('Replay').click();
  await button('Isolate a failure').click();
  await button('Manual replay').click();
  await page.locator('.flag-choice-row').filter({ hasText: 'inline_comments' }).getByRole('checkbox').check();
  await button('Run candidate replay').click();
  const replay = await terminalJob();
  expect(replay.status).toBe('complete');
  await page.locator('.investigation-node').last().click();
  await expect(page.locator('.evidence-content')).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('link', { name: /^Export evidence for investigation/ }).first().click();
  const download = await downloadPromise;
  const exportPath = await download.path();
  const report = JSON.parse(await readFile(exportPath!, 'utf8'));
  expect(report.investigation.type).toBe('replay');
  expect(report.experiments.length).toBeGreaterThan(0);
  checks.push('Manual replay, mode controls, flag selection, live evidence selection and working replay export');

  await nav('Before you flip');
  await page.locator('.release-journey input').check();
  await button('Run selected journey').click();
  await expect(page.getByRole('dialog')).toContainText('Replay this journey');
  await button('Close run setup').click();
  await button('Help · resume playground guide').click();
  await expect(page.getByRole('region', { name: 'Guided Flagsmith playground' })).toBeVisible();
  await button('Dismiss playground guide').click();
  await page.reload();
  await expect(page.getByRole('region', { name: 'Guided Flagsmith playground' })).toHaveCount(0);
  await button('Help · resume playground guide').click();
  checks.push('Release selection, run setup close, persistent dismiss and Help tutorial resume');
  await button('Run guided investigation').click();
  await expect(button('Cancel run')).toBeVisible();
  await expect.poll(async () => (await json('/api/jobs')).jobs[0].experimentIds.length, { timeout: 30000 }).toBeGreaterThan(0);
  await button('Cancel run').click();
  const cancelled = await terminalJob();
  expect(cancelled.status).toBe('cancelled');
  expect((await json('/api/status')).pendingRestore).toBeNull();
  const restored = Object.fromEntries((await json('/api/flags')).states.map((flag: any) => [flag.name, flag.enabled]));
  expect(restored).toEqual({ checkout_v2: true, tax_summary: false, inline_comments: true, mention_delivery: false });
  checks.push('Live recorder cancellation and in-progress investigation cancellation with original flag restoration');

  for (const width of [1440, 768, 390, 360]) {
    await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
    for (const [name, heading] of [['Overview', 'Investigation workspace'], ['Journeys', 'Journeys'], ['Investigations', 'Investigations'], ['Before you flip', 'Before you flip'], ['Settings', 'Settings'], ['Flagsmith', 'QuickConnect']]) {
      await nav(name, heading);
      await layout(`${width}-${name.replaceAll(' ', '-')}`);
    }
    await nav('Journeys');
    await button('Create manually').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await layout(`${width}-editor`);
    await button('Close editor').click();
    await button('Record journey').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await layout(`${width}-recorder`);
    await expect(button('Help · resume playground guide')).toBeVisible();
    await button('Cancel').click();
  }
  checks.push('Desktop, tablet and phone navigation, all six pages, editor and recorder at 1440/768/390/360px without horizontal overflow');
  await page.setViewportSize({ width: 1440, height: 900 });
  await button('Sandbox ready').click();
  await button('Refresh states').click();
  await expect(page.locator('.flag-inspector-row')).toHaveCount(4);
  await button('Disconnect').click();
  await expect(button('Validate connection')).toBeVisible();
  await button('Help · resume playground guide').click();
  await expect(button('Sandbox ready')).toBeVisible();
  await nav('Settings');
  if (process.env.SWITCHBACK_VERIFY_TOOLING === '1') {
    const responsePromise = page.waitForResponse((response) => response.url().endsWith('/api/tooling/audit'), { timeout: 130000 });
    await button('Run Flagsmith tooling check').click();
    const response = await responsePromise;
    const result = await response.json();
    expect(response.ok(), result.error ?? 'Tooling audit should pass').toBe(true);
    expect(result.audit.cliMatches).toBe(true);
    expect(result.audit.mcpMatches).toBe(true);
    await expect(page.locator('.tooling-results')).toContainText('flag states match');
    await page.screenshot({ path: resolve(output, 'tooling-check-1440.png'), fullPage: true });
    await writeFile(resolve(output, 'tooling-ui.json'), JSON.stringify(result, null, 2));
    checks.push('Settings launches the official CLI and MCP audit and displays matching live sandbox states');
  }
  await button('Delete local data').click();
  await button('Cancel').click();
  expect((await json('/api/journeys')).journeys.length).toBe(1);
  await button('Delete local data').click();
  await button('Delete permanently').click();
  await expect.poll(async () => (await json('/api/status')).journeyCount).toBe(0);
  expect((await json('/api/status')).pendingRestore).toBeNull();
  expect(errors).toEqual([]);
  checks.push('Refresh actual states, disconnect/reconnect, data deletion cancel/confirm and empty workspace restoration');
  await writeFile(resolve(output, 'proof.json'), JSON.stringify({ passed: true, checks, pageErrors: errors }, null, 2));
  console.log(JSON.stringify({ passed: true, checks }));
} catch (error) {
  failed = true;
  console.error(error);
  await page.screenshot({ path: resolve(output, 'failure.png'), fullPage: true });
  await writeFile(resolve(output, 'failure.json'), JSON.stringify({ checks, error: String(error), pageErrors: errors }, null, 2));
} finally {
  await browser.close();
  const { shutdownJobs } = await import('../src/server/engine/jobs.ts');
  await shutdownJobs();
  await fetch(origin + '/api/recordings/cancel', { method: 'POST' }).catch(() => undefined);
  await rm(data, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
