import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CloudOff, RefreshCw, ServerCrash, Wifi, WifiOff, X } from 'lucide-react';
import {
  getConnectivitySnapshot,
  startConnectivityMonitor,
  subscribeConnectivity,
  verifyConnectivity,
  type ConnectivityState,
  type ConnectivityStatus,
} from '../../lib/connectivity';

export const NetworkStatusBanner: React.FC = () => {
  const [conn, setConn] = useState<ConnectivityState>(() => getConnectivitySnapshot());
  const [showRestored, setShowRestored] = useState(false);
  const [dismissedStatus, setDismissedStatus] = useState<ConnectivityStatus | null>(null);
  const prevStatusRef = useRef<ConnectivityStatus>(conn.status);
  const restoredTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    const stopMonitor = startConnectivityMonitor();
    const unsub = subscribeConnectivity((next) => {
      const prev = prevStatusRef.current;
      prevStatusRef.current = next.status;
      setConn(next);

      if (next.status === 'online') {
        setDismissedStatus(null);
        if (prev !== 'online') {
          setShowRestored(true);
          if (restoredTimerRef.current) window.clearTimeout(restoredTimerRef.current);
          restoredTimerRef.current = window.setTimeout(() => {
            setShowRestored(false);
          }, 4000);
        }
      } else if (prev !== next.status) {
        if (restoredTimerRef.current) window.clearTimeout(restoredTimerRef.current);
        setShowRestored(false);
        setDismissedStatus(null);
      }
    });

    return () => {
      if (restoredTimerRef.current) window.clearTimeout(restoredTimerRef.current);
      unsub();
      stopMonitor();
    };
  }, []);

  const isVisible =
    (conn.status !== 'online' && dismissedStatus !== conn.status) ||
    (conn.status === 'online' && showRestored);

  if (!isVisible) {
    return null;
  }

  const handleRetry = () => {
    void verifyConnectivity('manual');
  };

  const isRestoredNotice = conn.status === 'online' && showRestored;
  const isOffline = conn.status === 'offline';
  const isServerError = conn.status === 'server_error';
  const isFirebaseIssue = conn.status === 'firebase_unavailable';
  const isQuota = conn.status === 'quota_exceeded';

  const containerClass = isRestoredNotice
    ? 'bg-[#eaf8f2] text-[#0c6949] border-[#bce8d4]'
    : isOffline
    ? 'bg-[#102B50] text-white border-[#0b203d]'
    : isServerError || isQuota
    ? 'bg-[#fff7ed] text-[#9a3412] border-[#fed7aa]'
    : 'bg-[#eff6ff] text-[#1e3a8a] border-[#bfdbfe]';

  const icon = isRestoredNotice ? (
    <Wifi className="w-4 h-4 shrink-0 text-[#15966b]" />
  ) : isOffline ? (
    <WifiOff className="w-4 h-4 shrink-0 text-[#f59e0b]" />
  ) : isServerError ? (
    <ServerCrash className="w-4 h-4 shrink-0 text-[#ea580c]" />
  ) : isFirebaseIssue ? (
    <CloudOff className="w-4 h-4 shrink-0 text-[#2563eb]" />
  ) : (
    <AlertTriangle className="w-4 h-4 shrink-0 text-[#d97706]" />
  );

  const message = isRestoredNotice
    ? 'Connection restored. Live marketplace synchronization is active.'
    : conn.message ||
      (isOffline
        ? 'No internet connection detected. Live workspace updates and form submissions will resume once connectivity returns.'
        : isServerError
        ? 'SWAS TASKS server is temporarily unavailable. Your internet is connected and unsent form entries remain intact.'
        : isFirebaseIssue
        ? 'Real-time database sync is temporarily unavailable. Your internet is connected and updates will resume automatically.'
        : 'Service is temporarily rate-limited. Your internet is connected — please try again shortly.');

  return (
    <div
      role="status"
      aria-live="polite"
      className={`no-print sticky top-0 z-50 px-4 py-2.5 text-[13px] font-medium border-b ${containerClass}`}
    >
      <div className="max-w-[1160px] mx-auto flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {icon}
          <span className="leading-snug">{message}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {!isRestoredNotice ? (
            <button
              type="button"
              onClick={handleRetry}
              disabled={conn.checking}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[12px] font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
                isOffline
                  ? 'bg-white/15 hover:bg-white/25 text-white'
                  : 'bg-black/5 hover:bg-black/10 text-current'
              }`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${conn.checking ? 'animate-spin' : ''}`} />
              <span>{conn.checking ? 'Checking…' : 'Retry'}</span>
            </button>
          ) : null}
          {isRestoredNotice ? (
            <button
              type="button"
              onClick={() => setShowRestored(false)}
              aria-label="Dismiss network status notice"
              className="p-1 rounded hover:bg-[#bce8d4]/40 shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          ) : !isOffline ? (
            <button
              type="button"
              onClick={() => setDismissedStatus(conn.status)}
              aria-label="Dismiss service status notice"
              className="p-1 rounded hover:bg-black/10 shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
};
