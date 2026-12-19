import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import { captureUnsavedDraftsBeforeReload } from './draftPreservation.ts';

const CHUNK_RELOAD_GUARD_KEY = 'swas_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 25_000;

export function isChunkLoadError(err: unknown): boolean {
  const message =
    err instanceof Error
      ? `${err.name} ${err.message}`
      : typeof err === 'string'
      ? err
      : '';
  const lower = message.toLowerCase();
  return (
    lower.includes('failed to fetch dynamically imported module') ||
    lower.includes('chunkloaderror') ||
    lower.includes('loading chunk') ||
    lower.includes('importing a module script failed') ||
    lower.includes('unable to preload css')
  );
}

export function performSafeAppReload(): void {
  captureUnsavedDraftsBeforeReload();
  window.location.reload();
}

export function lazyWithRetry<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>
): LazyExoticComponent<T> {
  return lazy(async () => {
    try {
      const mod = await loader();
      return mod;
    } catch (err) {
      if (typeof window !== 'undefined' && isChunkLoadError(err)) {
        try {
          const lastAtRaw = window.sessionStorage.getItem(CHUNK_RELOAD_GUARD_KEY);
          const lastAt = lastAtRaw ? Number(lastAtRaw) : 0;
          if (!lastAt || Date.now() - lastAt > CHUNK_RELOAD_COOLDOWN_MS) {
            window.sessionStorage.setItem(CHUNK_RELOAD_GUARD_KEY, String(Date.now()));
            captureUnsavedDraftsBeforeReload();
            window.location.reload();
            return new Promise<{ default: T }>(() => undefined);
          }
        } catch {
          // ignore storage errors and fall through
        }
      }
      throw err;
    }
  });
}
