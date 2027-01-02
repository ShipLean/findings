import type { BrowserContext, Page } from '@playwright/test';
import type { Tags } from '../src/wire.js';
import { expireCookiesOnTheTestClock } from './support/cookieJar.js';
import { expect, test } from './support/fixtures.js';
import { batches, hide, load, open, sentCount, stopClock } from './support/page.js';

const ID = /^[0-9a-f]{32}$/;
const MINUTE = 60_000;

declare global {
  interface Window {
    /** Answers the oldest request that `holdFetch` kept back. */
    answer: (status: number) => void;
  }
}

test.beforeEach(async ({ page, context }) => {
  await expireCookiesOnTheTestClock(context);
  await stopClock(page);
});

const start = (page: Page, collector: string, person?: string, app = 'ExampleApp') =>
  page.evaluate((options) => window.findings.start(options), { app, collector, person });
const identify = (page: Page, person: string, tags?: Tags) =>
  page.evaluate(([id, all]) => window.findings.identify(id, all), [person, tags] as const);
const track = (page: Page, name: string) => page.evaluate((event) => window.findings.track(event), name);
const pagehide = (page: Page) => page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide')));

/** Moves the clock, then waits until every request has its answer: the limit on a request is on this clock too. */
async function run(page: Page, ms = 10_000): Promise<void> {
  await page.clock.runFor(ms);
  await expect.poll(() => page.evaluate(() => window.sent.length - window.settled)).toBe(0);
}

const names = async (page: Page) => (await batches(page)).map((batch) => batch.events.map((event) => event.name));
const sessions = async (page: Page) => (await batches(page)).map((batch) => batch.session);
const cookies = async (context: BrowserContext) =>
  (await context.cookies()).filter((cookie) => cookie.name === 'findings_session');

/** From here on nothing leaves the page, and each request waits until the test answers it. */
const holdFetch = (page: Page) =>
  page.evaluate(() => {
    const unanswered: ((response: Response) => void)[] = [];
    window.fetch = (input, init) => {
      window.sent.push({ url: String(input), body: String(init?.body) });
      return new Promise((resolve) => unanswered.push(resolve));
    };
    window.answer = (status) => unanswered.shift()!(new Response(null, { status }));
  });

/** What the page threw, unhandled rejections included, and what the library warned. */
function watch(page: Page): { warnings: string[]; errors: Error[] } {
  const seen = { warnings: [] as string[], errors: [] as Error[] };
  page.on('console', (message) => {
    if (message.type() === 'warning' && message.text().startsWith('findings:')) seen.warnings.push(message.text());
  });
  page.on('pageerror', (error) => seen.errors.push(error));
  return seen;
}

test('start alone sends session.active without a person, and sets the cookie with K7’s attributes', async ({
  page,
  context,
  app,
  collector,
}) => {
  await open(page, app.url);
  await start(page, collector.url);
  await run(page, 9_999);
  expect(await sentCount(page)).toBe(0);
  await run(page, 1);

  const [batch] = await batches(page);
  expect(Object.keys(batch!)).toEqual(['app', 'library', 'session', 'sent', 'events']);
  expect(batch!.session).toMatch(ID);
  expect(batch!.events).toEqual([{ name: 'session.active', at: Date.UTC(2027, 0, 1) }]);

  expect(await page.evaluate(() => window.cookieWrites)).toEqual([
    `findings_session=${batch!.session}; Path=/; Max-Age=1800; SameSite=Lax`,
  ]);
  expect(await cookies(context)).toEqual([
    expect.objectContaining({
      value: batch!.session,
      domain: '127.0.0.1',
      path: '/',
      sameSite: 'Lax',
      secure: false,
    }),
  ]);

  await run(page, 60 * MINUTE);
  expect(await sentCount(page)).toBe(1);
});

test('start: on https the cookie is Secure', async ({ page, context, app, collector, guard }) => {
  // Answered by the test from the page server: nothing goes to this address.
  await page.route('https://app.invalid/**', async (route) => {
    const response = await fetch(new URL(new URL(route.request().url()).pathname, app.url));
    await route.fulfill({
      status: response.status,
      contentType: response.headers.get('content-type')!,
      body: await response.text(),
    });
  });
  await open(page, 'https://app.invalid/');

  await start(page, collector.url);

  const [written] = await page.evaluate(() => window.cookieWrites);
  expect(written).toMatch(/^findings_session=[0-9a-f]{32}; Path=\/; Max-Age=1800; SameSite=Lax; Secure$/);
  expect(await cookies(context)).toEqual([expect.objectContaining({ domain: 'app.invalid', secure: true })]);
  // WebKit connects ahead to a page's host, although the test answers for it. The guard stopped that.
  expect(guard.take().filter((stopped) => stopped !== 'app.invalid:443')).toEqual([]);
});

