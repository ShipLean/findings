import { readFileSync } from 'node:fs';
import type { Batch } from '../src/wire.js';
import { expect, test } from './support/fixtures.js';

const sample = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../contract/${name}`, import.meta.url), 'utf8'));

// The two literals are checked against the library's types by `npm run typecheck`, and against the samples here.
const fromWeb: Batch = {
  app: 'Notes App',
  library: 'js/0.1.0',
  person: '7b1e0f52-0c7e-4a0e-9d5f-3f1c2a6b8d10',
  session: '5f0c6b1d9e8a47c2b3d4e5f60718293a',
  sent: 1798695670100,
  events: [
    { name: 'user.active', tags: { admin: 'yes', backups: 's3' }, at: 1798695666000 },
    { name: 'note.exported', number: 12, tags: { format: 'pdf', variant: 'B' }, at: 1798695667000 },
  ],
};

const fromMcp: Batch = {
  app: 'ScribeWorks',
  library: 'mcp-dotnet/0.1.0',
  sent: 1798695670100,
  events: [
    {
      name: 'create_note',
      number: 3,
      tags: { template: 'q3' },
      at: 1798695667000,
      installation: 'notes.example.com',
      person: '5d0c9c1e-6a3b-4c55-8f0e-2b7f7f3f9a21',
      outcome: 'ok',
      durationMs: 412,
      agent: { clientInfo: null, originator: null, userAgent: 'claude-code/2.1.0 (cli)' },
    },
  ],
};

test("contract: both samples parse into the library's own types", () => {
  expect(sample('batch-js.json')).toStrictEqual(fromWeb);
  expect(sample('batch-mcp.json')).toStrictEqual(fromMcp);
});
