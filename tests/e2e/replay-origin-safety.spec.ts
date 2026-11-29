import { createServer } from 'node:http';
import type { BrowserEvidence } from '../../src/shared/contracts.js';
import { expect, test } from '@playwright/test';
import { preparePage } from '../../src/server/engine/runner.js';

test('replay blocks service workers before they can bypass the app-origin write gate', async ({ browser }) => {
  test.setTimeout(10_000);
  let receivedMutation = false;
  const fixture = createServer((request, response) => {
    if (request.url === '/sw.js') {
      response.writeHead(200, { 'Content-Type': 'application/javascript', 'Service-Worker-Allowed': '/' });
      response.end(`self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
        self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
        self.addEventListener('fetch', event => {
          if (new URL(event.request.url).pathname === '/mutate') event.respondWith(new Response('intercepted by service worker'));
        });`);
      return;
    }
    if (request.url === '/mutate') receivedMutation = true;
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><html><body>Replay origin fixture</body></html>');
  });
  await new Promise<void>((resolve, reject) => {
    fixture.once('error', reject);
    fixture.listen(0, '127.0.0.1', resolve);
  });
  const address = fixture.address();
  if (!address || typeof address === 'string') throw new Error('The replay fixture did not receive a port.');
  const origin = `http://127.0.0.1:${address.port}`;
  const evidence: BrowserEvidence = { consoleErrors: [], pageErrors: [], failedRequests: [], blockedRequests: 0 };
  let context: Awaited<ReturnType<typeof preparePage>>['context'] | undefined;

  try {
    const prepared = await preparePage(browser, origin, 'http://flagsmith.invalid', false, evidence);
    context = prepared.context;
    await prepared.page.goto(origin);
    const registration = await prepared.page.evaluate(async () => Promise.race([
      navigator.serviceWorker.register('/sw.js').then(() => 'registered', () => 'blocked'),
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 1500)),
    ]));
    await prepared.page.goto(origin);
    await prepared.page.waitForTimeout(100);
    const serviceWorkerControlsPage = await prepared.page.evaluate(() => Boolean(navigator.serviceWorker.controller));
    const mutation = await prepared.page.evaluate(async () => {
      try {
        return await fetch('/mutate', { method: 'POST', body: 'synthetic' }).then((response) => response.text());
      } catch { return 'network-blocked'; }
    });

    expect(registration).not.toBe('timeout');
    expect(serviceWorkerControlsPage).toBe(false);
    expect(mutation).toBe('network-blocked');
    expect(receivedMutation).toBe(false);
    expect(evidence.blockedRequests).toBe(1);
  } finally {
    await context?.close().catch(() => undefined);
    await new Promise<void>((resolve) => fixture.close(() => resolve()));
  }
});
