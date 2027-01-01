import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordedRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

/** A collector on this machine: it records each request, then answers a status or never answers. */
export class StubCollector {
  readonly requests: RecordedRequest[] = [];
  private status: number | 'hang' = 204;
  private port = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      this.requests.push({
        method: request.method ?? '',
        path: request.url ?? '',
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      this.waiting.splice(0).forEach((resume) => resume());
      if (this.status === 'hang') return;
      // Only POST is served, so a preflight fails here as it would at the real collector.
      const status = request.method === 'POST' ? this.status : 405;
      response.writeHead(status, { 'Access-Control-Allow-Origin': '*' }).end();
    });
  });

  get url(): string {
    return `http://127.0.0.1:${this.port}/v1/findings`;
  }

  answer(status: number): void {
    this.status = status;
  }

  hang(): void {
    this.status = 'hang';
  }

  /** Resolves when at least `count` requests have arrived. The test's own timeout bounds the wait. */
  async received(count: number): Promise<RecordedRequest[]> {
    while (this.requests.length < count) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    return this.requests;
  }

  /** Listens on a free port, or after `refuse` on the same port again. */
  async listen(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(this.port, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  /** Closes the port, so that a connection to it is refused. */
  async refuse(): Promise<void> {
    if (!this.server.listening) return;
    const closed = new Promise((resolve) => this.server.close(resolve));
    this.server.closeAllConnections();
    await closed;
  }
}
