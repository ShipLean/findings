import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import type { Batch } from '../src/wire.js';
import { expireCookiesOnTheTestClock } from './support/cookieJar.js';
import { expect, test } from './support/fixtures.js';
import { batches, hide, open, sentCount, stopClock } from './support/page.js';
import type { StubCollector } from './support/stubCollector.js';

const sample = readFileSync(new URL('../../contract/batch-js.json', import.meta.url), 'utf8').trim();
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

const start = (page: Page, collector: string, person: string | number = 'p1') =>
  page.evaluate(
    (options) => window.findings.start({ app: 'ExampleApp', ...options }),
    { collector, person },
  );
const track = (page: Page, ...names: string[]) =>
  page.evaluate((all) => all.forEach((name) => window.findings.track(name)), names);
/** The names of what was tracked: the two signals are session.spec.ts's. */
const names = (batch: Batch | undefined) =>
  batch?.events.map((event) => event.name).filter((name) => name !== 'session.active' && name !== 'user.active');
/** How many of the requests that have arrived hold the event. */
const carrying = (collector: StubCollector, name: string) =>
  collector.requests.filter((request) => names(JSON.parse(request.body) as Batch)?.includes(name)).length;
/** What the page warned, and what it threw, unhandled rejections included. */
function watch(page: Page): { warnings: string[]; errors: Error[] } {
  const seen = { warnings: [] as string[], errors: [] as Error[] };
  page.on('console', (message) => {
    if (message.type() === 'warning' && message.text().startsWith('findings:')) seen.warnings.push(message.text());
  });
  page.on('pageerror', (error) => seen.errors.push(error));
  return seen;
}

test('track: 50 events go out as one request, 10 seconds after the first', async ({ page, app, collector }) => {
  await stopClock(page);
  await open(page, app.url);
  await start(page, collector.url);

  await track(page, 'event0');
  await page.clock.runFor(5000);
  await track(page, ...Array.from({ length: 50 }, (_, index) => `event${index + 1}`));
  await page.clock.runFor(4999);
  expect(await sentCount(page)).toBe(0);
  await page.clock.runFor(1);

  expect(await sentCount(page)).toBe(1);
  const [request] = await collector.received(1);
  expect(names(JSON.parse(request!.body) as Batch)).toEqual(Array.from({ length: 50 }, (_, index) => `event${index}`));
  await page.clock.runFor(60_000);
  expect(await sentCount(page)).toBe(1);
});

for (const [how, leave] of [
  ['a link is followed', (page: Page, url: string) => page.evaluate((next) => location.assign(next), `${url}next`)],
  ['it is reloaded', (page: Page) => page.reload()],
  // Firefox under Playwright loses what a closing tab sends a few times in a hundred, whatever the page does: there the
  // tab goes to a blank page instead. With runBeforeUnload, WebKit doesn't close at all.
  [
    'the tab is closed, or in Firefox emptied',
    (page: Page, _url: string, browser: string) => (browser === 'firefox' ? page.goto('about:blank') : page.close()),
  ],
] as const) {
  test(`track: what waits is sent when the page is left: ${how}`, async ({ page, app, collector, browserName }) => {
    await stopClock(page); // the 10 seconds never pass, so only leaving can send
    await open(page, app.url);
    await start(page, collector.url);
    await track(page, 'deck.exported');
    expect(collector.requests).toHaveLength(0);

    await leave(page, app.url, browserName);

    // Leaving can send twice, and the two arrive in either order: the event is in exactly one of them. The second one
    // doesn't always get out, so only the event is waited for.
    await expect.poll(() => carrying(collector, 'deck.exported')).toBe(1);
  });
}

test('track: what waits is sent when the page is hidden, not when it is shown', async ({ page, app, collector }) => {
  await stopClock(page);
  await open(page, app.url);
  await start(page, collector.url);
  await track(page, 'deck.exported');

  await hide(page, 'visible');
  expect(await sentCount(page)).toBe(0);
  await hide(page, 'hidden');
  expect(await sentCount(page)).toBe(1);

  // A page can be left without being hidden first.
  await track(page, 'deck.shared');
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide')));
  expect(await sentCount(page)).toBe(2);
});

