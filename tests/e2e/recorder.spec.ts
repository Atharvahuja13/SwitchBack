import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const recorderDataDir = mkdtempSync(join(tmpdir(), 'switchback-recorder-e2e-'));
process.env.SWITCHBACK_DATA_DIR = recorderDataDir;
const { JourneyRecordingSession } = await import('../../src/server/engine/recorder.js');

test('records a journey from supported synthetic browser interactions without Flagsmith', async ({ browser }) => {
  const fixture = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html><head><title>Synthetic recorder fixture</title></head><body>
      <label for="discount">Sample discount code</label>
      <input id="discount" name="discount" data-testid="discount-code" type="text">
      <label for="email">Email</label><input id="email" name="email" data-testid="email" type="email">
      <button data-testid="apply-discount" type="button">Apply sample code</button>
      <p data-testid="result">Ready</p>
      <script>document.querySelector('[data-testid="apply-discount"]').addEventListener('click', () => { document.querySelector('[data-testid="result"]').textContent = 'Sample order accepted'; });</script>
    </body></html>`);
  });
  await new Promise<void>((resolve, reject) => {
    fixture.once('error', reject);
    fixture.listen(0, '127.0.0.1', () => resolve());
  });
  const address = fixture.address();
  if (!address || typeof address === 'string') throw new Error('The local recorder fixture did not receive a port.');
  let session: InstanceType<typeof JourneyRecordingSession> | null = null;

  try {
    session = await JourneyRecordingSession.start(browser, {
      name: 'Synthetic order journey',
      appUrl: `http://127.0.0.1:${address.port}/`,
      allowMutatingRequests: false,
      recordSyntheticInputs: true,
    }, { closeBrowserOnStop: false });
    await session.page.getByTestId('discount-code').fill('SAMPLE10');
    await session.page.getByTestId('apply-discount').click();
    await expect(session.page.getByTestId('result')).toHaveText('Sample order accepted');
    await session.page.getByTestId('email').fill('private@example.test');
    await session.page.getByTestId('apply-discount').click();

    const journey = await session.stop('Sample order accepted');
    expect(journey.steps.map((step) => step.type)).toEqual(['fill', 'click', 'click', 'assert-text']);
    expect(journey.steps[0]).toMatchObject({ selector: '[data-testid="discount-code"]', value: 'SAMPLE10', synthetic: true });
    expect(journey.steps.some((step) => step.type === 'fill' && step.value.includes('private'))).toBe(false);
    expect(journey.steps.at(-1)).toMatchObject({ type: 'assert-text', selector: 'body', expected: 'Sample order accepted' });
  } finally {
    await session?.cancel();
    await new Promise<void>((resolve) => fixture.close(() => resolve()));
    rmSync(recorderDataDir, { recursive: true, force: true });
  }
});
