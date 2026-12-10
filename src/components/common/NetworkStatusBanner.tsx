import React, { useEffect, useState } from 'react';
import { Wifi, WifiOff, X } from 'lucide-react';

export const NetworkStatusBanner: React.FC = () => {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [showRestored, setShowRestored] = useState(false);

  useEffect(() => {
    let restoredTimer: number | undefined;

    const handleOffline = () => {
      if (restoredTimer) window.clearTimeout(restoredTimer);
      setShowRestored(false);
      setIsOnline(false);
    };

    const handleOnline = () => {
      setIsOnline(true);
      setShowRestored(true);
      restoredTimer = window.setTimeout(() => {
        setShowRestored(false);
      }, 4000);
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    return () => {
      if (restoredTimer) window.clearTimeout(restoredTimer);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  if (isOnline && !showRestored) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={`no-print sticky top-0 z-50 px-4 py-2.5 text-[13px] font-medium border-b ${
        !isOnline
          ? 'bg-[#102B50] text-white border-[#0b203d]'
          : 'bg-[#eaf8f2] text-[#0c6949] border-[#bce8d4]'
      }`}
    >
      <div className="max-w-[1160px] mx-auto flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {!isOnline ? (
            <>
              <WifiOff className="w-4 h-4 shrink-0 text-[#f59e0b]" />
              <span>
                You are currently offline. Live workspace updates and form submissions will resume once your internet connection returns.
              </span>
            </>
          ) : (
            <>
              <Wifi className="w-4 h-4 shrink-0 text-[#15966b]" />
              <span>Internet connection restored. Live marketplace synchronization is active.</span>
            </>
          )}
        </div>
        {showRestored && isOnline ? (
          <button
            type="button"
            onClick={() => setShowRestored(false)}
            aria-label="Dismiss network status notice"
            className="p-1 rounded hover:bg-[#bce8d4]/40 shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        ) : null}
      </div>
    </div>
  );
};