test('the request: no cookie, no preflight, and the body of contract/batch-js.json', async ({
  page,
  context,
  app,
  collector,
}) => {
  await context.addCookies([
    { name: 'session', value: 'secret', domain: '127.0.0.1', path: '/' },
    { name: 'findings_session', value: '5f0c6b1d9e8a47c2b3d4e5f60718293a', domain: '127.0.0.1', path: '/' },
  ]);
  await stopClock(page, 1798695666000);
  await open(page, app.url);
  // The cookies are ones the browser would send to both collectors.
  await page.evaluate((url) => fetch(url, { method: 'POST', credentials: 'include' }).catch(() => 0), collector.url);
  expect((await collector.received(1))[0]!.headers.cookie).toContain('session=secret');
  await page.evaluate(() => void (window.sent.length = window.settled = 0));

  const run = async (url: string) => {
    await page.evaluate((to) => window.findings.start({ app: 'Notes App', collector: to }), url);
    await hide(page, 'hidden'); // session.active goes alone, so the next batch is the sample's
    await expect.poll(() => page.evaluate(() => window.settled)).toBe(1);
    await page.evaluate(() =>
      window.findings.identify('7b1e0f52-0c7e-4a0e-9d5f-3f1c2a6b8d10', { admin: 'yes', backups: 's3' }),
    );
    await page.clock.setSystemTime(1798695667000);
    await page.evaluate(() => window.findings.track('note.exported', 12, { format: 'pdf', variant: 'B' }));
    await page.clock.setSystemTime(1798695670100);
    await hide(page, 'hidden');
    await page.clock.setSystemTime(1798695666000);
  };
  await run(collector.url);
  const requests = await collector.received(3);

  expect(requests.map((request) => request.method)).toEqual(['POST', 'POST', 'POST']);
  expect(requests[2]!.headers['content-type']).toBe('text/plain');
  expect(requests[2]!.headers.cookie).toBeUndefined();
  expect(requests[2]!.body).toBe(sample.replace('js/0.1.0', `js/${version}`));
  expect(await page.evaluate(() => window.sent[0])).toMatchObject({
    keepalive: true,
    credentials: 'omit',
    timeout: 10_000,
  });

  // A collector on the app's own address would get cookies by default.
  const sameOrigin = page.waitForRequest(`${app.url}v1/findings`);
  await page.evaluate(() => void (window.sent.length = window.settled = 0));
  await page.evaluate(() => window.findings.start({ app: 'Notes App', collector: '/v1/findings' }));
  await hide(page, 'hidden');
  expect((await (await sameOrigin).allHeaders()).cookie).toBeUndefined();
});

test('the request: no Referer from a page that would send its whole address, and still an Origin', async ({
  page,
  app,
  collector,
}) => {
  await stopClock(page);
  await open(page, `${app.url}private/doc?token=secret`);
  await page.evaluate(() => {
    const policy = Object.assign(document.createElement('meta'), { name: 'referrer', content: 'unsafe-url' });
    document.head.append(policy);
  });
  // The page's own requests do carry it.
  await page.evaluate((url) => fetch(url, { method: 'POST' }).catch(() => 0), collector.url);
  expect((await collector.received(1))[0]!.headers.referer).toContain('/private/doc?token=secret');

  await start(page, collector.url);
  await track(page, 'deck.exported');
  await hide(page, 'hidden');

  const [, request] = await collector.received(2);
  expect(request!.headers.referer).toBeUndefined();
  expect(request!.headers.origin).toBe(new URL(app.url).origin);
});

test('start: sends from localhost and under test automation', async ({ page, app, collector }) => {
  await stopClock(page);
  await open(page, app.url.replace('127.0.0.1', 'localhost'));
  expect(await page.evaluate(() => [location.hostname, navigator.webdriver])).toEqual(['localhost', true]);

  await start(page, collector.url);
  await track(page, 'deck.exported');
  await page.clock.runFor(10_000);

  expect((await collector.received(1))[0]!.headers.origin).toContain('//localhost:');
});

