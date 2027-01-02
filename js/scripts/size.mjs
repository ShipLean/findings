// What a page downloads: dist/ bundled, minified and gzipped, as an app's own build would ship it. Fails over the limit.
// dist/ itself stays as tsc wrote it. Build first.
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

const LIMIT = 1900;

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
  bundle: true,
  minify: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  write: false,
});
const size = gzipSync(outputFiles[0].contents, { level: 9 }).length;

console.log(`Bundled, minified and gzipped: ${size} bytes of ${LIMIT}.`);
if (size > LIMIT) {
  console.error(`The package is ${size - LIMIT} bytes over its limit.`);
  process.exitCode = 1;
}
