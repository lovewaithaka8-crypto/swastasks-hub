import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { createApiApp } from './server/app.ts';
import { serverConfig } from './server/config.ts';
import {
  injectRouteSeoHtml,
  isPrivatePath,
  resolvePublicBaseUrl,
} from './server/seo.ts';
import { startEmailSchedulerLoop } from './server/services/messaging.ts';
import { startVerificationSlaLoop } from './server/services/clientFinance.ts';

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
  const app = createApiApp();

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
        res.setHeader(
          'Cache-Control',
          isPrivatePath(req.path)
            ? 'no-store, no-cache, must-revalidate, private'
            : 'no-store, no-cache, must-revalidate'
        );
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
      app.get('/version.json', (_req: Request, res: Response) => {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.sendFile(path.join(distDir, 'version.json'));
      });
      app.use(
        express.static(distDir, {
          index: false,
          setHeaders(res, filePath) {
            if (filePath.endsWith('.html') || filePath.endsWith('version.json')) {
              res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            }
          },
        })
      );

      const cachedTemplate = fs.existsSync(distIndexPath)
        ? fs.readFileSync(distIndexPath, 'utf8')
        : '';

      app.get('*', (req: Request, res: Response) => {
        if (!cachedTemplate) {
          res.status(404).send('Build output not found.');
          return;
        }
        const html = injectRouteSeoHtml(cachedTemplate, req.path, resolvePublicBaseUrl(req));
        res.setHeader(
          'Cache-Control',
          isPrivatePath(req.path)
            ? 'no-store, no-cache, must-revalidate, private'
            : 'no-store, no-cache, must-revalidate'
        );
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
