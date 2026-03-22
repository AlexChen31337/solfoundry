/**
 * Express REST API for the SolFoundry Event Indexer.
 *
 * Endpoints:
 *   GET  /events                          — paginated list of all events
 *   GET  /events/:type                    — paginated events filtered by EventType
 *   GET  /stats                           — aggregated platform statistics
 *   GET  /contributors/:address/events    — all events for a specific contributor
 *   GET  /health                          — simple health-check
 */

import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import { z } from 'zod';
import { getEvents, getEventsByType, getContributorEvents, computeStats, getCachedStats } from './db';
import { EventType } from './types';
import { logger } from './index';

// ─── Validation schemas ───────────────────────────────────────────────────────

const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

const eventTypeSchema = z.nativeEnum(EventType);

const solanaAddressSchema = z
  .string()
  .min(32)
  .max(44)
  .regex(/^[1-9A-HJ-NP-Za-km-z]+$/, 'Invalid base58 Solana address');

// ─── Create app ───────────────────────────────────────────────────────────────

export function createApiServer(port: number): express.Application {
  const app = express();

  // ── Middleware ───────────────────────────────────────────────────────────────

  app.use(cors());
  app.use(express.json());

  // Request logging
  app.use((req: Request, _res: Response, next: NextFunction) => {
    logger.debug({ method: req.method, path: req.path, query: req.query }, 'API request');
    next();
  });

  // ── Health check ────────────────────────────────────────────────────────────

  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      service: '@solfoundry/event-indexer',
      timestamp: new Date().toISOString(),
    });
  });

  // ── GET /events ─────────────────────────────────────────────────────────────

  app.get('/events', (req: Request, res: Response) => {
    try {
      const { page, pageSize } = paginationSchema.parse(req.query);
      const result = getEvents(page, pageSize);
      res.json(result);
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({
          error: 'ValidationError',
          message: err.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; '),
          statusCode: 400,
        });
        return;
      }
      handleInternalError(res, err);
    }
  });

  // ── GET /events/:type ───────────────────────────────────────────────────────

  app.get('/events/:type', (req: Request, res: Response) => {
    try {
      const type = eventTypeSchema.parse(req.params.type);
      const { page, pageSize } = paginationSchema.parse(req.query);
      const result = getEventsByType(type, page, pageSize);
      res.json(result);
    } catch (err) {
      if (err instanceof z.ZodError) {
        const isTypeMismatch = err.errors.some(
          (e) => e.path.length === 0 || e.path.includes('type'),
        );
        if (isTypeMismatch) {
          res.status(400).json({
            error: 'InvalidEventType',
            message: `Valid types: ${Object.values(EventType).join(', ')}`,
            statusCode: 400,
          });
          return;
        }
        res.status(400).json({
          error: 'ValidationError',
          message: err.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; '),
          statusCode: 400,
        });
        return;
      }
      handleInternalError(res, err);
    }
  });

  // ── GET /stats ──────────────────────────────────────────────────────────────

  app.get('/stats', (_req: Request, res: Response) => {
    try {
      // Return cached stats if available and fresh (< 60s old), else recompute
      const cached = getCachedStats();
      if (cached) {
        const age = Date.now() - new Date(cached.computedAt).getTime();
        if (age < 60_000) {
          res.json(cached);
          return;
        }
      }

      const stats = computeStats();
      res.json(stats);
    } catch (err) {
      handleInternalError(res, err);
    }
  });

  // ── GET /contributors/:address/events ───────────────────────────────────────

  app.get('/contributors/:address/events', (req: Request, res: Response) => {
    try {
      const address = solanaAddressSchema.parse(req.params.address);
      const summary = getContributorEvents(address);
      res.json(summary);
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({
          error: 'InvalidAddress',
          message: 'Address must be a valid base58 Solana public key (32–44 characters)',
          statusCode: 400,
        });
        return;
      }
      handleInternalError(res, err);
    }
  });

  // ── 404 handler ─────────────────────────────────────────────────────────────

  app.use((_req: Request, res: Response) => {
    res.status(404).json({
      error: 'NotFound',
      message: 'Endpoint not found. Available: GET /events, GET /events/:type, GET /stats, GET /contributors/:address/events, GET /health',
      statusCode: 404,
    });
  });

  // ── Global error handler ────────────────────────────────────────────────────

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    logger.error({ err }, 'Unhandled API error');
    res.status(500).json({
      error: 'InternalServerError',
      message: 'An unexpected error occurred',
      statusCode: 500,
    });
  });

  // ── Start listening ─────────────────────────────────────────────────────────

  app.listen(port, () => {
    logger.info({ port }, 'API server listening');
  });

  return app;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function handleInternalError(res: Response, err: unknown): void {
  logger.error({ err }, 'API internal error');
  res.status(500).json({
    error: 'InternalServerError',
    message: err instanceof Error ? err.message : 'Unknown error',
    statusCode: 500,
  });
}
