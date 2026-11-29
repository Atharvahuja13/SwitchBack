import { isSafeSampleAudienceQuery, sampleAudienceTraits } from '../../shared/audience.js';
import { isTransientIdentityEvaluation } from '../flagsmith/sdk-request.js';
import { randomUUID } from 'node:crypto';
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { Journey, JourneyStep } from '../../shared/contracts.js';
import { assertSafeOrigin } from '../flagsmith/client.js';
import { createJourney } from '../store.js';
import { journeyInputSchema, recordingEventSchema, recordingStopSchema, type RecordingStartInput } from '../validation.js';

const sensitiveField = /password|passcode|secret|token|authorization|card|cvv|cvc|payment|email|phone|address|ssn|birth|tax/i;
const sensitiveValue = (value: string) => /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/.test(value) || /(?:\+?\d[\s().-]*){9,}/.test(value) || /\b(?:\d[ -]*?){13,19}\b/.test(value);
const recorderWriteConfirmation = 'I understand replay can send application write requests';

export type RecordingStatus = {
  active: boolean;
  browserOpen: boolean;
  name: string;
  appUrl: string;
  recordedStepCount: number;
  skippedInteractionCount: number;
  recordSyntheticInputs: boolean;
  allowMutatingRequests: boolean;
};

function instrumentationScript(recordSyntheticInputs: boolean): string {
  return `(() => {
    const send = (event) => {
      const bridge = window.__switchbackRecord;
      if (typeof bridge === 'function') void bridge(event);
    };
    const sensitive = /password|passcode|secret|token|authorization|card|cvv|cvc|payment|email|phone|address|ssn|birth|tax/i;
    const valueLooksSensitive = (value) => /[\\w.+-]+@[\\w.-]+\\.[A-Za-z]{2,}/.test(value) || /(?:\\+?\\d[\\s().-]*){9,}/.test(value) || /\\b(?:\\d[ -]*?){13,19}\\b/.test(value);
    const quote = (value) => '"' + value.replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"').replace(/[\\n\\r\\f]/g, ' ') + '"';
    const unique = (selector) => { try { return document.querySelectorAll(selector).length === 1 ? selector : null; } catch { return null; } };
    const selectorFor = (element) => {
      const testNode = element.closest('[data-testid]');
      if (testNode) { const found = unique('[data-testid=' + quote(testNode.getAttribute('data-testid') || '') + ']'); if (found) return found; }
      const own = element;
      if (own.id) { const found = unique('#' + CSS.escape(own.id)); if (found) return found; }
      for (const attribute of ['aria-label', 'name']) {
        const value = own.getAttribute(attribute);
        if (value) { const found = unique(own.localName + '[' + attribute + '=' + quote(value) + ']'); if (found) return found; }
      }
      return null;
    };
    const labelFor = (element) => {
      const labelled = element.getAttribute('aria-label') || element.getAttribute('title') ||
        (element.labels ? Array.from(element.labels).map((label) => label.innerText).join(' ') : '') ||
        (element.innerText || element.textContent || '');
      return labelled.replace(/[\\u0000-\\u001f]/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, 120);
    };
    document.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target.closest('button,a,[role=button],[data-testid]') : null;
      if (!target) return;
      const selector = selectorFor(target);
      const label = labelFor(target);
      if (!selector || !label || sensitive.test(label)) return;
      send({ type: 'click', selector, label });
    }, true);
    if (${recordSyntheticInputs ? 'true' : 'false'}) {
      document.addEventListener('change', (event) => {
        const target = event.target;
        if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)) return;
        const type = target instanceof HTMLInputElement ? target.type.toLowerCase() : '';
        if (target instanceof HTMLSelectElement) {
          const selector = selectorFor(target); const label = labelFor(target); const value = target.value;
          if (selector && label && !sensitive.test(label) && !valueLooksSensitive(value)) send({ type: 'select', selector, label, value, synthetic: true });
          return;
        }
        if (!(target instanceof HTMLTextAreaElement || ['text', 'search'].includes(type))) return;
        const selector = selectorFor(target); const label = labelFor(target); const value = target.value;
        if (selector && label && value && !sensitive.test(label) && !valueLooksSensitive(value)) send({ type: 'fill', selector, label, value, synthetic: true });
      }, true);
    }
    let lastPath = location.pathname;
    const noteNavigation = () => {
      const next = location.pathname;
      if (!next || next === lastPath) return;
      lastPath = next;
      if (!valueLooksSensitive(next)) send({ type: 'navigate', path: next });
    };
    for (const method of ['pushState', 'replaceState']) {
      const original = history[method].bind(history);
      history[method] = (...args) => { const result = original(...args); queueMicrotask(noteNavigation); return result; };
    }
    addEventListener('popstate', noteNavigation);
    addEventListener('hashchange', noteNavigation);
  })();`;
}

