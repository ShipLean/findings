import { expect, test } from './support/fixtures.js';

test('stub collector: records a request, hangs, and refuses', async ({ page, app, collector }) => {
  await page.goto(app.url);
  const post = (body: string) =>
    page.evaluate(
      async ([url, sent]) => {
        try {
          return (await fetch(url!, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: sent })).status;
        } catch {
          return 'failed';
        }
      },
      [collector.url, body],
    );

  expect(await post('first')).toBe(204);
  expect(collector.requests).toHaveLength(1);
  expect(collector.requests[0]).toMatchObject({ method: 'POST', path: '/v1/findings', body: 'first' });

  collector.answer(429);
  expect(await post('second')).toBe(429);

  collector.hang();
  let answered = false;
  const third = post('third').finally(() => (answered = true));
  await collector.received(3);
  await page.evaluate(() => fetch('/').then((response) => response.text()));
  expect(answered).toBe(false);

  await collector.refuse();
  expect(await third).toBe('failed');
  expect(await post('fourth')).toBe('failed');
  expect(collector.requests).toHaveLength(3);

  await collector.listen();
  collector.answer(204);
  expect(await post('fifth')).toBe(204);
});
