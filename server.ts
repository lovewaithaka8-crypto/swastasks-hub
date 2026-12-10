import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { serverConfig } from './server/config.ts';
import {
  apiRateLimiter,
  corsMiddleware,
  securityHeadersMiddleware,
} from './server/middleware/security.ts';
import { renderSwaggerHtml } from './server/openapi.ts';
import { v1Router } from './server/routes/v1.ts';
import {
  generateRobotsTxt,
  generateSitemapXml,
  injectRouteSeoHtml,
  isPrivatePath,
  resolvePublicBaseUrl,
} from './server/seo.ts';
import { startEmailSchedulerLoop } from './server/services/messaging.ts';
import { startVerificationSlaLoop } from './server/services/clientFinance.ts';

const PUBLIC_CACHEABLE_API_PATHS = new Set([
  '/api/v1/public/tasks',
  '/api/v1/public/categories',
  '/api/v1/config/public',
]);

function isHtmlPageRequest(req: Request): boolean {
  if (req.method !== 'GET') return false;
  const p = req.path || '/';
  if (
    p.startsWith('/api') ||
    p.startsWith('/@') ||
    p.startsWith('/src/') ||
    p.startsWith('/node_modules/') ||
    p.startsWith('/assets/') ||
    p.startsWith('/__vite') ||
    p === '/robots.txt' ||
    p === '/sitemap.xml'
  ) {
    return false;
  }
  return !/\.[a-zA-Z0-9]{1,8}$/.test(p);
}

async function bootstrap() {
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

  // Centralized API Error Handler
  app.use('/api', (err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('API Error:', err.message);
    res.status(500).json({ error: err.message || 'Internal server error' });
  });

  if (serverConfig.nodeEnv !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    app.use(async (req: Request, res: Response, next: NextFunction) => {
      if (!isHtmlPageRequest(req)) {
        next();
        return;
      }
      try {
        const indexPath = path.resolve(process.cwd(), 'index.html');
        const template = await fs.promises.readFile(indexPath, 'utf8');
        const transformed = await vite.transformIndexHtml(req.originalUrl, template);
        const html = injectRouteSeoHtml(transformed, req.path, resolvePublicBaseUrl(req));
        if (!isPrivatePath(req.path)) {
          res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
        }
        res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').end(html);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        next(err);
      }
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const distIndexPath = path.join(distDir, 'index.html');
    if (fs.existsSync(distDir)) {
      const distAssetsDir = path.join(distDir, 'assets');
      if (fs.existsSync(distAssetsDir)) {
        app.use(
          '/assets',
          express.static(distAssetsDir, {
            maxAge: '1y',
            immutable: true,
          })
        );
      }
      app.use(express.static(distDir, { index: false }));

      const cachedTemplate = fs.existsSync(distIndexPath)
        ? fs.readFileSync(distIndexPath, 'utf8')
        : '';

      app.get('*', (req: Request, res: Response) => {
        if (!cachedTemplate) {
          res.status(404).send('Build output not found.');
          return;
        }
        const html = injectRouteSeoHtml(cachedTemplate, req.path, resolvePublicBaseUrl(req));
        if (!isPrivatePath(req.path)) {
          res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
        }
        res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(html);
      });
    }
  }

  app.listen(serverConfig.port, '0.0.0.0', () => {
    startEmailSchedulerLoop(30_000);
    startVerificationSlaLoop(120_000);
    console.log(`SWAS TASKS Central Control Centre listening on http://0.0.0.0:${serverConfig.port}`);
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start Central Control Centre server:', err);
  process.exit(1);
});
