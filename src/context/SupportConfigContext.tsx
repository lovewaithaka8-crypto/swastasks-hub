import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { onConnectivityRestored, reportNetworkSuccess } from '../lib/connectivity';
import {
  DEFAULT_OFFICIAL_SUPPORT_CONTACT,
  formatLocalPhoneDisplay,
  normalizeInternationalPhone,
} from '../lib/phone';
import { fetchPublicSupportPortal } from '../services/firestoreService';
import type {
  SupportAnnouncementItem,
  SupportFaqItem,
  SystemSupportSettings,
} from '../types/admin';

const DEFAULT_FALLBACK_SUPPORT_CONFIG: SystemSupportSettings = {
  settingId: 'default',
  businessName: DEFAULT_OFFICIAL_SUPPORT_CONTACT.businessName,
  country: DEFAULT_OFFICIAL_SUPPORT_CONTACT.country,
  whatsappEnabled: true,
  whatsappNumber: DEFAULT_OFFICIAL_SUPPORT_CONTACT.whatsappNumber,
  supportPhone: DEFAULT_OFFICIAL_SUPPORT_CONTACT.localPhone,
  supportPhoneInternational: DEFAULT_OFFICIAL_SUPPORT_CONTACT.internationalPhone,
  supportEmail: DEFAULT_OFFICIAL_SUPPORT_CONTACT.supportEmail,
  countryCode: DEFAULT_OFFICIAL_SUPPORT_CONTACT.countryCode,
  whatsappLink: DEFAULT_OFFICIAL_SUPPORT_CONTACT.whatsappLink,
  welcomeMessage:
    'Reach SWAS TASKS Customer Support via live phone call, WhatsApp chat, or structured support tickets.',
  prefilledMessage:
    'Hello SWAS TASKS Support, I need assistance with my account or task workspace.',
  supportHours: 'Mon - Sat · 08:00 - 18:00 EAT',
  availabilityStatus: 'online',
  portalHeading: 'SWAS TASKS Customer Support Portal',
  portalDescription:
    'Official help centre for Clients, Workers, and Staff. Call directly, message on WhatsApp, browse FAQs, or track support tickets in real time.',
  logoUrl: '',
  backgroundImageUrl: '',
  themePrimaryColor: '#0A192F',
  themeAccentColor: '#1265C8',
  themeSurfaceTone: 'dark_navy_glass',
  autoResponseEnabled: true,
  autoResponseMessage:
    'Thank you for contacting SWAS TASKS Customer Support. Your ticket has been logged and an officer will respond shortly.',
  emergencyNoticeEnabled: false,
  emergencyNoticeTitle: '',
  emergencyNoticeMessage: '',
  supportInstructions:
    'Never share your password, PIN, or verification OTP in chat. Include your Task ID or Transaction Reference for faster resolution.',
  supportCategories: [
    'Account & Verification',
    'Task & Marketplace',
    'Payments & Withdrawals',
    'Disputes & Safety',
    'Technical Support',
    'Staff & Workspace Help',
  ],
  activeAgents: [],
  isConfigured: true,
  updatedAt: '',
};

function mergeSupportDocs(
  portalDoc?: Partial<SystemSupportSettings> | null,
  legacyDoc?: Partial<SystemSupportSettings> | null
): SystemSupportSettings {
  const merged = {
    ...DEFAULT_FALLBACK_SUPPORT_CONFIG,
    ...(legacyDoc || {}),
    ...(portalDoc || {}),
  };

  const countryCode = merged.countryCode || DEFAULT_OFFICIAL_SUPPORT_CONTACT.countryCode;
  const phoneRaw =
    merged.supportPhoneInternational ||
    merged.supportPhone ||
    merged.whatsappNumber ||
    DEFAULT_OFFICIAL_SUPPORT_CONTACT.internationalPhone;
  const parsedPhone = normalizeInternationalPhone(phoneRaw, countryCode);
  const supportPhoneInternational = parsedPhone.ok
    ? parsedPhone.e164
    : DEFAULT_OFFICIAL_SUPPORT_CONTACT.internationalPhone;
  const supportPhone =
    formatLocalPhoneDisplay(supportPhoneInternational, parsedPhone.countryCode || countryCode) ||
    DEFAULT_OFFICIAL_SUPPORT_CONTACT.localPhone;

  const waRaw = merged.whatsappNumber || supportPhoneInternational;
  const parsedWa = normalizeInternationalPhone(waRaw, parsedPhone.countryCode || countryCode);
  const whatsappNumber = parsedWa.ok ? parsedWa.e164 : supportPhoneInternational;
  const whatsappEnabled = merged.whatsappEnabled !== false && Boolean(parsedWa.ok);
  const whatsappLink =
    whatsappEnabled && parsedWa.ok && parsedWa.digits
      ? `https://wa.me/${parsedWa.digits}`
      : merged.whatsappLink || '';

  return {
    ...merged,
    countryCode: parsedPhone.ok ? parsedPhone.countryCode : countryCode,
    supportPhone,
    supportPhoneInternational,
    whatsappNumber,
    whatsappEnabled,
    whatsappLink,
    isConfigured: whatsappEnabled && Boolean(whatsappLink),
  };
}

interface SupportConfigContextValue {
  supportConfig: SystemSupportSettings;
  faqs: SupportFaqItem[];
  announcements: SupportAnnouncementItem[];
  loading: boolean;
  phoneLocal: string;
  phoneInternational: string;
  telHref: string;
  whatsappHref: string;
  supportEmail: string;
  refreshSupportConfig: () => Promise<SystemSupportSettings>;
  setSupportConfigDirect: (next: SystemSupportSettings) => void;
  copySupportPhone: () => Promise<boolean>;
}

