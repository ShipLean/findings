import type { Page } from '@playwright/test';
import type { Batch } from '../../src/wire.js';

/** One call of `fetch` by the page: what it was given, noted as it was made. */
export interface SentRequest {
  url: string;
  body: string;
  keepalive?: boolean;
  credentials?: string;
  timeout?: number;
}

declare global {
  interface Window {
    findings: typeof import('../../src/index.js').findings;
    sent: SentRequest[];
    settled: number;
  }
}

/**
 * Opens the app with the built library on `window.findings`. Every `fetch` of the page is noted in `window.sent` as it is
 * made, so that a test can say that nothing was sent, and counted in `window.settled` once it has been answered.
 */
export async function open(page: Page, url: string): Promise<void> {
  await page.addInitScript(() => {
    const send = window.fetch;
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const timeouts = new WeakMap<AbortSignal, number>();
    AbortSignal.timeout = (ms) => {
      const signal = timeout(ms);
      timeouts.set(signal, ms);
      return signal;
    };
    window.sent = [];
    window.settled = 0;
    window.fetch = (input, init) => {
      window.sent.push({
        url: String(input),
        body: String(init?.body),
        keepalive: init?.keepalive,
        credentials: init?.credentials,
        timeout: init?.signal ? timeouts.get(init.signal) : undefined,
      });
      return send(input, init).finally(() => window.settled++);
    };
  });
  await page.goto(url);
  await load(page);
}

/** Imports the library again, as a page that was loaded again does. */
export async function load(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const index = '/findings/index.js';
    window.findings = ((await import(index)) as typeof import('../../src/index.js')).findings;
  });
}

/** A clock that stands still until the test moves it. */
export async function stopClock(page: Page, at = Date.UTC(2027, 0, 1)): Promise<void> {
  await page.clock.install({ time: at - 3_600_000 }); // time runs until the pause, however long that takes
  await page.clock.pauseAt(at);
}

/** What the page sent, as parsed bodies. */
export const batches = (page: Page): Promise<Batch[]> =>
  page.evaluate(() => window.sent.map((request) => JSON.parse(request.body) as Batch));

export const sentCount = (page: Page): Promise<number> => page.evaluate(() => window.sent.length);

/** Says that the tab was hidden or shown. */
export const hide = (page: Page, state: 'hidden' | 'visible'): Promise<void> =>
  page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
