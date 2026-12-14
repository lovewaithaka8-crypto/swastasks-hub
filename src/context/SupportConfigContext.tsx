import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { fetchPublicSupportConfig } from '../services/firestoreService';
import type { SystemSupportSettings } from '../types/admin';

const DEFAULT_FALLBACK_SUPPORT_CONFIG: SystemSupportSettings = {
  settingId: 'support',
  whatsappEnabled: false,
  whatsappNumber: '',
  countryCode: '+254',
  whatsappLink: '',
  welcomeMessage: 'Chat with SWAS TASKS Support on WhatsApp for real-time workspace help.',
  prefilledMessage: 'Hello SWAS TASKS Support, I need assistance with my workspace.',
  supportHours: 'Mon - Sat, 08:00 - 20:00 EAT',
  availabilityStatus: 'offline',
  activeAgents: [],
  isConfigured: false,
  updatedAt: '',
};

interface SupportConfigContextValue {
  supportConfig: SystemSupportSettings;
  loading: boolean;
  refreshSupportConfig: () => Promise<SystemSupportSettings>;
  setSupportConfigDirect: (next: SystemSupportSettings) => void;
}

const SupportConfigContext = createContext<SupportConfigContextValue>({
  supportConfig: DEFAULT_FALLBACK_SUPPORT_CONFIG,
  loading: false,
  refreshSupportConfig: async () => DEFAULT_FALLBACK_SUPPORT_CONFIG,
  setSupportConfigDirect: () => {},
});

export function SupportConfigProvider({ children }: { children: React.ReactNode }) {
  const [supportConfig, setSupportConfig] = useState<SystemSupportSettings>(
    DEFAULT_FALLBACK_SUPPORT_CONFIG
  );
  const [loading, setLoading] = useState<boolean>(true);

  const refreshSupportConfig = useCallback(async (): Promise<SystemSupportSettings> => {
    try {
      const next = await fetchPublicSupportConfig();
      if (next && typeof next === 'object') {
        setSupportConfig(next);
        return next;
      }
      return DEFAULT_FALLBACK_SUPPORT_CONFIG;
    } catch {
      return DEFAULT_FALLBACK_SUPPORT_CONFIG;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSupportConfig();
  }, [refreshSupportConfig]);

  const setSupportConfigDirect = useCallback((next: SystemSupportSettings) => {
    setSupportConfig(next);
  }, []);

  return (
    <SupportConfigContext.Provider
      value={{
        supportConfig,
        loading,
        refreshSupportConfig,
        setSupportConfigDirect,
      }}
    >
      {children}
    </SupportConfigContext.Provider>
  );
}

export function useSupportConfig(): SupportConfigContextValue {
  return useContext(SupportConfigContext);
}
