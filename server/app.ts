import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  apiRateLimiter,
  corsMiddleware,
  securityHeadersMiddleware,
} from './middleware/security.ts';
import { renderSwaggerHtml } from './openapi.ts';
import { v1Router } from './routes/v1.ts';
import {
  generateRobotsTxt,
  generateSitemapXml,
  isPrivatePath,
  resolvePublicBaseUrl,
} from './seo.ts';

export const PUBLIC_CACHEABLE_API_PATHS = new Set([
  '/api/v1/public/tasks',
  '/api/v1/public/categories',
  '/api/v1/config/public',
  '/api/v1/public/referrals/validate',
]);

export function createApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);

  app.use(securityHeadersMiddleware);
  app.use(corsMiddleware);

  // Enforce X-Robots-Tag and cache policy across private/API vs public routes
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (isPrivatePath(req.path)) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
      if (req.path.startsWith('/api')) {
        if (req.method === 'GET' && PUBLIC_CACHEABLE_API_PATHS.has(req.path)) {
          res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
        } else {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        }
      } else {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      }
    }
    next();
  });

  app.get('/robots.txt', (req: Request, res: Response) => {
    const baseUrl = resolvePublicBaseUrl(req);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.type('text/plain; charset=utf-8').send(generateRobotsTxt(baseUrl));
  });

  app.get('/sitemap.xml', (req: Request, res: Response) => {
    const baseUrl = resolvePublicBaseUrl(req);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.type('application/xml; charset=utf-8').send(generateSitemapXml(baseUrl));
  });

  const handleHealth = (_req: Request, res: Response) => {
    res.status(200).json({
      ok: true,
      service: 'swas-tasks-api',
      timestamp: new Date().toISOString(),
    });
  };
  app.get('/api/health', handleHealth);
  app.get('/api/v1/health', handleHealth);

  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );

  app.get('/api/docs', (_req: Request, res: Response) => {
    res.type('html').send(renderSwaggerHtml());
  });

  app.post('/api/auth/resolve-account', apiRateLimiter, (req, res, next) => {
    req.url = '/auth/resolve-account';
    v1Router(req, res, next);
  });

  app.use('/api/v1', apiRateLimiter, v1Router);

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use('/api', (err: Error & { statusCode?: number; status?: number }, req: Request, res: Response, _next: NextFunction) => {
    const rawCid = req.headers['x-correlation-id'];
    const correlationId =
      typeof rawCid === 'string' && /^[a-zA-Z0-9._-]{8,80}$/.test(rawCid)
        ? rawCid
        : crypto.randomUUID();
    const status =
      typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : typeof err.status === 'number' && err.status >= 400 && err.status < 600
          ? err.status
          : 500;
    console.error(`[API ${status}] [${correlationId}] ${req.method} ${req.path}: ${err.message}`);
    res.setHeader('X-Correlation-Id', correlationId);
    res.status(status).json({
      error: status >= 500 ? 'Internal server error' : err.message || 'Request rejected',
      correlationId,
    });
  });

  return app;
}
