import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApiApp } from '../server/app.ts';

let appHandler: ((req: IncomingMessage, res: ServerResponse) => void) | null = null;
let initErrorId: string | null = null;

try {
  const app = createApiApp();
  appHandler = app as unknown as (req: IncomingMessage, res: ServerResponse) => void;
} catch (err) {
  initErrorId = crypto.randomUUID();
  const message = err instanceof Error ? err.message : 'Unknown initialization error';
  console.error(`[API INIT ERROR] [${initErrorId}] ${message}`);
}

export default function handler(req: IncomingMessage, res: ServerResponse) {
  if (appHandler) {
    return appHandler(req, res);
  }
  res.statusCode = 500;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (initErrorId) {
    res.setHeader('X-Correlation-Id', initErrorId);
  }
  res.end(
    JSON.stringify({
      error: 'API initialization failed',
      correlationId: initErrorId || crypto.randomUUID(),
    })
  );
}
