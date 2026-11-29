import { createServer } from 'node:http';
import type { BrowserEvidence } from '../../src/shared/contracts.js';
import { expect, test } from '@playwright/test';
import { preparePage } from '../../src/server/engine/runner.js';

test('audience evaluation allows only transient SDK reads and still blocks flag or identity writes', async ({ browser }) => {
  const received: string[] = [];
  const app = createServer((_request, response) => response.end('<html><body>Synthetic app</body></html>'));
  const flags = createServer((request, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type,x-environment-key');
    response.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
    if (request.method === 'POST') received.push(request.url!);
    response.end('{}');
  });
  for (const server of [app, flags]) await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const appPort = (app.address() as { port: number }).port;
  const flagPort = (flags.address() as { port: number }).port;
  const origin = `http://127.0.0.1:${appPort}`;
  const api = `http://127.0.0.1:${flagPort}`;
  const evidence: BrowserEvidence = { consoleErrors: [], pageErrors: [], failedRequests: [], blockedRequests: 0 };
  const { context, page } = await preparePage(browser, origin, api, false, evidence, undefined, { endpoint: '/api/v1/identities/', environmentKey: 'sandbox-public-key', identity: 'switchback-qa', traits: { switchback_cohort: 'qa' } });
  try {
    await page.goto(origin);
    const results = await page.evaluate(async (base) => {
      const evaluate = async (path: string, transient: boolean) => {
        try { return (await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-environment-key': 'sandbox-public-key' }, body: JSON.stringify({ identifier: 'switchback-qa', transient, traits: [{ trait_key: 'switchback_cohort', trait_value: 'qa' }] }) })).ok; }
        catch { return false; }
      };
      return [await evaluate('/api/v1/identities/', true), await evaluate('/api/v1/identities/', false), await evaluate('/api/v1/projects/1/features/', true)];
    }, api);
    expect(results).toEqual([true, false, false]);
    expect(received).toEqual(['/api/v1/identities/']);
    expect(evidence.blockedRequests).toBe(2);
  } finally {
    await context.close();
    await Promise.all([app, flags].map((server) => new Promise<void>((done) => server.close(() => done()))));
  }
});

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