test('a reload and a second tab send the same session', async ({ page, context, app, collector }) => {
  await open(page, app.url);
  await start(page, collector.url);
  await run(page);
  const [first] = await sessions(page);

  await page.reload();
  await load(page);
  await start(page, collector.url);
  await run(page);
  const tab = await context.newPage();
  await open(tab, app.url);
  await start(tab, collector.url);
  await run(tab);

  // Each load says it again, although the cookie was there.
  expect(await names(page)).toEqual([['session.active']]);
  expect(await names(tab)).toEqual([['session.active']]);
  expect([...(await sessions(page)), ...(await sessions(tab))]).toEqual([first, first]);
});

for (const [how, use] of [
  ['click', (page: Page) => page.mouse.click(10, 10)],
  ['key', (page: Page) => page.keyboard.press('a')],
  ['tab shown again', (page: Page) => hide(page, 'visible')],
] as const) {
  test(`a ${how} after 31 minutes starts a new session and sends both signals`, async ({ page, app, collector }) => {
    await open(page, app.url);
    await start(page, collector.url, 'p1');
    await run(page);

    await run(page, 31 * MINUTE);
    expect(await sentCount(page)).toBe(1);
    await use(page);
    await run(page);

    const [first, second] = await batches(page);
    expect(second!.session).toMatch(ID);
    expect(second!.session).not.toBe(first!.session);
    expect(second!.person).toBe('p1');
    expect(second!.events.map((event) => event.name)).toEqual(['session.active', 'user.active']);
  });

  test(`a ${how} every 10 minutes keeps the session`, async ({ page, app, collector }) => {
    await open(page, app.url);
    await start(page, collector.url, 'p1');
    await run(page);

    for (let index = 0; index < 6; index++) {
      await run(page, 10 * MINUTE);
      await use(page);
    }
    await track(page, 'deck.exported');
    await run(page);

    const [first, second] = await sessions(page);
    expect(second).toBe(first);
    expect(await names(page)).toEqual([['session.active', 'user.active'], ['deck.exported']]);
  });
}

test('track: after 31 minutes the event goes under a new session', async ({ page, app, collector }) => {
  await open(page, app.url);
  await start(page, collector.url);
  await run(page);

  await run(page, 31 * MINUTE);
  await track(page, 'deck.exported');
  await run(page);

  const [first, second] = await sessions(page);
  expect(second).not.toBe(first);
  expect(await names(page)).toEqual([['session.active'], ['session.active', 'deck.exported']]);
});

test('the cookie is written at most once a minute', async ({ page, app, collector }) => {
  await open(page, app.url);
  await start(page, collector.url);

  await run(page, 59_999);
  await page.keyboard.press('a');
  expect(await page.evaluate(() => window.cookieWrites.length)).toBe(1);
  await run(page, 1);
  await page.keyboard.press('a');

  expect(await page.evaluate(() => window.cookieWrites.length)).toBe(2);
});

test('two tabs used in turn for an hour keep one session', async ({ page, context, app, collector }) => {
  await open(page, app.url);
  await start(page, collector.url);
  await run(page);
  const tab = await context.newPage();
  await open(tab, app.url);
  await start(tab, collector.url);
  await run(tab);

  // Each tab on its own is used only every 40 minutes.
  for (const used of [page, tab, page, tab]) {
    await page.clock.runFor(20 * MINUTE);
    await used.keyboard.press('a');
  }
  for (const used of [page, tab]) {
    await track(used, 'deck.exported');
    await run(used);
  }

  const all = [...(await sessions(page)), ...(await sessions(tab))];
  expect(all).toHaveLength(4);
  expect(new Set(all).size).toBe(1);
});

for (const [how, answer] of [
  ['a 500', 500],
  ['a 200, which is not a 204', 200],
] as const) {
  test(`a signal is sent again until it is answered 204: after ${how}`, async ({ page, app, collector }) => {
    collector.answer(answer);
    await open(page, app.url);
    await start(page, collector.url, 'p1');
    await run(page);

    collector.answer(204);
    await run(page, MINUTE);
    await run(page, 60 * MINUTE);

    const [first, second, ...more] = await batches(page);
    expect(second!.events).toEqual(first!.events); // with the time it first had
    expect(second!.events.map((event) => event.name)).toEqual(['session.active', 'user.active']);
    expect(more).toEqual([]);
  });
}

