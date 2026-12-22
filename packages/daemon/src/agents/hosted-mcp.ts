import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { MAX_REQUEST_LENGTH, type McpCallParams } from '@sessionhub/protocol';

/** A daemon owns one loopback endpoint. A failed bind leaves launches on stdio. */
export class HostedMcp {
  private readonly server = createServer({ requestTimeout: 120_000 }, (req, res) => {
    void this.handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  private readonly lookup: (token: string) => Promise<string | null>;
  private readonly call: (params: McpCallParams) => Promise<{ text: string }>;
  private origin: string | undefined;

  constructor(
    lookup: (token: string) => Promise<string | null>,
    call: (params: McpCallParams) => Promise<{ text: string }>,
  ) {
    this.lookup = lookup;
    this.call = call;
  }

  get url(): string | undefined {
    return this.origin && this.origin + '/mcp';
  }

  async listen(): Promise<void> {
    try {
      this.server.listen(0, '127.0.0.1');
      await once(this.server, 'listening');
      const address = this.server.address();
      if (address && typeof address !== 'string') this.origin = 'http://127.0.0.1:' + address.port;
    } catch {
      process.stderr.write(
        'sessionhub could not listen on loopback. Agents will use stdio for MCP.\n',
      );
    }
  }

  async close(): Promise<void> {
    this.origin = undefined;
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const { host, origin, authorization } = req.headers;
    if (
      !this.origin ||
      'http://' + host !== this.origin ||
      (origin !== undefined && origin !== this.origin)
    ) {
      res.writeHead(403).end();
      return;
    }
    if (req.url !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    const token = authorization?.match(/^Bearer ([\w-]+)$/i)?.[1];
    const sessionId = token && (await this.lookup(token));
    if (!token || !sessionId) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }

    // Loading the SDK only for an authenticated request keeps it out of idle daemons.
    const [{ StreamableHTTPServerTransport }, { mcpServer }] = await Promise.all([
      import('@modelcontextprotocol/sdk/server/streamableHttp.js'),
      import('./mcp-server.ts'),
    ]);
    if (res.destroyed) return;
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: MAX_REQUEST_LENGTH,
    });
    const server = mcpServer(async (tool, args) => {
      // An agent can stop or be replaced while its request body is arriving.
      if ((await this.lookup(token)) !== sessionId || res.destroyed)
        throw new Error('The session has stopped.');
      return this.call({ caller: { sessionEnv: sessionId, parentPid: 0 }, tool, args });
    });
    const timeout = setTimeout(() => res.destroy(), 120_000).unref();
    res.once('close', () => {
      clearTimeout(timeout);
      void server.close().catch(() => {});
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  }
}
