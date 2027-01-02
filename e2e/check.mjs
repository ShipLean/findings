// Clicks a page and calls an MCP server, both with the packed packages, then compares every number ShipLean gives back.
// e2e/run.sh runs it from a folder outside the repository that has the packages installed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { chromium } from 'playwright';

const need = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const here = import.meta.dirname;
const collector = need('E2E_COLLECTOR');
const shiplean = need('E2E_SHIPLEAN').replace(/\/+$/, '');
const projects = need('E2E_PROJECTS').split(',');
const token = need('SHIPLEAN_AGENT_TOKEN');
const serverDll = need('E2E_SERVER_DLL');
const stopCommand = process.env.E2E_STOP;
const startCommand = process.env.E2E_START;
const local = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(shiplean).hostname);

// The token stays here: the servers and the stop and start commands don't get it.
const childEnv = { ...process.env };
for (const name of ['SHIPLEAN_AGENT_TOKEN', 'SHIPLEAN_SIGN_IN_EMAIL', 'SHIPLEAN_SIGN_IN_PASSWORD']) delete childEnv[name];

const names = ['note.exported', 'note.pinned', 'add_note', 'delete_note'];
const differences = [];
const cleanups = [];
let compared = 0;
let ending = false; // on the way out: nothing new is started, and no more is stopped
let shipleanDown = false; // from the moment --stop runs until --start has
let command = Promise.resolve(); // the --stop or --start under way

const cleanup = (close) => (ending ? close() : cleanups.push(close));

// In a process group of its own, so that Ctrl-C doesn't cut it off half way.
function shell(line) {
  command = new Promise((done, fail) => {
    const child = spawn(line, { shell: true, detached: true, env: childEnv, stdio: ['ignore', 'ignore', 'inherit'] });
    child.on('error', fail);
    child.on('exit', (code) => (code === 0 ? done() : fail(new Error(`${line} failed (${code})`))));
  });
  return command;
}

async function startShipLean() {
  await shell(startCommand);
  shipleanDown = false;
}

function compare(request, actual, expected) {
  compared++;
  if (isDeepStrictEqual(actual, expected)) return;
  differences.push(`${request}\n  expected ${JSON.stringify(expected)}\n  got      ${JSON.stringify(actual)}`);
}

const step = (text) => console.log(`- ${text}`);

/** Asks until `ask` answers true, and says what it waited for when it doesn't in time. */
async function until(what, seconds, ask) {
  const end = performance.now() + seconds * 1000;
  for (;;) {
    if (await ask()) return;
    if (performance.now() > end) throw new Error(`Waited ${seconds} s for ${what}.`);
    await delay(250);
  }
}

const answers = (address) =>
  fetch(address, { signal: AbortSignal.timeout(2000) }).then(
    () => true,
    () => false,
  );

/** The JSON-RPC answer, whether it came as JSON or as one server-sent event. */
const rpcAnswer = (text) => JSON.parse(text.startsWith('{') ? text : text.match(/^data: (.*)$/m)[1]);

const rpc = (name, args) => JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
const rpcHeaders = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };

