import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const local = ['127.0.0.1', 'localhost'];
const stoppedInNode: string[] = [];

// A spec's own code, and the package imported into Node, don't go through the browser's proxy. Replaced once for the
// life of the worker, so that nothing sent after a test gets out either.
const send = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.protocol.startsWith('http') && !local.includes(url.hostname)) {
    stoppedInNode.push(url.href);
    return Promise.reject(new TypeError(`The guard stopped a request to ${url.href}`));
  }
  return send(input, init);
};

/**
 * The proxy of every test's browser context, except for 127.0.0.1 and localhost: a request that would leave the
 * machine ends here and is recorded. It is a proxy and not a route, because routing answers preflights itself and
 * can miss a request sent while a page is left. Node's own `fetch` is stopped above, and recorded here too.
 */
export class Guard {
  private readonly escaped: string[] = [];
  private readonly server: Server = createServer((request, response) => {
    this.escaped.push(request.url ?? '');
    response.writeHead(502).end();
  });

  constructor() {
    this.server.on('connect', (request, socket) => {
      this.escaped.push(request.url ?? '');
      socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    });
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** What was stopped so far, which the test then no longer fails for. */
  take(): string[] {
    return [...this.escaped.splice(0), ...stoppedInNode.splice(0)];
  }

  async listen(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
  }

  async close(): Promise<void> {
    const closed = new Promise((resolve) => this.server.close(resolve));
    this.server.closeAllConnections();
    await closed;
  }
}