test('start: without a collector, sends to shiplean.app', async ({ page, app }) => {
  await stopClock(page);
  await open(page, app.url);

  await page.evaluate(() => {
    // Nothing may leave the machine: this fetch only notes the address.
    window.fetch = (input) => {
      window.sent.push({ url: String(input), body: '' });
      return Promise.resolve(new Response(null, { status: 204 }));
    };
    window.findings.start({ app: 'ExampleApp', person: 1 });
    window.findings.track('deck.exported');
  });
  await page.clock.runFor(10_000);

  expect(await page.evaluate(() => window.sent.map((request) => request.url))).toEqual([
    'https://shiplean.app/v1/findings',
  ]);
});

test('without start, nothing is sent and no cookie is written', async ({ page, context, app, collector }) => {
  await expireCookiesOnTheTestClock(context); // notes every write of a cookie
  await stopClock(page);
  await open(page, app.url);

  await track(page, 'app.opened');
  await page.evaluate(() => window.findings.identify('p1'));
  await page.keyboard.press('a');
  await page.clock.runFor(3_600_000);
  await hide(page, 'hidden');
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide')));

  expect(await sentCount(page)).toBe(0);
  expect(await page.evaluate(() => window.cookieWrites)).toEqual([]);
  expect(await context.cookies()).toEqual([]);

  // Both are seen once it starts.
  await start(page, collector.url);
  await page.clock.runFor(10_000);
  expect(await sentCount(page)).toBe(1);
  expect(await page.evaluate(() => window.cookieWrites)).toHaveLength(1);
});

test('track before start is dropped', async ({ page, app, collector }) => {
  await stopClock(page);
  await open(page, app.url);

  await track(page, 'app.opened');
  await start(page, collector.url);
  await track(page, 'deck.exported');
  await page.clock.runFor(10_000);

  expect(names((await batches(page))[0])).toEqual(['deck.exported']);
});

test('start: without a person only the session is sent, and an unusable person is ignored with one warning', async ({
  page,
  app,
  collector,
}) => {
  const seen = watch(page);
  await stopClock(page);
  await open(page, app.url);

  await page.evaluate((url) => {
    for (const person of ['', undefined, null, NaN, Infinity, {}]) {
      window.findings.start({ app: 'ExampleApp', person: person as string, collector: url });
    }
  }, collector.url);
  await page.clock.runFor(60_000);

  const [batch, ...more] = await batches(page);
  expect(more).toEqual([]);
  expect(batch!.person).toBeUndefined();
  expect(batch!.events.map((event) => event.name)).toEqual(['session.active']);
  expect(seen.warnings).toEqual(['findings: person ignored: none']);
});

test('a failure: the batch is dropped, then a pause of 1 minute, 2 minutes, up to 1 hour', async ({
  page,
  app,
  collector,
}) => {
  await stopClock(page);
  await open(page, app.url);
  await start(page, collector.url);
  let sends = 0;
  const sendsAfter = async (wait: number, name: string) => {
    await page.clock.runFor(wait - 1);
    expect(await sentCount(page)).toBe(sends);
    await page.clock.runFor(1);
    expect(await sentCount(page)).toBe(++sends);
    expect(names((await batches(page)).at(-1))).toEqual([name]);
    await expect.poll(() => page.evaluate(() => window.settled)).toBe(sends);
  };

  collector.answer(200); // only 204 is success
  await track(page, 'first');
  await sendsAfter(10_000, 'first');

  const pauses = [1, 2, 4, 8, 16, 32, 60, 60];
  for (const [index, minutes] of pauses.entries()) {
    collector.answer(429);
    if (index === pauses.length - 1) await collector.refuse(); // no answer at all counts the same
    await track(page, `after${index}`);
    await hide(page, 'hidden'); // sends nothing during a pause
    await hide(page, 'visible');
    await sendsAfter(minutes * 60_000, `after${index}`);
  }

  await collector.listen();
  collector.answer(204);
  await page.clock.runFor(3_600_000); // the last pause ends with no event waiting, and the signals still owed
  expect(await sentCount(page)).toBe(++sends);
  await expect.poll(() => page.evaluate(() => window.settled)).toBe(sends);
  await track(page, 'left');
  await hide(page, 'hidden'); // no pause now, so leaving sends again
  expect(await sentCount(page)).toBe(++sends);
  await expect.poll(() => page.evaluate(() => window.settled)).toBe(sends);

  await track(page, 'later');
  await sendsAfter(10_000, 'later');
  collector.answer(500);
  await track(page, 'refused');
  await sendsAfter(10_000, 'refused');
  await track(page, 'again');
  await sendsAfter(60_000, 'again'); // the success started the pauses over
});

