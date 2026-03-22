/**
 * Indexer REST API — exposes indexed Solana event data via HTTP
 * Built with Node's native http module (no Express dep)
 */

import http from 'http';
import type { Database } from './db.js';

// ── Types ─────────────────────────────────────────────────────────────────────

interface RouteHandler {
  (req: http.IncomingMessage, res: http.ServerResponse, params: Record<string, string>): Promise<void>;
}

interface Route {
  method: string;
  pattern: RegExp;
  paramNames: string[];
  handler: RouteHandler;
}

// ── Mini router ───────────────────────────────────────────────────────────────

function buildRoute(method: string, path: string, handler: RouteHandler): Route {
  const paramNames: string[] = [];
  const pattern = new RegExp(
    '^' + path.replace(/:([a-z_]+)/g, (_, name) => { paramNames.push(name); return '([^/]+)'; }) + '$',
  );
  return { method, pattern, paramNames, handler };
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

function parseQuery(url: string): Record<string, string> {
  const query: Record<string, string> = {};
  const idx = url.indexOf('?');
  if (idx === -1) return query;
  for (const part of url.slice(idx + 1).split('&')) {
    const [k, v] = part.split('=').map(decodeURIComponent);
    if (k) query[k] = v ?? '';
  }
  return query;
}

// ── API Server ────────────────────────────────────────────────────────────────

export class IndexerApiServer {
  private readonly server: http.Server;
  private readonly routes: Route[] = [];

  constructor(private readonly db: Database) {
    this.registerRoutes();
    this.server = http.createServer((req, res) => void this.dispatch(req, res));
  }

  listen(port: number): void {
    this.server.listen(port, () => {
      console.log(`[api] Indexer API listening on :${port}`);
    });
  }

  close(): void {
    this.server.close();
  }

  private registerRoutes(): void {
    this.add('GET', '/health',             this.handleHealth.bind(this));
    this.add('GET', '/v1/bounties',        this.handleListBounties.bind(this));
    this.add('GET', '/v1/bounties/:id',    this.handleGetBounty.bind(this));
    this.add('GET', '/v1/contributors',    this.handleListContributors.bind(this));
    this.add('GET', '/v1/contributors/:address', this.handleGetContributor.bind(this));
    this.add('GET', '/v1/events',          this.handleListEvents.bind(this));
    this.add('GET', '/v1/stats',           this.handleStats.bind(this));
  }

  private add(method: string, path: string, handler: RouteHandler): void {
    this.routes.push(buildRoute(method, path, handler));
  }

  private async dispatch(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const rawPath = (req.url ?? '/').split('?')[0];
    const method  = req.method ?? 'GET';

    // CORS preflight
    if (method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Allow-Headers': 'Content-Type' });
      res.end();
      return;
    }

    for (const route of this.routes) {
      if (route.method !== method) continue;
      const match = rawPath.match(route.pattern);
      if (!match) continue;
      const params: Record<string, string> = {};
      route.paramNames.forEach((name, i) => { params[name] = match[i + 1]; });
      try {
        await route.handler(req, res, params);
      } catch (err) {
        console.error('[api] Handler error:', err);
        sendJson(res, 500, { error: 'Internal server error' });
      }
      return;
    }

    sendJson(res, 404, { error: `No route for ${method} ${rawPath}` });
  }

  // ── Route handlers ─────────────────────────────────────────────────────────

  private async handleHealth(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const lastSlot = await this.db.getState('last_processed_slot');
    sendJson(res, 200, { status: 'ok', lastProcessedSlot: lastSlot ? Number(lastSlot) : null });
  }

  private async handleListBounties(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const q     = parseQuery(req.url ?? '');
    const page  = Math.max(1, Number(q['page']  ?? 1));
    const size  = Math.min(100, Number(q['page_size'] ?? 20));
    const result = await this.db.listBounties({ status: q['status'], page, pageSize: size });
    sendJson(res, 200, { ...result, page, pageSize: size, hasNext: result.total > page * size });
  }

  private async handleGetBounty(req: http.IncomingMessage, res: http.ServerResponse, params: Record<string, string>): Promise<void> {
    const bounty = await this.db.getBounty(params['id']);
    if (!bounty) { sendJson(res, 404, { error: 'Bounty not found' }); return; }
    sendJson(res, 200, bounty);
  }

  private async handleListContributors(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const q     = parseQuery(req.url ?? '');
    const page  = Math.max(1, Number(q['page'] ?? 1));
    const size  = Math.min(100, Number(q['page_size'] ?? 20));
    const result = await this.db.listContributors({ page, pageSize: size });
    sendJson(res, 200, { ...result, page, pageSize: size, hasNext: result.total > page * size });
  }

  private async handleGetContributor(req: http.IncomingMessage, res: http.ServerResponse, params: Record<string, string>): Promise<void> {
    const contributor = await this.db.getContributor(params['address']);
    if (!contributor) { sendJson(res, 404, { error: 'Contributor not found' }); return; }
    sendJson(res, 200, contributor);
  }

  private async handleListEvents(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const q         = parseQuery(req.url ?? '');
    const page      = Math.max(1, Number(q['page'] ?? 1));
    const size      = Math.min(200, Number(q['page_size'] ?? 50));
    const fromSlot  = q['from_slot'] ? Number(q['from_slot']) : undefined;
    const result    = await this.db.listEvents({ eventType: q['event_type'], fromSlot, page, pageSize: size });
    sendJson(res, 200, { ...result, page, pageSize: size, hasNext: result.total > page * size });
  }

  private async handleStats(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const lastSlot  = await this.db.getState('last_processed_slot');
    const [bounties, contributors, events] = await Promise.all([
      this.db.listBounties({ pageSize: 1 }),
      this.db.listContributors({ pageSize: 1 }),
      this.db.listEvents({ pageSize: 1 }),
    ]);
    const openBounties      = await this.db.listBounties({ status: 'open',      pageSize: 1 });
    const completedBounties = await this.db.listBounties({ status: 'completed', pageSize: 1 });
    sendJson(res, 200, {
      lastProcessedSlot: lastSlot ? Number(lastSlot) : null,
      totalBounties:      bounties.total,
      openBounties:       openBounties.total,
      completedBounties:  completedBounties.total,
      totalContributors:  contributors.total,
      totalEvents:        events.total,
    });
  }
}
