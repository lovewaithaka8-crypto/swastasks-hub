import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

type RequestHandler = (req: IncomingMessage, res: ServerResponse) => void;

let appHandler: RequestHandler | null = null;
let initError: string | null = null;
let initErrorId: string | null = null;
let initPromise: Promise<RequestHandler> | null = null;

function sanitizeInitMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'Unknown initialization error';
  return raw
    .replace(/-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .slice(0, 400);
}

async function ensureApp(): Promise<RequestHandler> {
  if (appHandler) return appHandler;
  if (initError) throw new Error(initError);
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const mod = await import('../server/app.ts');
      const app = mod.createApiApp();
      appHandler = app as unknown as RequestHandler;
      return appHandler;
    } catch (err) {
      initErrorId = crypto.randomUUID();
      initError = sanitizeInitMessage(err);
      console.error(`[API INIT ERROR] [${initErrorId}] ${initError}`);
      throw err;
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    const app = await ensureApp();
    return app(req, res);
  } catch {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const correlationId = initErrorId || crypto.randomUUID();
    res.setHeader('X-Correlation-Id', correlationId);
    res.end(
      JSON.stringify({
        error: 'API initialization failed',
        correlationId,
        message: initError || 'Unknown initialization error',
      })
    );
  }
}
