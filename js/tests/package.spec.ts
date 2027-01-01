import { readFileSync } from 'node:fs';
import { expect, test } from './support/fixtures.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

test('package: loads in a page and in Node, and says the version of package.json', async ({ page, app }) => {
  await page.goto(app.url);
  const inPage = await page.evaluate(async () => {
    const path = '/findings/index.js';
    const library = (await import(path)) as typeof import('../src/index.js');
    library.findings.start({ app: 'ExampleApp', person: 1 });
    library.findings.track('deck.exported');
    return library.LIBRARY;
  });
  const built = new URL('../dist/index.js', import.meta.url).href;
  const inNode = (await import(built)) as typeof import('../src/index.js');

  expect(inPage).toBe(`js/${version}`);
  expect(inNode.LIBRARY).toBe(`js/${version}`);
});