test('a signal is sent again until it is answered 204: after no answer', async ({ page, app, collector }) => {
  collector.hang();
  await open(page, app.url);
  // The test says when the time is up, so that the request is sure to have arrived by then.
  await page.evaluate(() => {
    const controller = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = () => controller.signal;
    addEventListener('timeout', () => {
      controller.abort(new DOMException('', 'TimeoutError'));
      AbortSignal.timeout = timeout;
    });
  });
  await start(page, collector.url);
  await page.clock.runFor(10_000);
  await collector.received(1);
  await page.evaluate(() => dispatchEvent(new Event('timeout')));
  await expect.poll(() => page.evaluate(() => window.settled)).toBe(1);

  collector.answer(204);
  await run(page, MINUTE);

  expect(await names(page)).toEqual([['session.active'], ['session.active']]);
});

test('a signal is sent again until it is answered 204: after a reload before the answer', async ({
  page,
  app,
  collector,
}) => {
  collector.hang();
  await open(page, app.url);
  await start(page, collector.url, 'p1');
  await page.clock.runFor(10_000);
  await collector.received(1);
  const [session] = await sessions(page);

  collector.answer(204);
  await page.reload();
  await load(page);
  await start(page, collector.url, 'p1');
  await run(page);

  expect(await names(page)).toEqual([['session.active', 'user.active']]);
  expect(await sessions(page)).toEqual([session]);
});

test('a page with a signal and no events sends it when it closes', async ({ page, app, collector }) => {
  await open(page, app.url);
  await start(page, collector.url);

  await page.close();

  const [request] = await collector.received(1);
  expect(request!.body).toContain('"session.active"');
});

test('identify sends the person and the tags', async ({ page, app, collector }) => {
  await open(page, app.url);
  await start(page, collector.url);
  await run(page);

  await identify(page, 'u1', { admin: 'yes', seats: 3, trial: false });
  await run(page);

  const [, batch] = await batches(page);
  expect(batch!.person).toBe('u1');
  // The session was said already: the first person owes only user.active.
  expect(batch!.events).toEqual([
    { name: 'user.active', tags: { admin: 'yes', seats: 3, trial: false }, at: Date.UTC(2027, 0, 1) + 10_000 },
  ]);
});

test('identify: the same person with other tags changes only the next signal', async ({ page, app, collector }) => {
  await open(page, app.url);
  await start(page, collector.url);
  await identify(page, 'u1', { plan: 'free' });
  await identify(page, 'u1', { plan: 'team' });
  await run(page);

  await identify(page, 'u1', { plan: 'large' });
  await run(page, MINUTE);
  expect(await sentCount(page)).toBe(1);
  await run(page, 31 * MINUTE);
  await page.keyboard.press('a');
  await run(page);

  const [first, second] = await batches(page);
  expect(first!.events[1]!.tags).toEqual({ plan: 'team' });
  expect(second!.events[1]).toMatchObject({ name: 'user.active', tags: { plan: 'large' } });
});

test('identify: another person gets both signals, and what waited stays with the first', async ({
  page,
  app,
  collector,
}) => {
  await open(page, app.url);
  await start(page, collector.url, 'first');
  await run(page);
  await track(page, 'by.first');

  await identify(page, 'second', { admin: 'no' });
  await run(page, 0); // what waited goes at once: its answer comes before the clock moves on
  await run(page);

  expect((await batches(page)).slice(1).map((batch) => [batch.person, batch.events.map((event) => event.name)])).toEqual(
    [
      ['first', ['by.first']],
      ['second', ['session.active', 'user.active']],
    ],
  );
});

for (const [what, tags] of [
  ['a value that is null', { plan: null }],
  ['more than 400 characters', { a: 'v'.repeat(100), b: 'v'.repeat(100), c: 'v'.repeat(100), d: 'v'.repeat(100) }],
] as const) {
  test(`identify: bad tags are left out and user.active still goes: ${what}`, async ({ page, app, collector }) => {
    const seen = watch(page);
    await open(page, app.url);
    await start(page, collector.url);

    await identify(page, 'u1', tags as unknown as Tags);
    await run(page);

    const [batch] = await batches(page);
    expect(batch!.events[1]).toEqual({ name: 'user.active', at: Date.UTC(2027, 0, 1) });
    expect(seen.warnings).toEqual(['findings: person tags left out']);
  });
}

