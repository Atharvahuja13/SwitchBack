import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const outputDir = resolve(process.cwd(), 'outputs');
mkdirSync(outputDir, { recursive: true });

async function showStoryScene(page: Page, index: number) {
  const chapter = page.locator(`[data-story-index="${index}"]`);
  await chapter.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await expect(chapter).toHaveClass(/story-step-active/);
  await expect(page.locator('.story-stage-card')).toHaveAttribute('data-active-scene', String(index));
  await expect(page.locator(`[data-story-scene="${index}"]`)).toHaveCSS('opacity', '1');
  return chapter;
}

test('desktop story uses calm, reversible scenes with readable evidence', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Same code. Different outcomes.' })).toBeVisible();
  await page.locator('.hero-visual img').evaluateAll((images) => Promise.all(images.map((image) => (image as HTMLImageElement).decode())));
  await expect(page.locator('.outcome-good .outcome-result b')).toHaveText('Order confirmed · sample order SWB-1042');
  await expect(page.locator('.outcome-bad .outcome-result b')).toHaveText('We could not calculate your total. Please try again.');
  await expect(page.locator('.outcome-bad .outcome-status')).toHaveText('Candidate · failed twice');
  await expect(page.locator('.hero-evidence-note')).toContainText('two fresh workaround replays passed');

  const overflowAtStart = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflowAtStart).toBeLessThanOrEqual(1);
  const monospaceText = await page.locator('.landing *').evaluateAll((elements) => elements
    .filter((element) => [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()))
    .filter((element) => /mono|courier|consolas/i.test(getComputedStyle(element).fontFamily))
    .map((element) => element.textContent?.slice(0, 60)));
  expect(monospaceText).toEqual([]);
  const comparisonCards = await page.locator('.outcome-card').evaluateAll((elements) => elements.map((element) => ({
    margin: getComputedStyle(element).margin,
    top: element.getBoundingClientRect().top,
    height: element.getBoundingClientRect().height,
  })));
  expect(comparisonCards.map((card) => card.margin)).toEqual(['0px', '0px']);
  expect(Math.abs(comparisonCards[0]!.top - comparisonCards[1]!.top)).toBeLessThan(1);
  expect(Math.abs(comparisonCards[0]!.height - comparisonCards[1]!.height)).toBeLessThan(1);
  await expect(page.locator('.landing .hero-copy > p')).toHaveCSS('font-size', '16px');
  await page.screenshot({ path: resolve(outputDir, 'landing-start-1440x900.png') });

  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(page.locator('.outcome-good .outcome-result b')).toHaveText('Order confirmed · sample order SWB-1042');
  await expect(page.locator('.outcome-bad .outcome-result b')).toHaveText('We could not calculate your total. Please try again.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: resolve(outputDir, 'landing-hero-1920x1080.png') });
  await page.setViewportSize({ width: 1440, height: 900 });

  const stageHandle = await page.locator('.story-stage-card').evaluateHandle((element) => element);
  const isolationChapter = await showStoryScene(page, 3);
  await expect(page.getByRole('heading', { name: 'Switchback isolated Tax summary from the two-flag change.' })).toBeVisible();
  const isolationScene = page.locator('[data-story-scene="3"]');
  await expect(page.locator('.stage-live-mark')).toContainText('Saved execution evidence');
  await expect(isolationScene).toContainText('Genuine Flagsmith · nine browser executions');
  await expect(isolationScene).toContainText('Original checkout');
  await expect(isolationScene).toContainText('Two-flag candidate');
  await expect(isolationScene).toContainText('Workaround verified');
  await expect(isolationScene).toContainText('Tax summary isolated');
  await expect(isolationScene).toContainText('Nine actual browser executions');
  await expect(page.locator('[data-story-scene="0"]')).toBeAttached();

  const [stickyStage, stageCard, chapterBox] = await Promise.all([
    page.locator('.story-stage-sticky').boundingBox(),
    page.locator('.story-stage-card').boundingBox(),
    isolationChapter.boundingBox(),
  ]);
  expect(stickyStage).not.toBeNull();
  expect(stageCard).not.toBeNull();
  expect(chapterBox).not.toBeNull();
  expect(stickyStage!.y).toBeGreaterThanOrEqual(95);
  expect(stickyStage!.y).toBeLessThanOrEqual(105);
  expect(stageCard!.x + stageCard!.width).toBeLessThanOrEqual(chapterBox!.x);
  await page.screenshot({ path: resolve(outputDir, 'landing-isolation-1440x900.png') });

  await page.setViewportSize({ width: 1920, height: 1080 });
  await showStoryScene(page, 3);
  const overflowAtWide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflowAtWide).toBeLessThanOrEqual(1);
  await page.screenshot({ path: resolve(outputDir, 'landing-isolation-1920x1080.png') });
  expect(await page.locator('.story-stage-card').evaluate((element, original) => element === original, stageHandle)).toBe(true);

  await page.setViewportSize({ width: 1440, height: 900 });
  await showStoryScene(page, 4);
  await expect(page.locator('[data-story-scene="4"]')).toContainText('Verified · 2 fresh replays');
  await expect(page.locator('[data-story-scene="4"]')).toContainText('Both independent workaround replays passed');
  await page.screenshot({ path: resolve(outputDir, 'landing-end-1440x900.png') });

  await showStoryScene(page, 0);
  await expect(page.locator('[data-story-scene="0"]')).toContainText('Order confirmed · sample order SWB-1042');
  expect(await page.locator('.story-stage-card').evaluate((element, original) => element === original, stageHandle)).toBe(true);
  const detail = page.locator('.observed-run-detail');
  await detail.locator('summary').click();
  await expect(detail).toContainText('final readback found no pending recovery');
});

test('mobile scene remains readable and reduced motion removes transitions', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Same code. Different outcomes.' })).toBeVisible();
  await expect(page.locator('.landing .hero-copy > p')).toHaveCSS('font-size', '16px');
  await expect(page.locator('.story-stage-card')).toHaveCSS('animation-name', 'none');
  const reducedMotionDurations = await page.locator('.stage-scene').evaluateAll((elements) => elements.map((element) => getComputedStyle(element).transitionDuration));
  expect(new Set(reducedMotionDurations)).toEqual(new Set(['0s']));
  const initialOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(initialOverflow).toBeLessThanOrEqual(1);

  const isolationChapter = await showStoryScene(page, 3);
  await expect(page.locator('[data-story-scene="3"]')).toContainText('Genuine Flagsmith · nine browser executions');
  const isolationOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(isolationOverflow).toBeLessThanOrEqual(1);
  await isolationChapter.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await showStoryScene(page, 4);
  await expect(page.locator('[data-story-scene="4"]')).toContainText('Verified · 2 fresh replays');
  await showStoryScene(page, 0);
  await expect(page.locator('[data-story-scene="0"]')).toContainText('Order confirmed · sample order SWB-1042');
});