for (const [what, bad] of [
  ['missing', undefined],
  ['not a string', 7],
  ['blank', '   '],
  ['61 characters', 'a'.repeat(61)],
  ['with U+0000', 'a\0'],
  ['with half a surrogate pair', `a${'😀'.slice(0, 1)}`],
] as const) {
  test(`start: an app that is ${what} doesn't start, and warns`, async ({ page, app, collector }) => {
    const seen = watch(page);
    await stopClock(page);
    await open(page, app.url);

    await page.evaluate(
      ([name, url]) => window.findings.start({ app: name as string, person: 'p1', collector: url as string }),
      [bad, collector.url] as const,
    );
    await track(page, 'deck.exported');
    await page.clock.runFor(60_000);

    expect(await sentCount(page)).toBe(0);
    expect(seen.warnings).toEqual(['findings: not started: bad app']);
  });
}

test('start: an app of 60 characters is sent, without the spaces around it', async ({ page, app, collector }) => {
  await stopClock(page);
  await open(page, app.url);
  await page.evaluate(
    (url) => window.findings.start({ app: `  ${'a'.repeat(60)}  `, person: 'p1', collector: url }),
    collector.url,
  );
  await track(page, 'deck.exported');
  await page.clock.runFor(10_000);

  expect((await batches(page))[0]!.app).toBe('a'.repeat(60));
});

test('a failure: leaving during the pause sends nothing', async ({ page, app, collector }) => {
  collector.answer(500);
  await stopClock(page);
  await open(page, app.url);
  await start(page, collector.url);
  await track(page, 'first');
  await page.clock.runFor(10_000);
  await expect.poll(() => page.evaluate(() => window.settled)).toBe(1);

  await track(page, 'second');
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide')));
  await hide(page, 'hidden');

  expect(await sentCount(page)).toBe(1);
});

test('a failure: a request that times out counts as one', async ({ page, app, collector }) => {
  collector.hang();
  await stopClock(page);
  await open(page, app.url);
  // The test says when the time is up, so that the request is sure to have arrived by then.
  await page.evaluate(() => {
    const controller = new AbortController();
    AbortSignal.timeout = () => controller.signal;
    addEventListener('timeout', () => controller.abort(new DOMException('', 'TimeoutError')));
  });
  await start(page, collector.url);
  await track(page, 'first');
  await page.clock.runFor(10_000);
  await collector.received(1);
  await page.evaluate(() => dispatchEvent(new Event('timeout')));
  await expect.poll(() => page.evaluate(() => window.settled)).toBe(1);

  await track(page, 'second');
  await page.clock.runFor(59_999);
  expect(await sentCount(page)).toBe(1);
  await page.clock.runFor(1);
  expect(await sentCount(page)).toBe(2);
});

test('a failure: requests that fail in one outage pause for 1 minute, not more', async ({ page, app }) => {
  await stopClock(page);
  await open(page, app.url);
  await page.evaluate(() => {
    const unanswered: ((response: Response) => void)[] = [];
    window.fetch = (input) => {
      window.sent.push({ url: String(input), body: '' });
      return new Promise((resolve) => unanswered.push(resolve));
    };
    addEventListener('outage', () => unanswered.splice(0).forEach((answer) => answer(new Response('', { status: 500 }))));
    window.findings.start({ app: 'ExampleApp', person: 'p1' });
  });
  for (let index = 0; index < 5; index++) {
    await track(page, 'deck.exported');
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide')));
  }
  expect(await sentCount(page)).toBe(5);

  await page.evaluate(() => dispatchEvent(new Event('outage')));
  await track(page, 'later');
  await page.clock.runFor(59_999);
  expect(await sentCount(page)).toBe(5);
  await page.clock.runFor(1);

  expect(await sentCount(page)).toBe(6);
});