test('identify: an empty person is ignored with one warning', async ({ page, app, collector }) => {
  const seen = watch(page);
  await open(page, app.url);
  await start(page, collector.url, 'u1');
  await run(page);

  await identify(page, '');
  await identify(page, '');
  await track(page, 'deck.exported');
  await run(page);

  const [, batch] = await batches(page);
  expect([batch!.person, batch!.events.map((event) => event.name)]).toEqual(['u1', ['deck.exported']]);
  expect(seen.warnings).toEqual(['findings: person ignored: none']);
});

test('identify: a person of 201 characters is left out, and there is no user.active', async ({
  page,
  app,
  collector,
}) => {
  const seen = watch(page);
  await open(page, app.url);
  await start(page, collector.url);

  await identify(page, 'p'.repeat(201));
  await track(page, 'deck.exported');
  await run(page);

  const [batch] = await batches(page);
  expect(batch!.person).toBeUndefined();
  expect(batch!.events.map((event) => event.name)).toEqual(['session.active', 'deck.exported']);
  expect(seen.warnings).toEqual(['findings: person id left out: too long or unreadable text']);
});

test('identify: does nothing before start', async ({ page, app, collector }) => {
  await open(page, app.url);
  await identify(page, 'early');

  await start(page, collector.url);
  await run(page);

  const [batch] = await batches(page);
  expect([batch!.person, batch!.events.map((event) => event.name)]).toEqual([undefined, ['session.active']]);
});

test('the old call, start with a person, sends what it sent plus the session and the two signals', async ({
  page,
  app,
  collector,
}) => {
  await open(page, app.url);
  await start(page, collector.url, 'p1');
  await track(page, 'deck.exported');
  await run(page);

  const [batch] = await batches(page);
  expect([batch!.app, batch!.person]).toEqual(['ExampleApp', 'p1']);
  expect(batch!.session).toMatch(ID);
  expect(batch!.events.map((event) => event.name)).toEqual(['session.active', 'user.active', 'deck.exported']);
});

for (const how of ['ignored', 'throwing'] as const) {
  test(`cookies refused: one session while in use, and no error: writes ${how}`, async ({ page, app, collector }) => {
    const seen = watch(page);
    await open(page, app.url);
    await page.evaluate((throwing) => {
      const refuse = () => {
        if (throwing) throw new DOMException('', 'SecurityError');
        return '';
      };
      Object.defineProperty(document, 'cookie', { get: refuse, set: refuse });
    }, how === 'throwing');
    await start(page, collector.url);
    await run(page);

    // An hour in all, and never 30 minutes without use.
    for (let index = 0; index < 3; index++) {
      await run(page, 20 * MINUTE);
      await page.keyboard.press('a');
    }
    await track(page, 'in.use');
    await run(page);
    await run(page, 31 * MINUTE);
    await track(page, 'back');
    await run(page);

    const [first, second, third] = await sessions(page);
    expect(first).toMatch(ID);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
    expect(await names(page)).toEqual([['session.active'], ['in.use'], ['session.active', 'back']]);
    expect(seen.errors).toEqual([]);
  });
}

test('a listener never throws into the page, whatever the app has broken', async ({ page, context, app, collector }) => {
  const seen = watch(page);
  await open(page, app.url);
  await start(page, collector.url);
  await context.clearCookies();
  await page.evaluate(() => {
    crypto.getRandomValues = () => {
      throw new Error('broken');
    };
  });

  await page.keyboard.press('a');
  await page.mouse.click(10, 10);
  await run(page);

  expect(await sentCount(page)).toBe(1);
  expect(seen.errors).toEqual([]);
});

test('stop removes the cookie and sends nothing more, and start after it works', async ({
  page,
  context,
  app,
  collector,
}) => {
  await open(page, app.url);
  await start(page, collector.url, 'p1');
  await run(page);
  expect(await cookies(context)).toHaveLength(1);
  await track(page, 'dropped');

  await page.evaluate(() => window.findings.stop());
  await expect.poll(() => cookies(context)).toEqual([]); // WebKit tells Playwright a few ms late
  await track(page, 'after.stop');
  await identify(page, 'p2');
  await page.keyboard.press('a');
  await page.mouse.click(10, 10);
  await hide(page, 'visible');
  await run(page, 60 * MINUTE);
  await hide(page, 'hidden');
  await pagehide(page);
  expect(await sentCount(page)).toBe(1);
  expect(await cookies(context)).toEqual([]);

  await hide(page, 'visible');
  await start(page, collector.url);
  await run(page);

  const [first, second] = await batches(page);
  expect(second!.session).toMatch(ID);
  expect(second!.session).not.toBe(first!.session);
  expect(second!.person).toBeUndefined();
  expect(second!.events.map((event) => event.name)).toEqual(['session.active']);
});

