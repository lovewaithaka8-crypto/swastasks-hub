import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { onConnectivityRestored, reportNetworkSuccess } from '../lib/connectivity';
import type { Announcement, PlatformSetting } from '../types/admin';

interface PublicConfigApiPayload {
  configured?: boolean;
  registrationPortal?: {
    open: boolean;
    registrationOpen: boolean;
    allowWorkerRegistration: boolean;
    allowClientRegistration: boolean;
    maintenanceMode: boolean;
    closedMessage: string;
  };
  publicSettings?: PlatformSetting | null;
}

interface PlatformConfigContextValue {
  publicSettings: PlatformSetting | null;
  announcements: Announcement[];
  maintenanceMode: boolean;
  registrationOpen: boolean;
  allowWorkerRegistration: boolean;
  allowClientRegistration: boolean;
  closedMessage: string;
  loading: boolean;
  refreshPlatformConfig: () => Promise<void>;
}

const PlatformConfigContext = createContext<PlatformConfigContextValue>({
  publicSettings: null,
  announcements: [],
  maintenanceMode: false,
  registrationOpen: true,
  allowWorkerRegistration: true,
  allowClientRegistration: true,
  closedMessage: '',
  loading: false,
  refreshPlatformConfig: async () => {},
});

export function PlatformConfigProvider({ children }: { children: React.ReactNode }) {
  const [publicSettings, setPublicSettings] = useState<PlatformSetting | null>(null);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  const refreshPlatformConfig = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/config/public');
      if (res.status < 500 && res.status !== 429) {
        reportNetworkSuccess('api', res.status);
      }
      if (!res.ok) return;
      const data = (await res.json()) as PublicConfigApiPayload;
      if (data.publicSettings) {
        setPublicSettings(data.publicSettings);
      } else if (data.registrationPortal) {
        setPublicSettings((prev) => ({
          ...(prev || { sectionId: 'public', updatedAt: '' }),
          registrationOpen: data.registrationPortal!.registrationOpen,
          allowWorkerRegistration: data.registrationPortal!.allowWorkerRegistration,
          allowClientRegistration: data.registrationPortal!.allowClientRegistration,
          maintenanceMode: data.registrationPortal!.maintenanceMode,
          registrationClosedMessage: data.registrationPortal!.closedMessage,
        }));
      }
    } catch {
      // ignore fallback network issues while Firestore listener hydrates
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshPlatformConfig();

    const unsubSettings = onSnapshot(
      doc(db, 'platform_settings', 'public'),
      (snap) => {
        if (snap.exists()) {
          setPublicSettings(snap.data() as PlatformSetting);
        }
        setLoading(false);
      },
      () => setLoading(false)
    );

    const unsubAnnouncements = onSnapshot(
      query(collection(db, 'announcements'), where('active', '==', true), limit(25)),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as Announcement)
          .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        setAnnouncements(list);
      },
      () => {}
    );

    const unsubRestore = onConnectivityRestored(() => {
      void refreshPlatformConfig();
    });

    return () => {
      unsubRestore();
      unsubSettings();
      unsubAnnouncements();
    };
  }, [refreshPlatformConfig]);

  const maintenanceMode = publicSettings?.maintenanceMode === true;
  const registrationOpen = publicSettings?.registrationOpen !== false && !maintenanceMode;
  const allowWorkerRegistration = publicSettings?.allowWorkerRegistration !== false;
  const allowClientRegistration = publicSettings?.allowClientRegistration !== false;
  const closedMessage = publicSettings?.registrationClosedMessage || '';

  return (
    <PlatformConfigContext.Provider
      value={{
        publicSettings,
        announcements,
        maintenanceMode,
        registrationOpen,
        allowWorkerRegistration,
        allowClientRegistration,
        closedMessage,
        loading,
        refreshPlatformConfig,
      }}
    >
      {children}
    </PlatformConfigContext.Provider>
  );
}

export function usePlatformConfig(): PlatformConfigContextValue {
  return useContext(PlatformConfigContext);
}
