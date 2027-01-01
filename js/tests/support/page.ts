import type { Page } from '@playwright/test';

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

async function load(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const index = '/findings/index.js';
    window.findings = ((await import(index)) as typeof import('../../src/index.js')).findings;
  });
}