async function report(project, args = {}) {
  const response = await fetch(`${shiplean}/mcp`, {
    method: 'POST',
    headers: { ...rpcHeaders, Authorization: `Bearer ${token}` },
    body: rpc('findings_report', { project, days: 1, ...args }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`findings_report for ${project}: HTTP ${response.status}`);
  const { result, error } = rpcAnswer(await response.text());
  if (error || result.isError) throw new Error(`findings_report for ${project}: ${JSON.stringify(error ?? result.content)}`);
  return result.structuredContent;
}

const uses = (read, name) => read.names.filter((row) => row.name === name).reduce((sum, row) => sum + row.uses, 0);
const total = (read, name) => read.names.filter((row) => row.name === name).reduce((sum, row) => sum + (row.number_total ?? 0), 0);

// ---- The page ----

async function servePage() {
  const files = { '/': [join(here, 'web/index.html'), 'text/html'], '/page.js': [join(here, 'web/page.js'), 'text/javascript'] };
  const dist = join(here, 'node_modules/@shiplean/findings/dist');
  const server = createServer((request, response) => {
    const path = new URL(request.url, 'http://page').pathname;
    const library = path.match(/^\/findings\/([\w.-]+\.js)$/);
    const [file, type] = library ? [join(dist, library[1]), 'text/javascript'] : (files[path] ?? []);
    if (!file) return response.writeHead(404).end();
    response.writeHead(200, { 'Content-Type': type }).end(readFileSync(file));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  cleanup(() => {
    server.closeAllConnections();
    server.close();
  });
  return server.address().port;
}

async function startBrowser() {
  const own = ['127.0.0.1', 'localhost', '*.notes.example.com', '*.notes.example.org'];
  const collectorHost = new URL(collector).hostname;
  const browser = await chromium.launch({
    // Anything but this machine's names and the collector goes to a proxy that isn't there.
    proxy: { server: 'http://127.0.0.1:9', bypass: [...own, collectorHost].join(',') },
    // The signals are this script's to handle: it has more to put back than the browser.
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    args: ['--host-resolver-rules=MAP *.notes.example.com 127.0.0.1, MAP *.notes.example.org 127.0.0.1'],
  });
  cleanup(() => browser.close());
  return browser;
}

/** The collector's answer to the page's next batch that has `holding` in it. */
const sends = (page, seconds, holding) =>
  page.waitForResponse(
    (response) =>
      response.url() === collector && response.request().method() === 'POST' && response.request().postData().includes(holding),
    { timeout: seconds * 1000 },
  );

/** A tab in `context`, which is one browser: its tabs share the session's cookie. `stored` is the answer to who is signed in. */
async function openPage(context, installation, app, person) {
  const page = await context.newPage();
  page.on('pageerror', (error) => differences.push(`The page ${installation} threw: ${error.message}`));
  // The library sends by itself, so this listens before the page opens.
  const stored = sends(page, 30, '"user.active"');
  stored.catch(() => {}); // who awaits it gets the failure
  await page.goto(`http://${installation}/?${new URLSearchParams({ app, person, collector })}`);
  await page.locator('body[data-ready]').waitFor();
  return { page, stored };
}

/** Clicks each button, and checks that the page did its own work. */
async function click(page, ...buttons) {
  const done = page.getByTestId('done');
  const before = Number(await done.textContent());
  for (const button of buttons) await page.getByTestId(button).click();
  compare(`The page's own count after clicking ${buttons.join(', ')}`, Number(await done.textContent()), before + buttons.length);
}

// ---- The MCP server ----

async function startServer(app) {
  const child = spawn('dotnet', [serverDll], {
    env: { ...childEnv, ASPNETCORE_URLS: 'http://127.0.0.1:0', App: app, Findings__Collector: collector },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const server = { child, log: '' };
  child.stdout.on('data', (data) => (server.log += data));
  child.stderr.on('data', (data) => (server.log += data));
  // Waited for, so that nothing is left running when the script ends.
  cleanup(
    () =>
      new Promise((done) => {
        if (child.exitCode !== null || child.signalCode !== null) return done();
        child.once('exit', done);
        child.kill();
      }),
  );
  await until(`the MCP server of ${app} to listen`, 30, () => {
    if (child.exitCode !== null) throw new Error(`The MCP server of ${app} stopped:\n${server.log}`);
    server.port = server.log.match(/Now listening on: http:\/\/127\.0\.0\.1:(\d+)/)?.[1];
    return server.port !== undefined;
  });
  return server;
}

/** One tool call as a person's agent makes it, to the host name that says which installation it is. */
async function call(server, installation, person, tool) {
  const text = await new Promise((done, fail) => {
    const sent = httpRequest(
      {
        host: '127.0.0.1',
        port: server.port,
        path: '/mcp',
        method: 'POST',
        headers: { ...rpcHeaders, Host: installation, 'User-Agent': 'claude-code/2.1.0 (cli)', 'X-E2E-Person': person },
        signal: AbortSignal.timeout(5000),
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (data) => (body += data));
        response.on('end', () => done(body));
      },
    );
    sent.on('error', fail);
    sent.end(rpc(tool, {}));
  });
  const { result } = rpcAnswer(text);
  compare(`The answer to ${tool} on ${installation}`, Boolean(result.isError), tool === 'delete_note');
  if (tool === 'add_note') compare(`The text of ${tool} on ${installation}`, result.content[0].text, 'added');
}

// ---- What ShipLean gives back ----

// Every report here is of one installation or of none, and everyone in it is active on the one day it counts.
// `sessions` and `sessionAdoption` are null for an agents' tool, whose calls have no session.
const row = (name, source, people, count, adoption, share, sessions, sessionAdoption, per100, number = null) => ({
  name,
  source,
  people,
  uses: count,
  uses_before: 0,
  number_total: number,
  adoption_percent: adoption,
  people_share_percent: share,
  sessions,
  session_adoption_percent: sessionAdoption,
  uses_per_100_sessions: per100,
  installations: count === 0 ? 0 : 1,
});
const together = (people, count, sessions, sessionAdoption, per100) => ({
  people,
  people_share_percent: 100,
  uses: count,
  uses_before: 0,
  change_percent: null,
  adoption_percent: 100,
  sessions,
  session_adoption_percent: sessionAdoption,
  uses_per_100_sessions: per100,
  installations: 1,
});
const tag = (value, people, count) => ({ value, people, uses: count, uses_before: 0, installations: 1, compared: null });
// Over 1 day, active a day is the number of active people.
const active = (people, sessions) => ({
  active_people: people,
  active_daily: people,
  sessions,
  installations: 1,
  installations_left_out: 0,
  compared: null,
});

async function compareReport(project, app, args, expected) {
  const request = `findings_report ${JSON.stringify({ project, days: 1, ...args })}`;
  const read = await report(project, args);
  for (const [key, value] of Object.entries({ project, app, days: 1, installation: args.installation ?? null, ...expected })) {
    if (key === 'names') {
      compare(`${request}, the number of rows`, read.names.length, value.length);
      value.forEach((one, index) => compare(`${request}, names[${index}]`, read.names[index], one));
    } else compare(`${request}, ${key}`, read[key], value);
  }
}

async function signIn() {
  const response = await fetch(`${shiplean}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: need('SHIPLEAN_SIGN_IN_EMAIL'), password: need('SHIPLEAN_SIGN_IN_PASSWORD') }),
  });
  if (!response.ok) throw new Error(`Signing in: HTTP ${response.status}`);
  const cookie = response.headers
    .getSetCookie()
    .map((one) => one.split(';')[0])
    .join('; ');
  return async (path) => {
    const read = await fetch(`${shiplean}${path}`, { headers: { Cookie: cookie } });
    if (!read.ok) throw new Error(`GET ${path}: HTTP ${read.status}`);
    return read.json();
  };
}

// `sessions` of `all` are the ones with the name: none for an agents' tool, which shows dashes.
const viewRow = (name, source, count, { people = 1, active = 1, adoption = 100, sessions = null, all = 1 } = {}) => ({
  name,
  source,
  sourceLabel: source === 'web' ? 'Web' : 'MCP tool',
  adoptionLabel: `${adoption}%`,
  adoptionLongLabel: `${adoption}% adoption`,
  sessionAdoptionLabel: sessions === null ? '–' : `${(100 * sessions) / all}%`,
  sessionAdoptionLongLabel: sessions === null ? null : `${(100 * sessions) / all}% adoption`,
  peopleLabel: `${people} (${(100 * people) / active}%)`,
  peopleLongLabel: `${people} ${people === 1 ? 'person' : 'people'} (${(100 * people) / active}%)`,
  sessionsLabel: sessions === null ? '–' : String(sessions),
  sessionsLongLabel: sessions === null ? null : `${sessions} ${sessions === 1 ? 'session' : 'sessions'}`,
  usesLabel: String(count),
  usesBeforeLabel: '0',
  changeLabel: 'New',
});

const agents = (calls) => ({
  totalLabel: `${calls} tool ${calls === 1 ? 'call' : 'calls'} in the same 28 days`,
  rows: [{ name: 'Claude Code', label: `${calls} (100%)`, barPercent: 100 }],
});

async function compareView(get, id, app, installation, listed, expected) {
  const path = `/api/projects/${id}/findings?installation=${encodeURIComponent(installation)}`;
  const view = await get(path);
  const request = `GET ${path}`;
  const whole = {
    appName: app,
    periodLabel: 'Last 28 days, compared with the 28 before',
    installationsLabel: installation,
    activePeopleLabel: '1.0 active a day · 1 in 28 days · 1 session',
    installation,
    empty: false,
    namesNote: null,
    ...expected,
  };
  for (const [key, value] of Object.entries(whole)) compare(`${request}, ${key}`, view[key], value);
  for (const name of listed) {
    compare(
      `${request}, installations, ${name}`,
      view.installations.find((one) => one.name === name),
      { name, label: `${name}, new this week` },
    );
  }
}

// ---- The run ----

async function run() {
  const apps = [];
  for (const project of projects) apps.push((await report(project)).app);
  const [notes, other] = projects;
  const [notesApp, otherApp] = apps;
  assert.notEqual(notesApp, otherApp, 'The two projects need different app names.');
  step(`${notes} collects for "${notesApp}", ${other} for "${otherApp}"`);

  const port = await servePage();
  const run = Date.now().toString(36);
  const one = `r${run}.notes.example.com:${port}`;
  const two = `r${run}.notes.example.org:${port}`;
  const down = `down-r${run}.notes.example.com:${port}`;

  const long = { names, days: 180 };
  const beforeNotes = await report(notes, long);
  const beforeOther = await report(other, long);

  const browser = await startBrowser();
  const server = await startServer(notesApp);
  const otherServer = await startServer(otherApp);

  step('clicking and calling');
  const open = async (installation, app, person) => openPage(await browser.newContext(), installation, app, person);
  const tabs = [
    await open(one, notesApp, 'person-1'),
    await open(one, notesApp, 'person-2'),
    await open(two, notesApp, 'person-2'),
    await open(one, otherApp, 'person-1'),
  ];
  // A second tab in the third browser, and the same person in one more: 1 active person and 2 sessions there.
  tabs.push(await openPage(tabs[2].page.context(), two, notesApp, 'person-2'));
  tabs.push(await open(two, notesApp, 'person-2'));
  // Shares count from the first time somebody was said to be signed in, so the uses come after that is stored.
  for (const [index, response] of (await Promise.all(tabs.map((tab) => tab.stored))).entries()) {
    compare(`The collector's answer to who is signed in on page ${index + 1}`, response.status(), 204);
  }

  const pages = tabs.slice(0, 4).map((tab) => tab.page);
  const sent = pages.map((page) => sends(page, 30, '"note.'));
  await click(pages[0], 'export-pdf', 'export-text', 'pin');
  await click(pages[1], 'export-pdf');
  await click(pages[2], 'export-pdf');
  await click(pages[3], 'export-text');
  await call(server, one, 'person-1', 'add_note');
  await call(server, one, 'person-1', 'add_note');
  await call(server, one, 'person-1', 'delete_note');
  await call(server, one, 'person-2', 'add_note');
  await call(otherServer, one, 'person-1', 'add_note');

  step('waiting for both sends');
  for (const [index, response] of (await Promise.all(sent)).entries()) {
    compare(`The collector's answer to page ${index + 1}`, response.status(), 204);
  }
  await until('the tool calls to show in findings_report', 60, async () => {
    const [mine, theirs] = [await report(notes, { names, installation: one }), await report(other, { names, installation: one })];
    return uses(mine, 'add_note') >= 3 && uses(mine, 'delete_note') >= 1 && uses(theirs, 'add_note') >= 1;
  }).catch((error) => differences.push(error.message));

  step('comparing findings_report');
  // Two people on the first host and one on the second: counting everyone as one, or each batch as its own, shows.
  // The numbers about sessions leave the agents' calls out. Of 2 sessions, both exported and one pinned:
  // 3 and 1 web uses, and 4 together.
  await compareReport(notes, notesApp, { names, installation: one }, {
    ...active(2, 2),
    names: [
      row('add_note', 'mcp', 2, 3, 100, 100, null, null, null, 9),
      row('note.exported', 'web', 2, 3, 100, 100, 2, 100, 150, 27),
      row('delete_note', 'mcp', 1, 1, 50, 50, null, null, null),
      row('note.pinned', 'web', 1, 1, 50, 50, 1, 50, 50),
    ],
    together: together(2, 8, 2, 100, 200),
    by_tag: null,
  });
  const byTag = (name, by_tag, values) =>
    compareReport(notes, notesApp, { names: [name], installation: one, by_tag }, { by_tag: values });
  await byTag('note.exported', 'variant', [tag('B', 2, 2), tag('A', 1, 1)]);
  await byTag('note.exported', 'format', [tag('pdf', 2, 2), tag('text', 1, 1)]);
  await byTag('add_note', 'template', [tag('weekly', 2, 3)]);
  // The tag the page gave to `identify`. The library may send a signal twice, so its uses aren't compared.
  const signal = await report(notes, { names: ['user.active'], installation: one, by_tag: 'backups' });
  compare(
    'findings_report, who sent user.active by its tag',
    signal.by_tag.map(({ value, people, installations }) => ({ value, people, installations })),
    [{ value: 's3', people: 2, installations: 1 }],
  );
  // Without names, the library's two signals are not among the most used.
  const most = await report(notes, { installation: one });
  compare('findings_report without names, the names', most.names.map((entry) => entry.name).sort(), [...names].sort());
  await compareReport(notes, notesApp, { names: ['note.exported', 'add_note'], installation: two }, {
    ...active(1, 2),
    // 1 web use, in 1 of the 2 sessions.
    names: [
      row('note.exported', 'web', 1, 1, 100, 100, 1, 50, 50, 12),
      row('add_note', 'mcp', null, 0, 0, 0, null, null, null),
    ],
    together: together(1, 1, 1, 50, 50),
  });
  await compareReport(other, otherApp, { names: ['note.exported', 'add_note'], installation: one }, {
    ...active(1, 1),
    names: [
      row('add_note', 'mcp', 1, 1, 100, 100, null, null, null, 3),
      row('note.exported', 'web', 1, 1, 100, 100, 1, 100, 100, 3),
    ],
    together: together(1, 2, 1, 100, 100),
  });

  // Over all installations, what this run added: nothing of one app's may show in the other. The longest period, so
  // that no earlier event leaves it while the run is under way.
  const afterNotes = await report(notes, long);
  const afterOther = await report(other, long);
  const added = (before, after, read) => Object.fromEntries(names.map((name) => [name, read(after, name) - read(before, name)]));
  // A person counts once in each installation: 2 on the first host and 1 on the second. Sessions are 2 on each.
  const expectedAdded = [
    [notes, beforeNotes, afterNotes, [4, 1, 3, 1], [39, 0, 9, 0], [3, 4, 2, 0]],
    [other, beforeOther, afterOther, [1, 0, 1, 0], [3, 0, 3, 0], [1, 1, 1, 0]],
  ];
  const totals = ['active_people', 'sessions', 'installations', 'installations_left_out'];
  for (const [project, before, after, counts, numbers, people] of expectedAdded) {
    const request = `findings_report ${JSON.stringify({ project, ...long })}`;
    compare(`${request}, uses added`, added(before, after, uses), Object.fromEntries(names.map((name, i) => [name, counts[i]])));
    compare(`${request}, numbers added`, added(before, after, total), Object.fromEntries(names.map((name, i) => [name, numbers[i]])));
    // Null before there was anything to count.
    compare(
      `${request}, ${totals.join(', ')} added`,
      totals.map((key) => after[key] - (before[key] ?? 0)),
      people,
    );
  }

  if (local) {
    step("comparing the page's view");
    const get = await signIn();
    const all = await get('/api/projects');
    const id = (key) => all.find((project) => project.key === key).id;
    await compareView(get, id(notes), notesApp, one, [one, two], {
      // Below 10, active a day has one decimal.
      activePeopleLabel: '2.0 active a day · 2 in 28 days · 2 sessions',
      names: [
        viewRow('add_note', 'mcp', 3, { people: 2, active: 2 }),
        viewRow('note.exported', 'web', 3, { people: 2, active: 2, sessions: 2, all: 2 }),
        viewRow('delete_note', 'mcp', 1, { active: 2, adoption: 50 }),
        viewRow('note.pinned', 'web', 1, { active: 2, adoption: 50, sessions: 1, all: 2 }),
      ],
      agents: agents(4),
    });
    await compareView(get, id(notes), notesApp, two, [one, two], {
      activePeopleLabel: '1.0 active a day · 1 in 28 days · 2 sessions',
      names: [viewRow('note.exported', 'web', 1, { sessions: 1, all: 2 })],
      agents: null,
    });
    await compareView(get, id(other), otherApp, one, [one], {
      names: [viewRow('add_note', 'mcp', 1), viewRow('note.exported', 'web', 1, { sessions: 1 })],
      agents: agents(1),
    });
  } else step("ShipLean isn't on this machine: the page's view is not read");

  if (stopCommand && startCommand) await outage(browser, server, down, notes, notesApp);
}

/** With ShipLean stopped nothing changes for the app, and counting resumes after the first pause of a minute. */
async function outage(browser, server, installation, project, app) {
  const { page, stored } = await openPage(await browser.newContext(), installation, app, 'person-1');
  compare("The collector's answer to who is signed in before the outage", (await stored).status(), 204);

  if (ending) return;
  step('stopping ShipLean');
  shipleanDown = true;
  await shell(stopCommand);
  await until('ShipLean to stop answering', 60, async () => !(await answers(shiplean)));

  const failed = new Promise((done) => {
    page.once('requestfailed', () => done(performance.now()));
    page.on('response', (response) => response.url() === collector && response.status() !== 204 && done(performance.now()));
  });
  await click(page, 'export-pdf');
  const started = performance.now();
  await call(server, installation, 'person-1', 'add_note');
  compare('A tool call with ShipLean stopped takes under 2 s', performance.now() - started < 2000, true);

  await until("the server's library to say its send failed", 30, () => server.log.includes("Findings can't be sent"));
  const serverFailed = performance.now();
  const pageFailed = await Promise.race([failed, delay(30_000).then(() => Promise.reject(new Error('The page never sent.')))]);
  step('both sends failed, starting ShipLean again');
  await startShipLean();
  await until('ShipLean to answer again', 120, () => answers(shiplean));

  const resumed = sends(page, 150, '"note.');
  await click(page, 'export-text');
  await call(server, installation, 'person-1', 'add_note');
  step('waiting for the pause to end');
  const response = await resumed;
  const pagePause = (performance.now() - pageFailed) / 1000;
  compare("The collector's answer after the restart", response.status(), 204);
  await until('the tool call to show after the pause', 90, async () => uses(await report(project, { names, installation }), 'add_note') >= 1);
  const serverPause = (performance.now() - serverFailed) / 1000;
  console.log(`  the page sent again ${pagePause.toFixed(1)} s after its failure, the server's count showed ${serverPause.toFixed(1)} s after its own`);
  // A second or two under a minute is the clocks of two processes; far over is a longer pause than the first.
  compare('The page paused for about a minute', pagePause > 57 && pagePause < 90, true);
  compare('The server paused for about a minute', serverPause > 57 && serverPause < 90, true);

  // Only what came after: the batches that failed are gone.
  await compareReport(project, app, { names: ['note.exported', 'add_note'], installation }, {
    ...active(1, 1),
    names: [
      row('add_note', 'mcp', 1, 1, 100, 100, null, null, null, 3),
      row('note.exported', 'web', 1, 1, 100, 100, 1, 100, 100, 3),
    ],
    together: together(1, 2, 1, 100, 100),
  });
}

const interrupted = new Promise((_, fail) => {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => fail(new Error(`Stopped by ${signal}.`)));
});

let failure;
try {
  await Promise.race([run(), interrupted]);
} catch (error) {
  failure = error;
}
ending = true;
if (shipleanDown) {
  step('starting ShipLean again before leaving');
  await command.catch(() => {});
  if (shipleanDown) await startShipLean().catch((error) => differences.push(`ShipLean is still stopped: ${error.message}`));
}
for (const close of cleanups.reverse()) await close();

// Whatever ended the run, what was found until then is shown.
if (differences.length) console.error(`\n${differences.length} differences in ${compared} checks:\n${differences.join('\n')}`);
if (failure) console.error(`\nThe run did not finish: ${failure.stack ?? failure}`);
if (differences.length || failure) process.exit(1);
console.log(`\nAll ${compared} checks match.`);
process.exit(0);