test('a change of person during a pause: what waited is dropped, and nothing is sent', async ({
  page,
  app,
  collector,
}) => {
  collector.answer(500);
  await stopClock(page);
  await open(page, app.url);
  await start(page, collector.url, 'person0');
  await track(page, 'first');
  await page.clock.runFor(10_000);
  await expect.poll(() => page.evaluate(() => window.settled)).toBe(1);

  for (let index = 1; index <= 20; index++) {
    await track(page, `by.person${index - 1}`);
    await start(page, collector.url, `person${index}`);
  }
  expect(await sentCount(page)).toBe(1);

  await track(page, 'by.person20');
  await page.clock.runFor(60_000);

  expect(await sentCount(page)).toBe(2);
  const last = (await batches(page))[1]!;
  expect([last.person, names(last)]).toEqual(['person20', ['by.person20']]);
});

test('the limit: an event of 400 characters is kept, one of 401 is dropped', async ({ page, app, collector }) => {
  const seen = watch(page);
  await stopClock(page);
  await open(page, app.url);
  await start(page, collector.url);

  // Four tags fill what the rest of the event leaves of the length asked for.
  await page.evaluate(() => {
    const event = (name: string, length: number) => {
      const tags = { a: '', b: '', c: '', d: '' };
      let left = length - JSON.stringify({ name, tags, at: Date.now() }).length;
      for (const key of ['a', 'b', 'c', 'd'] as const) {
        tags[key] = 'v'.repeat(Math.min(left, 100));
        left -= tags[key].length;
      }
      window.findings.track(name, undefined, tags);
    };
    event('over', 401);
    event('full', 400);
  });
  await page.clock.runFor(10_000);

  const [batch] = await batches(page);
  expect(names(batch)).toEqual(['full']);
  expect(JSON.stringify(batch!.events.at(-1))).toHaveLength(400);
  expect(seen.warnings).toEqual(['findings: event dropped: over 400 characters']);
});

test('a wrapped console that tracks is warned once, and does not recurse', async ({ page, app, collector }) => {
  await stopClock(page);
  await open(page, app.url);
  await start(page, collector.url);

  const calls = await page.evaluate(() => {
    let count = 0;
    console.warn = () => {
      count++;
      window.findings.track('bad name');
    };
    window.findings.track('bad name');
    return count;
  });

  expect(calls).toBe(1);
});

test('track: tags that are a string or an array are never expanded', async ({ page, app, collector }) => {
  await stopClock(page);
  await open(page, app.url);
  await start(page, collector.url);

  const expanded = await page.evaluate(() => {
    const entries = Object.entries;
    const seen: unknown[] = [];
    Object.entries = (value: object) => {
      seen.push(value);
      return entries(value);
    };
    const track = window.findings.track as (name: string, number?: number, tags?: unknown) => void;
    track('string', 1, 'v'.repeat(1000));
    track('array', 1, ['v']);
    track('object', 1, { a: 1 });
    Object.entries = entries; // Playwright reads the answer with it
    return seen;
  });

  expect(expanded).toEqual([{ a: 1 }]);
});

test('a collector that hangs: leaving the page is not held up', async ({ page, app, collector }) => {
  collector.hang();
  await stopClock(page);
  await open(page, app.url);
  await start(page, collector.url);
  await track(page, 'deck.exported');

  await page.goto(`${app.url}next`, { timeout: 5000 });

  expect(await page.title()).toBe('ExampleApp');
  // Leaving sends twice, in either order: the unanswered signals go both times, the event once.
  const requests = await collector.received(2);
  expect(requests.flatMap((request) => names(JSON.parse(request.body) as Batch))).toEqual(['deck.exported']);
});

