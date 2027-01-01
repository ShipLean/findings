import { expect, test } from './support/fixtures.js';

// `.invalid` never resolves, so nothing leaves the machine even if the guard were broken.
for (const address of ['http://findings.invalid/v1/findings', 'https://findings.invalid/v1/findings']) {
  test(`guard: a request to ${address} is stopped and recorded`, async ({ page, app, guard }) => {
    await page.goto(app.url);
    await page.evaluate(async (url) => {
      await fetch(url, { method: 'POST', body: 'x', keepalive: true }).catch(() => undefined);
    }, address);

    expect(guard.take().join()).toContain('findings.invalid');
  });
}

test("guard: Node's own fetch is stopped and recorded", async ({ guard }) => {
  await expect(fetch('http://findings.invalid/v1/findings')).rejects.toThrow('The guard stopped');
  await expect(fetch(new Request('https://findings.invalid/v1/findings'))).rejects.toThrow('The guard stopped');

  expect(guard.take()).toEqual(['http://findings.invalid/v1/findings', 'https://findings.invalid/v1/findings']);
});

test('guard: a request that leaves the machine fails the test', async ({ page, app }) => {
  test.fail();
  await page.goto(app.url);
  await page.evaluate(() => fetch('http://findings.invalid/').catch(() => undefined));
});
