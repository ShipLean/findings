import type { BrowserContext } from '@playwright/test';

declare global {
  interface Window {
    /** Every text the page wrote to `document.cookie`, as it wrote it. */
    cookieWrites: string[];
  }
}

/**
 * Playwright's clock doesn't expire cookies: the browser counts `Max-Age` on the machine's clock. This ends the session
 * cookie on the test's clock instead, by the `Max-Age` the page last wrote. A cookie written without one never ends, as
 * in a browser. The end is kept in `localStorage`, so that tabs and reloads agree. Add it before a page is opened.
 */
export async function expireCookiesOnTheTestClock(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const native = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')!;
    const read = () => native.get!.call(document) as string;
    const write = (text: string) => native.set!.call(document, text);
    const key = 'test.cookieEnds';
    window.cookieWrites = [];
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get() {
        const ends = localStorage.getItem(key);
        if (ends !== null && Date.now() >= Number(ends)) {
          write('findings_session=; Path=/; Max-Age=0');
          localStorage.removeItem(key);
        }
        return read();
      },
      set(text: string) {
        window.cookieWrites.push(text);
        if (text.startsWith('findings_session=')) {
          const age = /; Max-Age=(\d+)/.exec(text)?.[1];
          if (age === undefined) localStorage.removeItem(key);
          else localStorage.setItem(key, String(Date.now() + Number(age) * 1000));
        }
        write(text);
      },
    });
  });
}