test('stop: nothing is sent when the page closes', async ({ page, context, app, collector }) => {
  await open(page, app.url);
  await start(page, collector.url, 'p1');
  await track(page, 'dropped');
  await page.evaluate(() => window.findings.stop());

  await page.close();
  // A request made after the close arrives, so one made by the close would have. In Firefox, Playwright loses about 3 in 100.
  const tab = await context.newPage();
  await open(tab, app.url);
  await start(tab, collector.url);
  await pagehide(tab);

  const requests = await collector.received(1);
  expect(requests).toHaveLength(1);
  expect(requests[0]!.body).not.toContain('dropped');
});

for (const status of [204, 500]) {
  test(`stop: an answer that comes late, ${status}, changes nothing`, async ({ page, app, collector }) => {
    await open(page, app.url);
    await holdFetch(page);
    await start(page, collector.url);
    await page.clock.runFor(10_000);

    await page.evaluate(() => window.findings.stop());
    await start(page, collector.url);
    await page.evaluate((value) => window.answer(value), status);
    await page.clock.runFor(10_000);

    // A failure would have begun a pause, and a success marked the new signal as delivered.
    expect(await names(page)).toEqual([['session.active'], ['session.active']]);
  });
}

test('old answers change nothing: a late 204 for one person does not mark the next one as delivered', async ({
  page,
  app,
  collector,
}) => {
  await open(page, app.url);
  await holdFetch(page);
  await start(page, collector.url, 'first');
  await page.clock.runFor(10_000);

  await identify(page, 'second');
  await page.evaluate(() => window.answer(204));
  await page.clock.runFor(10_000);

  const [, batch] = await batches(page);
  expect([batch!.person, batch!.events.map((event) => event.name)]).toEqual([
    'second',
    ['session.active', 'user.active'],
  ]);
});

test('a full queue still has room for the signals, and the batch is under 64 KiB', async ({ page, app, collector }) => {
  await open(page, app.url);
  // The longest of everything, in characters of 3 bytes each.
  await start(page, collector.url, '€'.repeat(200), '€'.repeat(60));
  await page.evaluate(() => {
    const full = (name: string) => {
      const tags = { a: '', b: '', c: '', d: '' };
      let left = 400 - JSON.stringify({ name, tags, at: Date.now() }).length;
      for (const key of ['a', 'b', 'c', 'd'] as const) {
        tags[key] = '€'.repeat(Math.min(left, 100));
        left -= tags[key].length;
      }
      return tags;
    };
    window.findings.identify('€'.repeat(200), full('user.active'));
    for (let index = 0; index < 51; index++) window.findings.track(`e${index}`, undefined, full(`e${index}`));
  });

  await hide(page, 'hidden');

  const [request] = await collector.received(1);
  const [batch] = await batches(page);
  expect(batch!.events).toHaveLength(52);
  expect(batch!.events.map((event) => JSON.stringify(event).length).filter((length) => length === 400)).toHaveLength(51); // 50 events and user.active
  expect(batch!.events[1]!.tags).toBeDefined();
  expect(Buffer.byteLength(request!.body)).toBeGreaterThan(50_000); // the characters of 3 bytes are really there
  expect(Buffer.byteLength(request!.body)).toBeLessThan(65_536);
});

test('stop: the cookie is removed and stays removed when the page broke removeEventListener', async ({
  page,
  context,
  app,
  collector,
}) => {
  const seen = watch(page);
  await open(page, app.url);
  await start(page, collector.url);
  await run(page);
  expect(await cookies(context)).toHaveLength(1);
  await page.evaluate(() => {
    window.removeEventListener = () => {
      throw new Error('broken');
    };
  });

  await page.evaluate(() => window.findings.stop());
  await expect.poll(() => cookies(context)).toEqual([]); // WebKit tells Playwright a few ms late
  // The listeners are still there.
  await page.keyboard.press('a');
  await run(page, 60 * MINUTE);

  expect(await cookies(context)).toEqual([]);
  expect(await sentCount(page)).toBe(1);
  expect(seen.errors).toEqual([]);
});