const SupportConfigContext = createContext<SupportConfigContextValue>({
  supportConfig: DEFAULT_FALLBACK_SUPPORT_CONFIG,
  faqs: [],
  announcements: [],
  loading: false,
  phoneLocal: DEFAULT_OFFICIAL_SUPPORT_CONTACT.localPhone,
  phoneInternational: DEFAULT_OFFICIAL_SUPPORT_CONTACT.internationalPhone,
  telHref: `tel:${DEFAULT_OFFICIAL_SUPPORT_CONTACT.internationalPhone}`,
  whatsappHref: DEFAULT_OFFICIAL_SUPPORT_CONTACT.whatsappLink,
  supportEmail: DEFAULT_OFFICIAL_SUPPORT_CONTACT.supportEmail,
  refreshSupportConfig: async () => DEFAULT_FALLBACK_SUPPORT_CONFIG,
  setSupportConfigDirect: () => {},
  copySupportPhone: async () => false,
});

export function SupportConfigProvider({ children }: { children: React.ReactNode }) {
  const [portalDoc, setPortalDoc] = useState<Partial<SystemSupportSettings> | null>(null);
  const [legacyDoc, setLegacyDoc] = useState<Partial<SystemSupportSettings> | null>(null);
  const [faqs, setFaqs] = useState<SupportFaqItem[]>([]);
  const [announcements, setAnnouncements] = useState<SupportAnnouncementItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  const supportConfig = useMemo(
    () => mergeSupportDocs(portalDoc, legacyDoc),
    [portalDoc, legacyDoc]
  );

  const refreshSupportConfig = useCallback(async (): Promise<SystemSupportSettings> => {
    try {
      const data = await fetchPublicSupportPortal();
      if (data?.support) {
        setPortalDoc(data.support);
      }
      if (Array.isArray(data?.faqs)) {
        setFaqs(data.faqs);
      }
      if (Array.isArray(data?.announcements)) {
        setAnnouncements(data.announcements);
      }
      return data?.support || DEFAULT_FALLBACK_SUPPORT_CONFIG;
    } catch {
      return DEFAULT_FALLBACK_SUPPORT_CONFIG;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSupportConfig();

    const unsubPortal = onSnapshot(
      doc(db, 'support_settings', 'default'),
      (snap) => {
        if (!snap.metadata.fromCache) {
          reportNetworkSuccess('firebase');
        }
        if (snap.exists()) {
          setPortalDoc(snap.data() as Partial<SystemSupportSettings>);
        }
        setLoading(false);
      },
      () => setLoading(false)
    );

    const unsubLegacy = onSnapshot(
      doc(db, 'systemSettings', 'support'),
      (snap) => {
        if (snap.exists()) {
          setLegacyDoc(snap.data() as Partial<SystemSupportSettings>);
        }
      },
      () => {}
    );

    const unsubFaqs = onSnapshot(
      query(collection(db, 'support_faqs'), where('active', '==', true), limit(50)),
      (snap) => {
        const items = snap.docs
          .map((d) => d.data() as SupportFaqItem)
          .sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
        setFaqs(items);
      },
      () => {}
    );

    const unsubAnn = onSnapshot(
      query(collection(db, 'support_announcements'), where('active', '==', true), limit(20)),
      (snap) => {
        const items = snap.docs
          .map((d) => d.data() as SupportAnnouncementItem)
          .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        setAnnouncements(items);
      },
      () => {}
    );

    const unsubRestore = onConnectivityRestored(() => {
      void refreshSupportConfig();
    });

    return () => {
      unsubRestore();
      unsubPortal();
      unsubLegacy();
      unsubFaqs();
      unsubAnn();
    };
  }, [refreshSupportConfig]);

  const setSupportConfigDirect = useCallback((next: SystemSupportSettings) => {
    setPortalDoc(next);
  }, []);

  const phoneLocal =
    supportConfig.supportPhone || DEFAULT_OFFICIAL_SUPPORT_CONTACT.localPhone;
  const phoneInternational =
    supportConfig.supportPhoneInternational ||
    supportConfig.whatsappNumber ||
    DEFAULT_OFFICIAL_SUPPORT_CONTACT.internationalPhone;
  const telHref = `tel:${phoneInternational.replace(/[^\d+]/g, '')}`;

  const whatsappHref = useMemo(() => {
    const base =
      supportConfig.whatsappLink ||
      (supportConfig.whatsappNumber
        ? `https://wa.me/${supportConfig.whatsappNumber.replace(/\D+/g, '')}`
        : '');
    if (!base) return '';
    const text = (supportConfig.prefilledMessage || '').trim();
    return text ? `${base}?text=${encodeURIComponent(text)}` : base;
  }, [supportConfig.whatsappLink, supportConfig.whatsappNumber, supportConfig.prefilledMessage]);

  const supportEmail =
    supportConfig.supportEmail || DEFAULT_OFFICIAL_SUPPORT_CONTACT.supportEmail;

  const copySupportPhone = useCallback(async (): Promise<boolean> => {
    const valueToCopy = phoneLocal || phoneInternational;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(valueToCopy);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, [phoneLocal, phoneInternational]);

  return (
    <SupportConfigContext.Provider
      value={{
        supportConfig,
        faqs,
        announcements,
        loading,
        phoneLocal,
        phoneInternational,
        telHref,
        whatsappHref,
        supportEmail,
        refreshSupportConfig,
        setSupportConfigDirect,
        copySupportPhone,
      }}
    >
      {children}
    </SupportConfigContext.Provider>
  );
}

export function useSupportConfig(): SupportConfigContextValue {
  return useContext(SupportConfigContext);
}
