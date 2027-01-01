import { readFileSync } from 'node:fs';
import { expect, test } from './support/fixtures.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

test('package: loads in a page and in Node, and says the version of package.json', async ({ page, app, collector }) => {
  await page.goto(app.url);
  const inPage = await page.evaluate(async (url) => {
    const [index, version] = ['/findings/index.js', '/findings/version.js'];
    const library = (await import(index!)) as typeof import('../src/index.js');
    library.findings.start({ app: 'ExampleApp', person: 1, collector: url });
    library.findings.track('deck.exported');
    return ((await import(version!)) as typeof import('../src/version.js')).LIBRARY;
  }, collector.url);
  const built = (file: string) => new URL(`../dist/${file}`, import.meta.url).href;
  const indexInNode = (await import(built('index.js'))) as typeof import('../src/index.js');
  const versionInNode = (await import(built('version.js'))) as typeof import('../src/version.js');

  expect(inPage).toBe(`js/${version}`);
  expect(versionInNode.LIBRARY).toBe(`js/${version}`);
  expect(Object.keys(indexInNode)).toEqual(['findings']);
});
