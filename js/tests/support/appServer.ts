import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../../dist', import.meta.url));

/** An empty page on this machine that can `import('/findings/index.js')`, the package as built. */
export class AppServer {
  private readonly server: Server = createServer(async (request, response) => {
    const path = request.url ?? '/';
    if (!path.startsWith('/findings/')) {
      response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>ExampleApp</title>');
      return;
    }
    try {
      const file = await readFile(join(dist, basename(path)));
      response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(file);
    } catch {
      response.writeHead(404).end();
    }
  });

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/`;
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
