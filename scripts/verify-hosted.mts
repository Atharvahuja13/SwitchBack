import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium, expect } from '@playwright/test';

const root = process.cwd();
const output = process.env.SWITCHBACK_HOSTED_PROOF_DIR ?? resolve(root, 'outputs/hosted');
await mkdir(output, { recursive: true });
const dist = resolve(root, 'dist-hosted');
const server = process.env.SWITCHBACK_PUBLIC_URL ? null : createServer(async (request, response) => {
  try {
    let path = new URL(request.url!, 'http://127.0.0.1:4197').pathname;
    const image = path.match(/^\/api\/experiments\/([a-f0-9-]+)\/evidence$/);
    if (image) path = `/demo/evidence/${image[1]}.png`;
    else if (/^\/api\/investigations\/[a-f0-9-]+\/export$/.test(path)) path = '/demo/investigation.json';
    else if (!path.startsWith('/assets/') && !path.startsWith('/demo/')) path = '/index.html';
    const file = resolve(dist, `.${path}`);
    if (!file.startsWith(`${dist}/`)) { response.writeHead(404).end(); return; }
    const contents = await readFile(file);
    const type: Record<string, string> = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
    response.writeHead(200, { 'Content-Type': type[extname(file)] ?? 'application/octet-stream' }); response.end(contents);
  } catch { response.writeHead(404).end(); }
});
if (server) await new Promise<void>((done) => server.listen(4197, '127.0.0.1', done));
const origin = process.env.SWITCHBACK_PUBLIC_URL ?? 'http://127.0.0.1:4197';
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
let failed = false;
try {
  await page.goto(origin);
  await expect(page.getByRole('heading', { name: 'Same code. Different outcomes.' })).toBeVisible();
  await page.getByRole('button', { name: 'Explore the verified example', exact: true }).click();
  await expect(page.locator('.hosted-evidence-notice')).toContainText('Recorded example · read-only.');
  await expect(page.locator('.investigation-node')).toHaveCount(9);
  await page.locator('.investigation-node').filter({ hasText: 'tax_summary' }).first().click();
  await expect(page.locator('.evidence-content')).toContainText('tax_summary');
  for (const image of await page.locator('.evidence-content img').all()) await expect(image).toHaveJSProperty('naturalWidth', 1440);
  const downloaded = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Export evidence', exact: true }).click();
  const download = await downloaded;
  const report = JSON.parse(await readFile((await download.path())!, 'utf8'));
  expect(report.experiments.length).toBe(9);
  expect(report.investigation.workaround.status).toBe('verified');
  await page.screenshot({ path: resolve(output, 'desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: resolve(output, 'phone.png'), fullPage: true });
  await page.getByRole('button', { name: 'Run locally', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Run the live playground locally' })).toBeVisible();
  await expect(page.getByText('The live browser engine and Flagsmith backend are not hosted by this Vercel site.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Run the live playground locally' })).toBeVisible();
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Same code. Different outcomes.' })).toBeVisible();
  expect(errors).toEqual([]);
  await writeFile(resolve(output, 'proof.json'), JSON.stringify({ passed: true, origin, realSavedExecutions: 9, screenshotEvidenceLoads: true, reportDownload: true, explicitReadOnlyMode: true, localSetupAndDeepLinks: true, desktopAndPhone: true, pageErrors: errors }, null, 2));
  console.log('PASS public site, real interactive recorded evidence, downloads, explicit local setup and desktop/phone layouts.');
} catch (error) {
  failed = true; console.error(error);
  await page.screenshot({ path: resolve(output, 'failure.png'), fullPage: true });
} finally {
  await browser.close();
  await new Promise<void>((done) => server ? server.close(() => done()) : done());
}
process.exit(failed ? 1 : 0);