test('track: a circular tag, a BigInt and a getter that throws lose that event only', async ({
  page,
  app,
  collector,
}) => {
  const seen = watch(page);
  await stopClock(page);
  await open(page, app.url);
  await start(page, collector.url);

  await page.evaluate(() => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const throwing = {
      get broken(): string {
        throw new Error('broken');
      },
    };
    const track = window.findings.track as (name: string, number?: unknown, tags?: unknown) => void;
    track('first');
    track('circular', 1, circular);
    track('bigint.tag', 1, { big: 1n });
    track('bigint.number', 1n);
    track('getter', 1, throwing);
    track('last');
  });
  await page.clock.runFor(10_000);

  expect(names((await batches(page))[0])).toEqual(['first', 'last']);
  expect(seen.warnings).toEqual(['findings: event dropped: bad tags']); // one warning, however many are dropped
  expect(seen.errors).toEqual([]);
});

const dropped: [why: string, call: string][] = [
  ['bad name', `track('has space')`],
  ['bad name', `track('')`],
  ['bad name', `track('.first')`],
  ['bad name', `track('n'.repeat(101))`],
  ['bad name', `track(7)`],
  ['bad name', `track('e\\0')`],
  ['bad name', `track('e' + '😀'.slice(0, 1))`],
  ['bad tags', `track('e', 1, { 't\\0': 1 })`],
  ['bad tags', `track('e', 1, { ['t' + '😀'.slice(0, 1)]: 1 })`],
  ['bad tags', `track('e', 1, { t: 'v\\0' })`],
  ['bad tags', `track('e', 1, { t: '😀'.slice(0, 1) })`],
  ['bad tags', `track('e', 1, { t: '😀'.slice(1) })`],
  ['bad number', `track('e', NaN)`],
  ['bad number', `track('e', Infinity)`],
  ['bad number', `track('e', -Infinity)`],
  ['bad number', `track('e', '7')`],
  ['bad tags', `track('e', 1, { t: NaN })`],
  ['bad tags', `track('e', 1, { t: Infinity })`],
  ['bad tags', `track('e', 1, { t: -Infinity })`],
  ['bad tags', `track('e', 1, { t: null })`],
  ['bad tags', `track('e', 1, { t: {} })`],
  ['bad tags', `track('e', 1, { t: 'v'.repeat(101) })`],
  ['bad tags', `track('e', 1, { ['k'.repeat(41)]: 1 })`],
  ['bad tags', `track('e', 1, { '': 1 })`],
  ['bad tags', `track('e', 1, Object.fromEntries([...Array(11).keys()].map((i) => ['k' + i, i])))`],
  ['bad tags', `track('e', 1, ['a'])`],
  ['bad tags', `track('e', 1, 'pdf')`],
  ['over 400 characters', `track('e', 1, { a: 'v'.repeat(100), b: 'v'.repeat(100), c: 'v'.repeat(100), d: 'v'.repeat(100) })`],
  ['it could not be read', `track('e', 1, { get t() { throw new Error() } })`],
];

for (const [why, call] of dropped) {
  test(`track: ${call} is dropped with a warning`, async ({ page, app, collector }) => {
    const seen = watch(page);
    await stopClock(page);
    await open(page, app.url);
    await start(page, collector.url);

    await page.evaluate(`window.findings.${call}; window.findings.track('kept')`);
    await page.clock.runFor(10_000);

    expect(names((await batches(page))[0])).toEqual(['kept']);
    expect(seen.warnings).toEqual([`findings: event dropped: ${why}`]);
    expect(seen.errors).toEqual([]);
  });
}

test('track: a bad name is dropped and the others are sent', async ({ page, app, collector }) => {
  const seen = watch(page);
  await stopClock(page);
  await open(page, app.url);
  await start(page, collector.url);
  const longest = 'n'.repeat(100);

  await track(page, 'Deck._:/-9', 'bad name', longest);
  await page.evaluate(() => {
    const ten = Object.fromEntries([...Array(8).keys()].map((index) => [`k${index}`, index]));
    const tags = { ...ten, ['k'.repeat(40)]: false, long: '😀'.repeat(50), unset: undefined as unknown as string };
    window.findings.track('limits', undefined, tags);
    tags.k0 = 99; // what was tracked stays as it was
    window.findings.track('nulls', null as unknown as number, null as unknown as Record<string, string>);
  });
  await page.clock.runFor(10_000);

  const [batch] = await batches(page);
  expect(names(batch)).toEqual(['Deck._:/-9', longest, 'limits', 'nulls']);
  const [, , , , limits, nulls] = batch!.events; // after the two signals and two events
  expect(Object.keys(limits!.tags!)).toHaveLength(10);
  expect(limits!.tags!.k0).toBe(0);
  expect(Object.keys(nulls!)).toEqual(['name', 'at']);
  expect(seen.warnings).toHaveLength(1);
});

