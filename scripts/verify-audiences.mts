import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium, expect } from '@playwright/test';
import { sampleAudienceTraits, checkoutRemoteConfig } from '../src/shared/audience';

const root = process.cwd();
const data = await mkdtemp(resolve(tmpdir(), 'switchback-audiences-'));
const output = process.env.SWITCHBACK_AUDIENCE_PROOF_DIR ?? resolve(root, 'outputs/audiences');
process.env.SWITCHBACK_DATA_DIR = data;
process.env.SWITCHBACK_CONFIG_DIR = resolve(root, '.switchback');
await mkdir(output, { recursive: true });
const { verifyConnection, evaluateFlags, listFeatureStates } = await import('../src/server/flagsmith/client');
const { runReplay } = await import('../src/server/engine/runner');
const credentials = JSON.parse(await readFile(resolve(root, '.switchback/playground-credentials.json'), 'utf8'));
const { connection, states } = await verifyConnection({ ...credentials, sandboxAcknowledgement: 'I authorize temporary changes to this isolated environment' });
const browser = await chromium.launch({ headless: true });
const proof: any[] = [];
let failed = false;
try {
  const { jobs } = await (await fetch('http://127.0.0.1:4174/api/jobs')).json();
  if (jobs.some((job: any) => ['running', 'queued'].includes(job.status))) throw new Error('Finish active sandbox runs before verifying audience targeting.');
  for (const cohort of ['standard', 'qa']) {
    const identity = `switchback-audience-${cohort}`;
    const address = `http://127.0.0.1:4175/?switchback_cohort=${cohort}`;
    const evaluated = await evaluateFlags(connection, identity, sampleAudienceTraits(address));
    const config = checkoutRemoteConfig(evaluated.checkout_v2?.value);
    expect(config.taxRate).toBe(cohort === 'qa' ? 0.05 : 0.09);
    expect(config.delivery).toBe(cohort === 'qa' ? 'Preview delivery' : 'Standard delivery');
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${address}&switchback_identity=${identity}`);
    await expect(page.getByTestId('place-order')).toBeEnabled();
    await expect(page.getByTestId('delivery-config')).toHaveText(config.delivery);
    const bridge = await page.evaluate(() => (window as any).__SWITCHBACK_EVALUATION__);
    expect(bridge.flags.checkout_v2.value).toBe(evaluated.checkout_v2.value);
    await page.screenshot({ path: resolve(output, `${cohort}-checkout.png`), fullPage: true });
    await page.close();
    // A real browser replay temporarily enables the tax breakdown. The two
    // audiences receive different totals from Flagsmith remote values.
    const total = cohort === 'qa' ? '$50.40' : '$52.32';
    const journey = { id: randomUUID(), name: `${cohort} remote checkout configuration`, appUrl: address, allowMutatingRequests: false, version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), steps: [{ id: randomUUID(), type: 'assert-text' as const, selector: '[data-testid="summary-total"]', label: 'Flagsmith-configured total', expected: total }] };
    const result = await runReplay(browser, { connection, initialStates: await listFeatureStates(connection), journey, candidate: { tax_summary: true }, identity, investigationId: randomUUID(), parentId: null });
    expect(result.experiment.status, result.experiment.error ?? 'Actual configured total should match').toBe('passed');
    proof.push({ cohort, identity, traits: sampleAudienceTraits(address), config, evaluatedFlags: evaluated, expectedTotal: total, experiment: result.experiment });
  }
  const restored = await listFeatureStates(connection);
  expect(restored.map(({ name, enabled, value }) => ({ name, enabled, value }))).toEqual(states.map(({ name, enabled, value }) => ({ name, enabled, value })));
  await writeFile(resolve(output, 'proof.json'), JSON.stringify({ passed: true, features: ['Remote config', 'Segments'], method: 'Genuine Flagsmith trait rules, official server and browser SDKs, actual DOM totals and real replay with restoration', audiences: proof, originalDefaultsRestored: true }, null, 2));
  console.log('PASS real Flagsmith QA segment, remote checkout config, matching server/browser evaluations, audience-specific totals and original-state restoration.');
} catch (error) {
  failed = true; console.error(error);
} finally {
  await browser.close();
  await rm(data, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