test('a key or a press on a hidden page renews the session and sends nothing at once', async ({
  page,
  app,
  collector,
}) => {
  await open(page, app.url);
  await start(page, collector.url);
  await run(page);
  await hide(page, 'hidden');
  await run(page, 31 * MINUTE);

  await page.keyboard.press('a');
  await page.mouse.click(10, 10);
  expect(await sentCount(page)).toBe(1);
  await run(page);

  const [first, second] = await batches(page);
  expect(second!.session).not.toBe(first!.session);
  expect(second!.events.map((event) => event.name)).toEqual(['session.active']);
});

test('another tab’s session wins, and what waited goes under the one before', async ({ page, app, collector }) => {
  const other = '0123456789abcdef0123456789abcdef';
  await open(page, app.url);
  await start(page, collector.url);
  await run(page);
  await track(page, 'before');
  // As another tab would have written it.
  await page.evaluate((id) => void (document.cookie = `findings_session=${id}; Path=/`), other);

  await page.keyboard.press('a');
  await run(page, 0); // what waited goes at once: its answer comes before the clock moves on
  await run(page);

  const [first, second, third] = await batches(page);
  expect([second!.session, second!.events.map((event) => event.name)]).toEqual([first!.session, ['before']]);
  expect([third!.session, third!.events.map((event) => event.name)]).toEqual([other, ['session.active']]);
});

test('a new session is written to the cookie at once, inside the minute', async ({ page, context, app, collector }) => {
  await open(page, app.url);
  await start(page, collector.url);
  await context.clearCookies();

  await page.keyboard.press('a');

  expect(await page.evaluate(() => window.cookieWrites.length)).toBe(2);
  expect(await cookies(context)).toHaveLength(1);
});

test('identify: a person that can’t be sent after one that can takes the owed user.active with it', async ({
  page,
  app,
  collector,
}) => {
  await open(page, app.url);
  await start(page, collector.url);
  await identify(page, 'u1');

  await identify(page, 'p'.repeat(201));
  await run(page);

  const [batch] = await batches(page);
  expect([batch!.person, batch!.events.map((event) => event.name)]).toEqual([undefined, ['session.active']]);
});

for (const [when, again] of [
  ['between stop and start', ['stop', 'answer', 'start']],
  ['after a second start on a running library', ['start', 'answer']],
] as const) {
  test(`old answers change nothing: a 500 ${when} begins no pause`, async ({ page, app, collector }) => {
    await open(page, app.url);
    await holdFetch(page);
    await start(page, collector.url);
    await page.clock.runFor(10_000);

    for (const step of again) {
      if (step === 'stop') await page.evaluate(() => window.findings.stop());
      else if (step === 'start') await start(page, collector.url);
      else await page.evaluate(() => window.answer(500));
    }
    await page.clock.runFor(10_000);

    expect(await sentCount(page)).toBe(2);
  });
}

test('stop in a pause ends it: its end sends nothing after the next start', async ({ page, app, collector }) => {
  collector.answer(500);
  await open(page, app.url);
  await start(page, collector.url);
  await run(page); // fails: a pause until 1 minute from now

  await page.evaluate(() => window.findings.stop());
  collector.answer(204);
  await start(page, collector.url);
  await run(page);
  await run(page, 45_000);
  await track(page, 'kept'); // goes 5 seconds after the old pause would have ended
  await run(page, 9_999);
  expect(await sentCount(page)).toBe(2);
  await run(page, 1);

  expect((await names(page))[2]).toEqual(['kept']);
});

test('start with another collector is a stop that keeps the cookie, and then a start', async ({
  page,
  app,
  collector,
}) => {
  await open(page, app.url);
  await start(page, collector.url, 'p1');
  await run(page);
  await track(page, 'dropped');

  await start(page, `${collector.url}/other`);
  await run(page);

  const [first, second] = await batches(page);
  expect(await page.evaluate(() => window.sent[1]!.url)).toBe(`${collector.url}/other`);
  expect([second!.person, second!.session]).toEqual([undefined, first!.session]);
  expect(second!.events.map((event) => event.name)).toEqual(['session.active']);
});

test('start with another app is a stop that keeps the cookie, and then a start', async ({ page, app, collector }) => {
  await open(page, app.url);
  await start(page, collector.url, 'p1');
  await run(page);
  await track(page, 'dropped');

  await start(page, collector.url, undefined, 'OtherApp');
  await run(page);

  const [first, second] = await batches(page);
  expect([second!.app, second!.person, second!.session]).toEqual(['OtherApp', undefined, first!.session]);
  expect(second!.events.map((event) => event.name)).toEqual(['session.active']);
});
