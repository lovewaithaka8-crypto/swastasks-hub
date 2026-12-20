import React, { useCallback, useEffect, useRef, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { RefreshCw, Sparkles, X } from 'lucide-react';
import { captureUnsavedDraftsBeforeReload } from '../../lib/draftPreservation';
import { onConnectivityRestored, reportNetworkSuccess } from '../../lib/connectivity';
import { db } from '../../lib/firebase';

interface VersionResponse {
  version?: string;
  builtAt?: string;
  commitSha?: string | null;
  branch?: string;
  releaseNotes?: string;
  deploymentDate?: string;
  deploymentStatus?: string;
}

interface PendingReleaseUpdate {
  version: string;
  builtAt?: string;
  releaseNotes?: string;
  commitSha?: string | null;
}

function getInitialClientVersion(): string | null {
  try {
    if (typeof __SWAS_BUILD_VERSION__ === 'string' && __SWAS_BUILD_VERSION__.trim()) {
      return __SWAS_BUILD_VERSION__.trim();
    }
  } catch {
    // ignore undefined compile-time global
  }
  return null;
}

export function VersionUpdateBanner() {
  const baselineVersionRef = useRef<string | null>(getInitialClientVersion());
  const [pendingUpdate, setPendingUpdate] = useState<PendingReleaseUpdate | null>(null);
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);

  const applyDetectedVersion = useCallback(
    (incoming: {
      version: string;
      builtAt?: string;
      releaseNotes?: string;
      commitSha?: string | null;
      status?: string;
    }) => {
      const clean = incoming.version.trim();
      if (!clean || clean === 'live') return;
      if (incoming.status && incoming.status.toUpperCase() !== 'READY') return;

      if (!baselineVersionRef.current) {
        baselineVersionRef.current = clean;
        return;
      }

      if (clean !== baselineVersionRef.current) {
        setPendingUpdate({
          version: clean,
          builtAt: incoming.builtAt,
          releaseNotes: incoming.releaseNotes,
          commitSha: incoming.commitSha,
        });
      }
    },
    []
  );

  const checkForUpdate = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/system/version', { cache: 'no-store' });
      if (res.status < 500 && res.status !== 429) {
        reportNetworkSuccess('api', res.status);
      }
      if (!res.ok) return;
      const data = (await res.json()) as VersionResponse;
      if (data.version) {
        applyDetectedVersion({
          version: String(data.version),
          builtAt: data.builtAt || data.deploymentDate,
          releaseNotes: data.releaseNotes,
          commitSha: data.commitSha,
          status: data.deploymentStatus,
        });
      }
    } catch {
      // ignore transient connectivity interruptions
    }
  }, [applyDetectedVersion]);

  useEffect(() => {
    void checkForUpdate();
    const intervalId = window.setInterval(() => {
      void checkForUpdate();
    }, 45_000);
    const onFocus = () => {
      void checkForUpdate();
    };
    window.addEventListener('focus', onFocus);

    // Real-time Firestore listener on centralized release manifest across all accounts
    const unsubManifest = onSnapshot(
      doc(db, 'platform_settings', 'release_manifest'),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as {
          config?: {
            currentVersion?: string;
            deploymentStatus?: string;
            deploymentDate?: string;
            releaseNotes?: string;
            commitSha?: string | null;
          };
        };
        const cfg = data?.config;
        if (!cfg?.currentVersion) return;
        applyDetectedVersion({
          version: String(cfg.currentVersion),
          builtAt: cfg.deploymentDate,
          releaseNotes: cfg.releaseNotes,
          commitSha: cfg.commitSha,
          status: cfg.deploymentStatus || 'READY',
        });
      },
      () => {
        // fallback cleanly to polling if offline
      }
    );

    const unsubRestore = onConnectivityRestored(() => {
      void checkForUpdate();
    });

    return () => {
      unsubRestore();
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocus);
      unsubManifest();
    };
  }, [applyDetectedVersion, checkForUpdate]);

  const handleUpdateNow = () => {
    setReloading(true);
    captureUnsavedDraftsBeforeReload();
    window.location.reload();
  };

  if (!pendingUpdate || dismissedVersion === pendingUpdate.version) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="no-print sticky top-0 z-50 w-full bg-[#102B50] text-white border-b border-[#1265C8]/60 px-4 py-2.5 shadow-sm"
    >
      <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3 text-xs sm:text-[13px]">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <Sparkles className="w-4 h-4 text-sky-300 shrink-0" />
          <p className="truncate">
            A new production update for <strong>SWAS TASKS</strong> ({pendingUpdate.version}) is now live
            {pendingUpdate.releaseNotes ? ` — ${pendingUpdate.releaseNotes}` : ''}. Your open form drafts and workspace tab will be preserved.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={reloading}
            onClick={handleUpdateNow}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1265C8] hover:bg-sky-500 text-white font-semibold transition-colors cursor-pointer disabled:opacity-70"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${reloading ? 'animate-spin' : ''}`} />
            <span>{reloading ? 'Updating...' : 'Update Now'}</span>
          </button>
          <button
            type="button"
            aria-label="Dismiss update notification"
            onClick={() => setDismissedVersion(pendingUpdate.version)}
            className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