export async function launchRecorderBrowser(): Promise<Browser> {
  return chromium.launch({ headless: false, args: ['--disable-dev-shm-usage', '--no-sandbox'] });
}

export class JourneyRecordingSession {
  readonly id = randomUUID();
  readonly page: Page;
  private readonly context: BrowserContext;
  private readonly browser: Browser;
  private readonly input: RecordingStartInput;
  private readonly appOrigin: string;
  private readonly allowedOrigins: Set<string>;
  private readonly closeBrowserOnStop: boolean;
  private readonly events: JourneyStep[] = [];
  private eventQueue: Promise<void> = Promise.resolve();
  private skippedInteractionCount = 0;
  private stopped = false;
  private lastNavigationPath: string;

  private constructor(browser: Browser, context: BrowserContext, page: Page, input: RecordingStartInput, appOrigin: string, allowedOrigins: Set<string>, closeBrowserOnStop: boolean) {
    this.browser = browser;
    this.context = context;
    this.page = page;
    this.input = input;
    this.appOrigin = appOrigin;
    this.allowedOrigins = allowedOrigins;
    this.closeBrowserOnStop = closeBrowserOnStop;
    this.lastNavigationPath = new URL(input.appUrl).pathname;
  }

  static async start(browser: Browser, input: RecordingStartInput, options: { flagsmithApiUrl?: string; environmentKey?: string; closeBrowserOnStop?: boolean } = {}): Promise<JourneyRecordingSession> {
    const appOrigin = await assertSafeOrigin(input.appUrl);
    const appUrl = new URL(input.appUrl);
    if (appUrl.origin !== appOrigin) throw new Error('Application origin validation failed.');
    if ((appUrl.search && !isSafeSampleAudienceQuery(input.appUrl)) || appUrl.hash || sensitiveValue(appUrl.pathname)) throw new Error('Recording URLs must not contain query strings, fragments, or sensitive path values. Only the bundled sample’s synthetic audience selection is allowed.');
    if (input.allowMutatingRequests && input.writeAcknowledgement !== recorderWriteConfirmation) throw new Error('Confirm the application write risk before allowing replay writes.');
    const allowedOrigins = new Set([appOrigin]);
    if (options.flagsmithApiUrl) allowedOrigins.add(new URL(options.flagsmithApiUrl).origin);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    const page = await context.newPage();
    const session = new JourneyRecordingSession(browser, context, page, input, appOrigin, allowedOrigins, options.closeBrowserOnStop ?? true);
    await context.route('**/*', async (route) => {
      try {
        const request = route.request();
        const url = new URL(request.url());
        if (['data:', 'blob:', 'about:'].includes(url.protocol)) return route.continue();
        if (!session.allowedOrigins.has(url.origin)) return route.abort('blockedbyclient');
        const method = request.method().toUpperCase();
        const appWriteApproved = url.origin === appOrigin && input.allowMutatingRequests;
        const endpoint = options.flagsmithApiUrl ? new URL(`${options.flagsmithApiUrl.replace(/\/$/, '')}/identities/`) : null;
        const transientEvaluation = endpoint && method === 'POST' && url.origin === endpoint.origin && url.pathname === endpoint.pathname && !url.search && options.environmentKey && request.headers()['x-environment-key'] === options.environmentKey && isTransientIdentityEvaluation(request.postDataJSON(), sampleAudienceTraits(input.appUrl));
        if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && !appWriteApproved && !transientEvaluation) return route.abort('blockedbyclient');
        return route.continue();
      } catch { return route.abort('blockedbyclient'); }
    });
    await page.exposeBinding('__switchbackRecord', async (source, payload: unknown) => {
      let sourceOrigin = '';
      try { sourceOrigin = new URL(source.frame.url()).origin; } catch { return; }
      if (sourceOrigin !== appOrigin) return;
      session.queueEvent(payload);
    });
    await page.addInitScript({ content: instrumentationScript(input.recordSyntheticInputs) });
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return;
      let url: URL;
      try { url = new URL(frame.url()); } catch { return; }
      if (url.origin !== appOrigin || url.pathname === session.lastNavigationPath) return;
      session.lastNavigationPath = url.pathname;
      if (!sensitiveValue(url.pathname)) session.queueEvent({ type: 'navigate', path: url.pathname });
      else session.skippedInteractionCount += 1;
    });
    page.on('popup', (popup) => { void popup.close().catch(() => undefined); });
    page.setDefaultNavigationTimeout(15000);
    await page.goto(input.appUrl, { waitUntil: 'domcontentloaded' });
    return session;
  }

  private queueEvent(payload: unknown): void {
    this.eventQueue = this.eventQueue.then(() => {
      if (this.stopped) return;
      const parsed = recordingEventSchema.safeParse(payload);
      if (!parsed.success || parsed.data.type === 'finish' || parsed.data.type === 'assert-text') {
        this.skippedInteractionCount += 1;
        return;
      }
      if (this.events.length >= 39) {
        this.skippedInteractionCount += 1;
        return;
      }
      const event = parsed.data;
      if (event.type === 'navigate') {
        let url: URL;
        try { url = new URL(event.path, this.input.appUrl); } catch { this.skippedInteractionCount += 1; return; }
        if (url.origin !== this.appOrigin || sensitiveValue(url.pathname)) { this.skippedInteractionCount += 1; return; }
        const previous = this.events.at(-1);
        if (previous?.type === 'navigate' && previous.path === url.pathname) return;
        this.events.push({ id: randomUUID(), type: 'navigate', path: url.pathname });
      } else if (event.type === 'click') {
        this.events.push({ id: randomUUID(), type: 'click', selector: event.selector, label: event.label });
      } else if (event.type === 'fill' || event.type === 'select') {
        if (!this.input.recordSyntheticInputs || sensitiveField.test(`${event.selector} ${event.label}`) || sensitiveValue(event.value)) {
          this.skippedInteractionCount += 1;
          return;
        }
        this.events.push({ id: randomUUID(), ...event });
      }
    }).catch(() => { this.skippedInteractionCount += 1; });
  }

  status(): RecordingStatus {
    return {
      active: !this.stopped,
      browserOpen: !this.page.isClosed(),
      name: this.input.name,
      appUrl: this.input.appUrl,
      recordedStepCount: this.events.length,
      skippedInteractionCount: this.skippedInteractionCount,
      recordSyntheticInputs: this.input.recordSyntheticInputs,
      allowMutatingRequests: this.input.allowMutatingRequests,
    };
  }

  async stop(successText: string): Promise<Journey> {
    if (this.stopped) throw new Error('This recording has already stopped.');
    await this.eventQueue;
    const stopInput = recordingStopSchema.safeParse({ successText });
    if (!stopInput.success) throw new Error(stopInput.error.issues.map((issue) => issue.message).join(' '));
    const journeyInput = journeyInputSchema.safeParse({
      name: this.input.name,
      appUrl: this.input.appUrl,
      allowMutatingRequests: this.input.allowMutatingRequests,
      steps: [...this.events, { id: randomUUID(), type: 'assert-text', selector: 'body', expected: stopInput.data.successText, label: 'Expected successful result' }],
    });
    if (!journeyInput.success) throw new Error(journeyInput.error.issues.map((issue) => issue.message).join(' '));
    const journey = createJourney(journeyInput.data);
    await this.close();
    return journey;
  }

  async cancel(): Promise<void> { await this.close(); }

  private async close(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    await this.context.close().catch(() => undefined);
    if (this.closeBrowserOnStop) await this.browser.close().catch(() => undefined);
  }
}
