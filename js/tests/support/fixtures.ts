import { expect, test as base } from '@playwright/test';
import { AppServer } from './appServer.js';
import { Guard } from './guard.js';
import { StubCollector } from './stubCollector.js';

/** Every spec imports `test` from here, never from Playwright, so that the guard is always on. */
export const test = base.extend<{ guard: Guard; collector: StubCollector; app: AppServer }>({
  guard: [
    async ({}, use) => {
      const guard = new Guard();
      await guard.listen();
      await use(guard);
      await guard.close();
      expect(guard.take(), 'requests that would have left the machine').toEqual([]);
    },
    { auto: true },
  ],
  proxy: async ({ guard }, use) => {
    await use({ server: guard.url, bypass: '127.0.0.1,localhost' });
  },
  collector: async ({}, use) => {
    const collector = new StubCollector();
    await collector.listen();
    await use(collector);
    await collector.refuse();
  },
  app: async ({}, use) => {
    const app = new AppServer();
    await app.listen();
    await use(app);
    await app.close();
  },
});

export { expect };
