import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Experiment } from '../../src/shared/contracts.js';

let temporaryDirectory = '';
let store: typeof import('../../src/server/store.js');

beforeAll(async () => {
  temporaryDirectory = mkdtempSync(join(tmpdir(), 'switchback-store-test-'));
  process.env.SWITCHBACK_DATA_DIR = temporaryDirectory;
  store = await import('../../src/server/store.js');
});

afterAll(() => {
  delete process.env.SWITCHBACK_DATA_DIR;
  if (temporaryDirectory) rmSync(temporaryDirectory, { recursive: true, force: true });
});

describe('local persistence', () => {
  it('persists versioned journeys and immutable experiment evidence', () => {
    const journey = store.createJourney({
      name: 'Safe checkout', appUrl: 'http://127.0.0.1:4175',
      steps: [{ id: 'assert-1', type: 'assert-text', selector: '[data-testid="checkout-result"]', expected: 'Order confirmed', label: 'Order complete' }],
    });
    const experiment: Experiment = {
      id: '11111111-1111-4111-8111-111111111111', investigationId: 'inv-1', parentId: null,
      journeyId: journey.id, status: 'passed', classification: 'inconclusive',
      baseline: { checkout_v2: { enabled: false, value: null } },
      candidate: { checkout_v2: { enabled: false, value: null } }, changedFlags: [],
      identity: 'switchback-test', assertions: [{ id: 'assert-1', label: 'Order complete', passed: true, expected: 'Order confirmed', actual: 'Order confirmed' }],
      evidence: { consoleErrors: [], pageErrors: [], failedRequests: [], blockedRequests: 0 },
      screenshotPath: null, startedAt: new Date().toISOString(), durationMs: 250,
      error: null, failureSignature: null, reproductionRunIds: [], trace: 'One actual replay.',
    };
    store.saveExperiment(experiment);
    expect(store.getJourney(journey.id)?.version).toBe(1);
    expect(store.listExperiments({ investigationId: 'inv-1' })).toEqual([experiment]);
    expect(store.getStoreSummary().experimentCount).toBe(1);
    expect(store.deleteJourney(journey.id)).toBe(true);
    expect(store.listExperiments()).toEqual([]);
  });

  it('stores and retrieves screenshot bytes locally', () => {
    const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const filename = store.saveScreenshot('22222222-2222-4222-8222-222222222222', bytes);
    expect(filename).not.toBeNull();
    expect(store.readScreenshot(filename!)).toEqual(bytes);
    expect(store.readScreenshot('../outside.png')).toBeNull();
    expect(store.saveScreenshot('33333333-3333-4333-8333-333333333333', Buffer.alloc(2 * 1024 * 1024 + 1))).toBeNull();
    for (let index = 0; index < 42; index += 1) {
      store.saveScreenshot(`44444444-4444-4444-8444-${String(index).padStart(12, '0')}`, bytes);
    }
    expect(store.getResourceUsage().screenshotCount).toBeLessThanOrEqual(40);
  });

  it('persists investigation snapshots without runtime-only state', () => {
    const job = { id: 'job-1', type: 'investigation', status: 'complete', startedAt: '2026-11-28T00:00:00.000Z', finishedAt: '2026-11-28T00:01:00.000Z', experimentIds: ['exp-1'] };
    store.saveJobSnapshot(job);
    expect(store.listJobSnapshots<typeof job>()).toEqual([job]);
    store.deleteAllData();
    expect(store.listJobSnapshots<typeof job>()).toEqual([]);
  });
});
