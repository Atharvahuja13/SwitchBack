import { expect, test } from '@playwright/test';

test('landing shows live playground readiness without fabricated history', async ({ page }) => {
  const readinessResponse = await page.request.get('/api/playground/status');
  expect(readinessResponse.ok()).toBe(true);
  const readiness = await readinessResponse.json() as {
    state: 'ready' | 'setup-required';
    blockers: string[];
  };
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Same code. Different outcomes.' })).toBeVisible();
  await expect(page.locator('.hero-evidence-note')).toContainText('two fresh workaround replays passed');
  await expect(page.getByRole('button', { name: 'Connect my application' }).first()).toBeVisible();
  const workspace = await (await page.request.get('/api/status')).json();
  expect(workspace.journeyCount).toBe(0);
  expect(workspace.experimentCount).toBe(0);
  await page.goto('/workspace');
  await expect(page.getByRole('heading', { name: 'Start with a real flag failure.' })).toBeVisible();
  await expect(page.getByText(readiness.state === 'ready' ? 'INFRASTRUCTURE READY' : 'SETUP REQUIRED')).toBeVisible();
  if (readiness.blockers[0]) await expect(page.getByText(readiness.blockers[0], { exact: true })).toBeVisible();
  await expect(page.getByText('Service health is live; saved paths and investigation history only appear after genuine recordings and browser runs.')).toBeVisible();
  await expect(page.getByText('Sandbox disconnected')).toBeVisible();
});

test('QuickConnect explains its sandbox gate and transient credential field', async ({ page }) => {
  await page.goto('/quickconnect');
  await expect(page.getByRole('heading', { name: 'QuickConnect' })).toBeVisible();
  await expect(page.getByLabel('Management API key')).toHaveAttribute('type', 'password');
  await expect(page.getByText('This is a dedicated non-production sandbox.')).toBeVisible();
  await page.getByLabel('Confirm temporary writes').fill('I authorize temporary changes to this isolated environment');
  await page.getByRole('checkbox').check();
  await expect(page.getByRole('button', { name: 'Validate connection' })).toBeDisabled();
});

test('journey editor requires a visible assertion before saving', async ({ page }) => {
  await page.goto('/workspace?view=journeys');
  await page.getByRole('button', { name: 'Create manually' }).click();
  await page.getByLabel('Journey name').fill('Checkout confirmation');
  await page.getByLabel('Application URL').fill('http://127.0.0.1:4175');
  await page.getByLabel('Stable CSS selector').fill('[data-testid="place-order"]');
  await page.getByLabel('Step label').fill('Place sample order');
  await page.getByRole('button', { name: 'Add step' }).click();
  await page.getByRole('button', { name: 'Save journey' }).click();
  await expect(page.getByText('Add at least one visible text assertion')).toBeVisible();
});