for (const [what, id] of [
  ['one of 201 characters', 'p'.repeat(201)],
  ['one with U+0000', 'p\0'],
  ['one with half a surrogate pair', `p${'😀'.slice(0, 1)}`],
] as const) {
  test(`a person's id that can't be sent is left out, and the events still go: ${what}`, async ({
    page,
    app,
    collector,
  }) => {
    const seen = watch(page);
    await stopClock(page);
    await open(page, app.url);

    await start(page, collector.url, id);
    await track(page, 'app.opened');
    await page.clock.runFor(10_000);

    const [batch] = await batches(page);
    expect(batch!.events.map((event) => event.name)).toEqual(['session.active', 'app.opened']);
    expect(Object.keys(batch!)).toEqual(['app', 'library', 'session', 'sent', 'events']);
    expect(seen.warnings).toEqual(['findings: person id left out: too long or unreadable text']);
  });
}

test("a person's id of 200 characters is sent whole, emoji included", async ({ page, app, collector }) => {
  await stopClock(page);
  await open(page, app.url);
  await start(page, collector.url, '😀'.repeat(100));
  await track(page, 'deck.exported');
  await page.clock.runFor(10_000);

  expect((await batches(page))[0]!.person).toBe('😀'.repeat(100));
});

test('a change of person: what waited goes out under the first one', async ({ page, app, collector }) => {
  await stopClock(page);
  await open(page, app.url);
  await start(page, collector.url, 'first');
  await track(page, 'by.first');
  await start(page, collector.url, 'first');
  expect(await sentCount(page)).toBe(0);

  await start(page, collector.url, 'second');
  expect(await sentCount(page)).toBe(1);
  // The limit on a request is on the test's clock too: 10 seconds on, one that isn't answered yet would count as failed.
  await expect.poll(() => page.evaluate(() => window.settled)).toBe(1);
  await track(page, 'by.second');
  await page.clock.runFor(10_000);

  expect((await batches(page)).map((batch) => [batch.person, names(batch)])).toEqual([
    ['first', ['by.first']],
    ['second', ['by.second']],
  ]);
});

test('nothing throws into the page, whatever the app passes or has broken', async ({ page, app, collector }) => {
  const seen = watch(page);
  await stopClock(page);
  await open(page, app.url);

  await page.evaluate((url) => {
    const start = window.findings.start as (options?: unknown) => void;
    start();
    start(null);
    start({
      get person(): string {
        throw new Error('broken');
      },
    });
    console.warn = () => {
      throw new Error('broken');
    };
    window.findings.track('bad name');
    window.findings.track(Symbol() as unknown as string);
    start({ app: 1n, person: 'p', collector: url });
    window.findings.track('deck.exported');
  }, collector.url);
  await page.clock.runFor(10_000);

  for (const broken of [
    () => {
      throw new Error('broken');
    },
    () => undefined,
    () => Promise.resolve(undefined),
    () => Promise.reject(new Error('broken')),
  ]) {
    await page.clock.runFor(3_600_000);
    await page.evaluate(`window.fetch = ${broken.toString()}; window.findings.track('deck.exported')`);
    await page.clock.runFor(3_600_000);
  }

  expect(seen.errors).toEqual([]);
});

test('without a window, as on a server, nothing waits and nothing is sent', async () => {
  const built = new URL('../dist/index.js', import.meta.url).href;
  const { findings } = (await import(built)) as typeof import('../src/index.js');
  const timers: unknown[] = [];
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((...args: Parameters<typeof real>) => {
    timers.push(args);
    return real(...args);
  }) as typeof real;

  try {
    findings.start({ app: 'ExampleApp', person: 1 });
    findings.track('deck.exported');
  } finally {
    globalThis.setTimeout = real;
  }

  expect(timers).toEqual([]);
});
