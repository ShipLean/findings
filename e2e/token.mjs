// Gets an agent's token that can only read, and runs a command with it in SHIPLEAN_AGENT_TOKEN. The token is never
// printed or stored, and is revoked when the command ends.
//
//   node e2e/token.mjs <ShipLean's address> -- <command> [arguments]
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { constants } from 'node:os';

const [address, separator, command, ...args] = process.argv.slice(2);
if (!address || separator !== '--' || !command) {
  console.error("Usage: node e2e/token.mjs <ShipLean's address> -- <command> [arguments]");
  process.exit(2);
}
const shiplean = new URL(address).origin;
const fail = (text) => {
  console.error(text);
  process.exit(1);
};

async function ask(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15_000), redirect: 'error' });
  const body = await response.text();
  // Only the error's name and text: an answer may hold a token.
  if (!response.ok) {
    let error = {};
    try {
      error = JSON.parse(body);
    } catch {}
    fail(`${new URL(url).pathname}: HTTP ${response.status} ${error.error ?? ''} ${error.error_description ?? ''}`);
  }
  return body ? JSON.parse(body) : {};
}

const server = await ask(`${shiplean}/.well-known/oauth-authorization-server`);
const { resource } = await ask(`${shiplean}/.well-known/oauth-protected-resource/mcp`);
// The code and the token go only to the address that was given.
for (const url of [server.registration_endpoint, server.authorization_endpoint, server.token_endpoint, server.revocation_endpoint, resource]) {
  if (new URL(url).origin !== shiplean) fail(`ShipLean calls itself ${new URL(url).origin}: give that address.`);
}

// Where the browser brings the answer back to.
const state = randomBytes(16).toString('base64url');
let answered;
const answer = new Promise((done) => (answered = done));
const callback = createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname !== '/callback' || url.searchParams.get('state') !== state) return response.writeHead(404).end();
  response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' });
  response.end('You can close this tab and go back to the terminal.');
  answered(url.searchParams);
});
await new Promise((done) => callback.listen(0, '127.0.0.1', done));
const redirect = `http://127.0.0.1:${callback.address().port}/callback`;

const client = await ask(server.registration_endpoint, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ client_name: 'Findings end-to-end check', redirect_uris: [redirect], token_endpoint_auth_method: 'none' }),
});

const verifier = randomBytes(32).toString('base64url');
const consent = new URL(server.authorization_endpoint);
consent.search = new URLSearchParams({
  response_type: 'code',
  client_id: client.client_id,
  redirect_uri: redirect,
  code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  code_challenge_method: 'S256',
  resource,
  scope: 'shiplean:read',
  state,
});
console.log(`Open this address in a browser on this machine, sign in and allow read access:\n${consent}`);

const patience = setTimeout(() => fail('Nobody answered within 10 minutes.'), 600_000);
const given = await answer;
clearTimeout(patience);
callback.close();
callback.closeAllConnections();
if (!given.get('code')) fail(`Access was not given: ${given.get('error')}`);

const form = (values) => ({ method: 'POST', body: new URLSearchParams({ ...values, client_id: client.client_id }) });
const tokens = await ask(
  server.token_endpoint,
  form({ grant_type: 'authorization_code', code: given.get('code'), code_verifier: verifier, redirect_uri: redirect, resource }),
);

const child = spawn(command, args, { stdio: 'inherit', env: { ...process.env, SHIPLEAN_AGENT_TOKEN: tokens.access_token } });
// Ctrl-C reaches the command by itself; a signal sent to this script alone is passed on. Either way the script stays
// until the command has ended, to revoke the token.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal));
const code = await new Promise((done) => {
  child.on('error', (error) => {
    console.error(`${command} could not be run: ${error.code}`);
    done(1);
  });
  child.on('exit', (status, signal) => done(status ?? 128 + constants.signals[signal]));
});

// The refresh token first: nothing can then be renewed.
for (const token of [tokens.refresh_token, tokens.access_token]) if (token) await ask(server.revocation_endpoint, form({ token }));
process.exit(code);
