import crypto from 'node:crypto';
import express, { type Response } from 'express';
import { z } from 'zod';
import { OFFICIAL_PLATFORM_URL } from '../../src/config/platformIdentity.ts';
import {
  DEFAULT_OFFICIAL_SUPPORT_CONTACT,
  formatLocalPhoneDisplay,
  normalizeInternationalPhone,
} from '../../src/lib/phone.ts';
import type {
  SupportAgentRosterEntry,
  SupportAnnouncementItem,
  SupportAvailabilityStatus,
  SupportFaqItem,
  SupportMessageRecord,
  SupportStaffMember,
  SupportTicket,
  SupportTicketStatus,
  SystemSupportSettings,
} from '../../src/types/admin.ts';
import { verifyFirebaseIdToken } from '../firebaseAuth.ts';
import {
  firestoreDeleteDoc,
  firestoreGetDoc,
  firestoreListCollection,
  firestorePatchFields,
  firestoreQueryByField,
  firestoreSetDoc,
} from '../firestoreRest.ts';
import {
  requireAdminAuth,
  requireSuperAdmin,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { invalidateWhatsAppSupportFooterCache } from '../services/emailQueue.ts';
import { triggerAutomaticWorkflowEmail } from '../services/messaging.ts';

export const supportRouter = express.Router();

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

const DEFAULT_SUPPORT_CATEGORIES = [
  'Account & Verification',
  'Task & Marketplace',
  'Payments & Withdrawals',
  'Disputes & Safety',
  'Technical Support',
  'Staff & Workspace Help',
];

function sanitizeAvailability(raw: unknown): SupportAvailabilityStatus {
  if (raw === 'online' || raw === 'away' || raw === 'offline') return raw;
  return 'online';
}

function sanitizeSurfaceTone(
  raw: unknown
): 'dark_navy_glass' | 'royal_slate' | 'emerald_night' {
  if (raw === 'royal_slate' || raw === 'emerald_night') return raw;
  return 'dark_navy_glass';
}

function sanitizeHexColor(raw: unknown, fallback: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s : fallback;
}

function sanitizeSafeUrl(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '';
  if (/^https:\/\//i.test(s) && s.length <= 1000) return s;
  return '';
}

function sanitizeAgentRoster(raw: unknown): SupportAgentRosterEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const rec = entry as Record<string, unknown>;
      const uid = String(rec.uid || '').trim();
      const displayName = String(rec.displayName || '').trim();
      if (!uid || !displayName) return null;
      return {
        uid,
        displayName: displayName.slice(0, 120),
        departmentLabel: String(rec.departmentLabel || 'Operations Support').slice(0, 100),
        ...(rec.responsibilities
          ? { responsibilities: String(rec.responsibilities).slice(0, 240) }
          : {}),
        ...(rec.schedule ? { schedule: String(rec.schedule).slice(0, 120) } : {}),
      } satisfies SupportAgentRosterEntry;
    })
    .filter((item): item is SupportAgentRosterEntry => item !== null)
    .slice(0, 30);
}

function sanitizeCategories(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_SUPPORT_CATEGORIES];
  const cleaned = raw
    .map((c) => String(c || '').trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 15);
  return cleaned.length > 0 ? cleaned : [...DEFAULT_SUPPORT_CATEGORIES];
}

export function buildSanitizedSupportSettings(
  doc?: Record<string, unknown> | null
): SystemSupportSettings {
  const hasSavedNumber = Boolean(
    doc &&
      ((typeof doc.supportPhoneInternational === 'string' &&
        doc.supportPhoneInternational.trim()) ||
        (typeof doc.supportPhone === 'string' && doc.supportPhone.trim()) ||
        (typeof doc.whatsappNumber === 'string' && doc.whatsappNumber.trim()))
  );

  // Default ON with official SWAS TASKS Kenya contact when unconfigured in DB,
  // while respecting explicit admin toggles if already saved.
  const enabled = doc && typeof doc.whatsappEnabled === 'boolean'
    ? (doc.whatsappEnabled || (!hasSavedNumber && doc.whatsappEnabled !== false))
    : true;

  const rawCountry =
    typeof doc?.countryCode === 'string' && doc.countryCode.trim()
      ? doc.countryCode.trim()
      : DEFAULT_OFFICIAL_SUPPORT_CONTACT.countryCode;

  const rawPhoneCandidate =
    (typeof doc?.supportPhoneInternational === 'string' && doc.supportPhoneInternational.trim()) ||
    (typeof doc?.supportPhone === 'string' && doc.supportPhone.trim()) ||
    (typeof doc?.whatsappNumber === 'string' && doc.whatsappNumber.trim()) ||
    DEFAULT_OFFICIAL_SUPPORT_CONTACT.internationalPhone;

  const parsedPhone = normalizeInternationalPhone(rawPhoneCandidate, rawCountry);
  const resolvedCountryCode = parsedPhone.ok ? parsedPhone.countryCode : rawCountry;
  const resolvedInternational = parsedPhone.ok
    ? parsedPhone.e164
    : DEFAULT_OFFICIAL_SUPPORT_CONTACT.internationalPhone;
  const resolvedLocal =
    formatLocalPhoneDisplay(resolvedInternational, resolvedCountryCode) ||
    DEFAULT_OFFICIAL_SUPPORT_CONTACT.localPhone;

  const rawWhatsappCandidate =
    (typeof doc?.whatsappNumber === 'string' && doc.whatsappNumber.trim()) ||
    resolvedInternational;
  const parsedWa = normalizeInternationalPhone(rawWhatsappCandidate, resolvedCountryCode);
  const hasValidWa = Boolean(parsedWa.ok && parsedWa.digits.length >= 7);
  const canonicalLink =
    enabled && hasValidWa && parsedWa.digits ? `https://wa.me/${parsedWa.digits}` : '';

  return {
    settingId: doc?.settingId === 'default' ? 'default' : 'support',
    businessName:
      typeof doc?.businessName === 'string' && doc.businessName.trim()
        ? doc.businessName.trim().slice(0, 80)
        : DEFAULT_OFFICIAL_SUPPORT_CONTACT.businessName,
    country:
      typeof doc?.country === 'string' && doc.country.trim()
        ? doc.country.trim().slice(0, 60)
        : DEFAULT_OFFICIAL_SUPPORT_CONTACT.country,
    whatsappEnabled: enabled && hasValidWa,
    whatsappNumber: parsedWa.ok ? parsedWa.e164 : resolvedInternational,
    supportPhone: resolvedLocal,
    supportPhoneInternational: resolvedInternational,
    supportEmail:
      typeof doc?.supportEmail === 'string' && doc.supportEmail.includes('@')
        ? doc.supportEmail.trim().toLowerCase()
        : DEFAULT_OFFICIAL_SUPPORT_CONTACT.supportEmail,
    countryCode: resolvedCountryCode,
    whatsappLink: canonicalLink,
    welcomeMessage:
      typeof doc?.welcomeMessage === 'string' && doc.welcomeMessage.trim()
        ? doc.welcomeMessage.trim()
        : 'Reach SWAS TASKS Customer Support via live phone call, WhatsApp chat, or structured support tickets.',
    prefilledMessage:
      typeof doc?.prefilledMessage === 'string' && doc.prefilledMessage.trim()
        ? doc.prefilledMessage.trim()
        : 'Hello SWAS TASKS Support, I need assistance with my account or task workspace.',
    supportHours:
      typeof doc?.supportHours === 'string' && doc.supportHours.trim()
        ? doc.supportHours.trim()
        : 'Mon - Sat · 08:00 - 18:00 EAT',
    availabilityStatus: sanitizeAvailability(doc?.availabilityStatus),
    portalHeading:
      typeof doc?.portalHeading === 'string' && doc.portalHeading.trim()
        ? doc.portalHeading.trim()
        : 'SWAS TASKS Customer Support Portal',
    portalDescription:
      typeof doc?.portalDescription === 'string' && doc.portalDescription.trim()
        ? doc.portalDescription.trim()
        : 'Official help centre for Clients, Workers, and Staff. Call directly, message on WhatsApp, browse FAQs, or track support tickets in real time.',
    logoUrl: sanitizeSafeUrl(doc?.logoUrl),
    backgroundImageUrl: sanitizeSafeUrl(doc?.backgroundImageUrl),
    themePrimaryColor: sanitizeHexColor(doc?.themePrimaryColor, '#0A192F'),
    themeAccentColor: sanitizeHexColor(doc?.themeAccentColor, '#1265C8'),
    themeSurfaceTone: sanitizeSurfaceTone(doc?.themeSurfaceTone),
    autoResponseEnabled: doc?.autoResponseEnabled !== false,
    autoResponseMessage:
      typeof doc?.autoResponseMessage === 'string' && doc.autoResponseMessage.trim()
        ? doc.autoResponseMessage.trim()
        : 'Thank you for contacting SWAS TASKS Customer Support. Your ticket has been logged and an officer will respond shortly.',
    emergencyNoticeEnabled: doc?.emergencyNoticeEnabled === true,
    emergencyNoticeTitle:
      typeof doc?.emergencyNoticeTitle === 'string' ? doc.emergencyNoticeTitle.trim() : '',
    emergencyNoticeMessage:
      typeof doc?.emergencyNoticeMessage === 'string' ? doc.emergencyNoticeMessage.trim() : '',
    supportInstructions:
      typeof doc?.supportInstructions === 'string' && doc.supportInstructions.trim()
        ? doc.supportInstructions.trim()
        : 'Never share your password, PIN, or verification OTP in chat. Include your Task ID or Transaction Reference for faster resolution.',
    supportCategories: sanitizeCategories(doc?.supportCategories),
    activeAgents: sanitizeAgentRoster(doc?.activeAgents),
    isConfigured: enabled && hasValidWa,
    updatedAt: typeof doc?.updatedAt === 'string' ? doc.updatedAt : '',
    ...(typeof doc?.updatedBy === 'string' && doc.updatedBy ? { updatedBy: doc.updatedBy } : {}),
  };
}

/** Build compact legacy-compatible systemSettings/support document */
function buildLegacyMirrorDoc(full: SystemSupportSettings): Record<string, unknown> {
  return {
    settingId: 'support',
    whatsappEnabled: full.whatsappEnabled,
    whatsappNumber: full.whatsappNumber,
    countryCode: full.countryCode,
    whatsappLink: full.whatsappLink,
    welcomeMessage: full.welcomeMessage,
    prefilledMessage: full.prefilledMessage,
    supportHours: full.supportHours,
    availabilityStatus: full.availabilityStatus,
    activeAgents: full.activeAgents,
    updatedAt: full.updatedAt,
    ...(full.updatedBy ? { updatedBy: full.updatedBy } : {}),
  };
}

async function loadMergedSupportDoc(idToken?: string): Promise<Record<string, unknown> | null> {
  const [portalDoc, legacyDoc] = await Promise.all([
    firestoreGetDoc('support_settings', 'default', idToken).catch(() => null),
    firestoreGetDoc('systemSettings', 'support', idToken).catch(() => null),
  ]);
  if (!portalDoc && !legacyDoc) return null;
  return {
    ...(legacyDoc || {}),
    ...(portalDoc || {}),
  };
}

interface ResolvedSupportCaller {
  uid: string;
  email: string;
  displayName: string;
  callerType: 'super_admin' | 'staff' | 'client' | 'worker';
  isAdmin: boolean;
  isSupportOfficer: boolean;
  canEditGlobalContact: boolean;
  idToken: string;
}

async function resolveSupportCaller(
  req: express.Request
): Promise<{ ok: true; caller: ResolvedSupportCaller } | { ok: false; status: number; error: string }> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Sign in required to access support tickets.' };
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    return { ok: false, status: 401, error: 'Missing authorization token.' };
  }

  try {
    const decoded = await verifyFirebaseIdToken(idToken);
    const adminDoc = await firestoreGetDoc('admin_users', decoded.uid, idToken).catch(() => null);
    if (
      adminDoc &&
      adminDoc.status === 'active' &&
      adminDoc.accessStatus !== 'inactive' &&
      adminDoc.accessStatus !== 'blocked'
    ) {
      const isSuper = adminDoc.role === 'SUPER_ADMIN';
      const depts = Array.isArray(adminDoc.departments)
        ? adminDoc.departments.map(String)
        : [];
      const actions = Array.isArray(adminDoc.actions) ? adminDoc.actions.map(String) : [];
      const staffSupportDoc = await firestoreGetDoc('support_staff', decoded.uid, idToken).catch(
        () => null
      );
      const isSupportDept =
        isSuper ||
        depts.includes('client_management') ||
        depts.includes('user_management') ||
        adminDoc.supportAgentActive === true ||
        staffSupportDoc?.active === true;

      const canEditContact =
        isSuper ||
        (depts.includes('platform_settings') &&
          (actions.includes('edit') || actions.includes('update') || actions.includes('manage'))) ||
        (staffSupportDoc?.active === true && staffSupportDoc?.canEditGlobalContact === true);

      return {
        ok: true,
        caller: {
          uid: decoded.uid,
          email: (decoded.email || String(adminDoc.email || '')).toLowerCase(),
          displayName: String(adminDoc.displayName || decoded.name || 'SWAS TASKS Staff'),
          callerType: isSuper ? 'super_admin' : 'staff',
          isAdmin: true,
          isSupportOfficer: isSupportDept,
          canEditGlobalContact: canEditContact,
          idToken,
        },
      };
    }

    const userDoc = await firestoreGetDoc('users', decoded.uid, idToken).catch(() => null);
    if (!userDoc) {
      return { ok: false, status: 403, error: 'User profile not found.' };
    }
    if (String(userDoc.status || '') !== 'active') {
      return { ok: false, status: 403, error: 'Account must be active to access support tickets.' };
    }
    const acctType = String(userDoc.accountType || 'client').toLowerCase();
    return {
      ok: true,
      caller: {
        uid: decoded.uid,
        email: (decoded.email || String(userDoc.email || '')).toLowerCase(),
        displayName: String(userDoc.fullName || decoded.name || 'SWAS TASKS User'),
        callerType: acctType === 'worker' ? 'worker' : 'client',
        isAdmin: false,
        isSupportOfficer: false,
        canEditGlobalContact: false,
        idToken,
      },
    };
  } catch (err) {
    return {
      ok: false,
      status: 401,
      error: err instanceof Error ? err.message : 'Invalid session token.',
    };
  }
}

async function isAuthorizedSupportManager(req: AuthenticatedRequest): Promise<{
  allowed: boolean;
  canEditGlobalContact: boolean;
}> {
  const admin = req.admin;
  if (!admin) return { allowed: false, canEditGlobalContact: false };
  if (admin.role === 'SUPER_ADMIN') {
    return { allowed: true, canEditGlobalContact: true };
  }
  const hasSettingsEdit =
    admin.departments.includes('platform_settings') &&
    (admin.actions.includes('edit') ||
      admin.actions.includes('update') ||
      admin.actions.includes('manage'));

  const officerDoc = await firestoreGetDoc('support_staff', admin.uid, admin.idToken).catch(
    () => null
  );
  const officerActive = Boolean(officerDoc && officerDoc.active === true);
  const officerCanEditContact = Boolean(officerActive && officerDoc?.canEditGlobalContact === true);
  const isSupportDept =
    admin.departments.includes('client_management') || admin.departments.includes('user_management');

  return {
    allowed: hasSettingsEdit || officerActive || isSupportDept,
    canEditGlobalContact: hasSettingsEdit || officerCanEditContact,
  };
}

// Public read endpoint — reads Firestore support_settings/default + systemSettings/support (zero PII)
supportRouter.get('/public/support-config', async (_req, res: Response) => {
  try {
    const doc = await loadMergedSupportDoc();
    const support = buildSanitizedSupportSettings(doc);
    res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=30');
    res.json({ support });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load support configuration.',
    });
  }
});

// Public unified Support Portal endpoint (settings + active FAQs + active support announcements, zero PII)
supportRouter.get('/public/support-portal', async (_req, res: Response) => {
  try {
    const [doc, allFaqs, allAnnouncements] = await Promise.all([
      loadMergedSupportDoc(),
      firestoreQueryByField('support_faqs', 'active', 'EQUAL', true).catch(() => []),
      firestoreQueryByField('support_announcements', 'active', 'EQUAL', true).catch(() => []),
    ]);

    const faqs = allFaqs
      .filter((f) => f.active === true)
      .sort((a, b) => Number(a.order || 0) - Number(b.order || 0));

    const announcements = allAnnouncements
      .filter((a) => a.active === true)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

    res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=30');
    res.json({
      support: buildSanitizedSupportSettings(doc),
      faqs,
      announcements,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load Support Portal.',
    });
  }
});

// Admin read endpoint (config + FAQs + support announcements + support staff + contact audit history)
supportRouter.get(
  '/admin/support-config',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const [doc, faqs, announcements, staff, activityLogs] = await Promise.all([
        loadMergedSupportDoc(req.admin!.idToken),
        firestoreListCollection('support_faqs', req.admin!.idToken).catch(() => []),
        firestoreListCollection('support_announcements', req.admin!.idToken).catch(() => []),
        firestoreListCollection('support_staff', req.admin!.idToken).catch(() => []),
        firestoreQueryByField('activity_logs', 'affectedRecord', 'EQUAL', 'support_settings/default', req.admin!.idToken).catch(() => []),
      ]);
      const perm = await isAuthorizedSupportManager(req);
      res.json({
        support: buildSanitizedSupportSettings(doc),
        canEditGlobalContact: perm.canEditGlobalContact,
        faqs: faqs.sort((a, b) => Number(a.order || 0) - Number(b.order || 0)),
        announcements: announcements.sort((a, b) =>
          String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
        ),
        staff,
        auditLogs: activityLogs.sort((a, b) =>
          String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
        ),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load support configuration.',
      });
    }
  }
);

const supportConfigUpdateSchema = z
  .object({
    businessName: z.string().trim().min(2).max(80).optional(),
    country: z.string().trim().min(2).max(60).optional(),
    whatsappEnabled: z.boolean(),
    whatsappNumber: z.string().trim().max(40).optional().default(''),
    supportPhone: z.string().trim().max(40).optional(),
    supportEmail: z.string().trim().email().max(254).optional(),
    countryCode: z.string().trim().min(1).max(8).optional().default('+254'),
    welcomeMessage: z.string().trim().min(3).max(500),
    prefilledMessage: z.string().trim().min(3).max(500),
    supportHours: z.string().trim().min(2).max(160),
    availabilityStatus: z.enum(['online', 'away', 'offline']),
    portalHeading: z.string().trim().min(3).max(140).optional(),
    portalDescription: z.string().trim().max(600).optional(),
    logoUrl: z.string().trim().max(1000).optional(),
    backgroundImageUrl: z.string().trim().max(1000).optional(),
    themePrimaryColor: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    themeAccentColor: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    themeSurfaceTone: z.enum(['dark_navy_glass', 'royal_slate', 'emerald_night']).optional(),
    autoResponseEnabled: z.boolean().optional(),
    autoResponseMessage: z.string().trim().max(600).optional(),
    emergencyNoticeEnabled: z.boolean().optional(),
    emergencyNoticeTitle: z.string().trim().max(160).optional(),
    emergencyNoticeMessage: z.string().trim().max(600).optional(),
    supportInstructions: z.string().trim().max(1000).optional(),
    supportCategories: z.array(z.string().trim().min(2).max(60)).max(15).optional(),
  })
  .strict();

supportRouter.patch(
  '/admin/support-config',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const authz = await isAuthorizedSupportManager(req);
    if (!authz.allowed) {
      res.status(403).json({
        error: 'Authorized administrator or support desk permission is required.',
      });
      return;
    }

    const parsed = supportConfigUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid support portal configuration fields.',
        details: parsed.error.flatten(),
      });
      return;
    }

    const existingDoc = await loadMergedSupportDoc(req.admin!.idToken);
    const prevSanitized = buildSanitizedSupportSettings(existingDoc);
    const d = parsed.data;

    let normalizedDial = d.countryCode.startsWith('+')
      ? d.countryCode
      : `+${d.countryCode.replace(/\D+/g, '')}`;
    const incomingPhoneRaw = (d.supportPhone ?? d.whatsappNumber ?? '').trim();
    const incomingWaRaw = (d.whatsappNumber || incomingPhoneRaw).trim();

    let nextPhoneIntl = prevSanitized.supportPhoneInternational || DEFAULT_OFFICIAL_SUPPORT_CONTACT.internationalPhone;
    let nextPhoneLocal = prevSanitized.supportPhone || DEFAULT_OFFICIAL_SUPPORT_CONTACT.localPhone;
    let nextWaIntl = prevSanitized.whatsappNumber;
    let nextWaLink = prevSanitized.whatsappLink;

    if (incomingPhoneRaw) {
      const phoneCheck = normalizeInternationalPhone(incomingPhoneRaw, normalizedDial || '+254');
      if (!phoneCheck.ok) {
        res.status(400).json({ error: phoneCheck.error || 'Invalid support phone number.' });
        return;
      }
      nextPhoneIntl = phoneCheck.e164;
      nextPhoneLocal = formatLocalPhoneDisplay(phoneCheck.e164, phoneCheck.countryCode);
      normalizedDial = phoneCheck.countryCode;
    }

    if (incomingWaRaw) {
      const waCheck = normalizeInternationalPhone(incomingWaRaw, normalizedDial || '+254');
      if (!waCheck.ok) {
        res.status(400).json({ error: waCheck.error || 'Invalid WhatsApp phone number.' });
        return;
      }
      nextWaIntl = waCheck.e164;
      nextWaLink = d.whatsappEnabled ? `https://wa.me/${waCheck.digits}` : '';
    } else if (d.whatsappEnabled) {
      res.status(400).json({
        error: 'Enter a valid WhatsApp phone number before enabling WhatsApp support.',
      });
      return;
    } else {
      nextWaLink = '';
    }

    // Security check: unauthorized officers cannot alter official phone or WhatsApp numbers
    const phoneChanged =
      nextPhoneIntl !== (prevSanitized.supportPhoneInternational || prevSanitized.whatsappNumber) ||
      nextWaIntl !== prevSanitized.whatsappNumber ||
      normalizedDial !== prevSanitized.countryCode;

    if (phoneChanged && !authz.canEditGlobalContact) {
      res.status(403).json({
        error:
          'You are not authorized to modify the official SWAS TASKS phone or WhatsApp contact number. Contact a Super Administrator.',
      });
      return;
    }

    const now = new Date().toISOString();
    const nextDoc: Record<string, unknown> = {
      settingId: 'default',
      businessName: d.businessName || prevSanitized.businessName || DEFAULT_OFFICIAL_SUPPORT_CONTACT.businessName,
      country: d.country || prevSanitized.country || DEFAULT_OFFICIAL_SUPPORT_CONTACT.country,
      whatsappEnabled: d.whatsappEnabled,
      whatsappNumber: nextWaIntl,
      supportPhone: nextPhoneLocal,
      supportPhoneInternational: nextPhoneIntl,
      supportEmail: d.supportEmail || prevSanitized.supportEmail || DEFAULT_OFFICIAL_SUPPORT_CONTACT.supportEmail,
      countryCode: normalizedDial || '+254',
      whatsappLink: nextWaLink,
      welcomeMessage: d.welcomeMessage,
      prefilledMessage: d.prefilledMessage,
      supportHours: d.supportHours,
      availabilityStatus: d.availabilityStatus,
      portalHeading: d.portalHeading ?? prevSanitized.portalHeading,
      portalDescription: d.portalDescription ?? prevSanitized.portalDescription,
      logoUrl: d.logoUrl !== undefined ? sanitizeSafeUrl(d.logoUrl) : prevSanitized.logoUrl || '',
      backgroundImageUrl:
        d.backgroundImageUrl !== undefined
          ? sanitizeSafeUrl(d.backgroundImageUrl)
          : prevSanitized.backgroundImageUrl || '',
      themePrimaryColor: sanitizeHexColor(d.themePrimaryColor, prevSanitized.themePrimaryColor || '#0A192F'),
      themeAccentColor: sanitizeHexColor(d.themeAccentColor, prevSanitized.themeAccentColor || '#1265C8'),
      themeSurfaceTone: d.themeSurfaceTone ?? prevSanitized.themeSurfaceTone ?? 'dark_navy_glass',
      autoResponseEnabled: d.autoResponseEnabled ?? prevSanitized.autoResponseEnabled ?? true,
      autoResponseMessage: d.autoResponseMessage ?? prevSanitized.autoResponseMessage ?? '',
      emergencyNoticeEnabled: d.emergencyNoticeEnabled ?? prevSanitized.emergencyNoticeEnabled ?? false,
      emergencyNoticeTitle: d.emergencyNoticeTitle ?? prevSanitized.emergencyNoticeTitle ?? '',
      emergencyNoticeMessage: d.emergencyNoticeMessage ?? prevSanitized.emergencyNoticeMessage ?? '',
      supportInstructions: d.supportInstructions ?? prevSanitized.supportInstructions ?? '',
      supportCategories: sanitizeCategories(d.supportCategories ?? prevSanitized.supportCategories),
      activeAgents: prevSanitized.activeAgents,
      updatedAt: now,
      updatedBy: req.admin!.uid,
    };

    try {
      const savedPortal = await firestoreSetDoc(
        'support_settings',
        'default',
        nextDoc,
        req.admin!.idToken
      );
      const cleanSanitized = buildSanitizedSupportSettings(savedPortal);
      // Mirror to legacy systemSettings/support for full backward compatibility
      await firestoreSetDoc(
        'systemSettings',
        'support',
        buildLegacyMirrorDoc(cleanSanitized),
        req.admin!.idToken
      ).catch(() => undefined);

      invalidateWhatsAppSupportFooterCache();

      const changedFields: string[] = [];
      for (const k of Object.keys(nextDoc)) {
        if (k === 'updatedAt' || k === 'updatedBy' || k === 'settingId') continue;
        if (JSON.stringify((prevSanitized as unknown as Record<string, unknown>)[k]) !== JSON.stringify(nextDoc[k])) {
          changedFields.push(k);
        }
      }

      const evtId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await firestoreSetDoc(
        'activity_logs',
        evtId,
        {
          eventId: evtId,
          category: 'admin',
          actorId: req.admin!.uid,
          actorEmail: req.admin!.email,
          actorRole: req.admin!.role,
          action: phoneChanged ? 'SUPPORT_CONTACT_NUMBER_UPDATED' : 'SUPPORT_PORTAL_SETTINGS_UPDATED',
          affectedRecord: 'support_settings/default',
          result: 'success',
          metadata: {
            changedFields,
            previousPhone: prevSanitized.supportPhoneInternational,
            newPhone: nextPhoneIntl,
            previousWhatsapp: prevSanitized.whatsappNumber,
            newWhatsapp: nextWaIntl,
            availabilityStatus: d.availabilityStatus,
            whatsappEnabled: d.whatsappEnabled,
          },
          createdAt: now,
        },
        req.admin!.idToken
      ).catch(() => undefined);

      res.json({ support: cleanSanitized, changedFields });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to save support configuration.',
      });
    }
  }
);

const supportAgentUpdateSchema = z
  .object({
    supportAgentActive: z.boolean(),
    supportResponsibilities: z.string().trim().max(240).optional().default(''),
    supportSchedule: z.string().trim().max(120).optional().default(''),
    canEditGlobalContact: z.boolean().optional(),
    roleTitle: z.string().trim().max(80).optional(),
  })
  .strict();

supportRouter.patch(
  '/admin/support-agents/:uid',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const uid = String(req.params.uid || '').trim();
    if (!SAFE_ID_REGEX.test(uid)) {
      res.status(400).json({ error: 'Invalid staff member UID.' });
      return;
    }

    const parsed = supportAgentUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid support agent settings.',
        details: parsed.error.flatten(),
      });
      return;
    }

    const now = new Date().toISOString();
    try {
      const existingAdmin = await firestoreGetDoc('admin_users', uid, req.admin!.idToken);
      if (!existingAdmin) {
        res.status(404).json({ error: 'Administrator / staff record not found.' });
        return;
      }

      const updatedStaff = await firestorePatchFields(
        'admin_users',
        uid,
        {
          supportAgentActive: parsed.data.supportAgentActive,
          supportResponsibilities: parsed.data.supportResponsibilities,
          supportSchedule: parsed.data.supportSchedule,
          updatedAt: now,
        },
        req.admin!.idToken
      );

      const deptLabel = String(
        existingAdmin.primaryDepartment && existingAdmin.primaryDepartment !== 'all'
          ? String(existingAdmin.primaryDepartment).replace(/_/g, ' ')
          : existingAdmin.role === 'SUPER_ADMIN'
          ? 'Support Oversight'
          : 'Operations Support'
      ).slice(0, 100);

      const existingSupportStaff = await firestoreGetDoc('support_staff', uid, req.admin!.idToken).catch(
        () => null
      );

      const supportStaffPayload: SupportStaffMember = {
        uid,
        displayName: String(existingAdmin.displayName || existingAdmin.email || 'Support Officer').slice(0, 120),
        email: String(existingAdmin.email || '').toLowerCase(),
        departmentLabel: deptLabel,
        roleTitle:
          parsed.data.roleTitle ||
          (existingAdmin.role === 'SUPER_ADMIN' ? 'Support Lead' : 'Support Officer'),
        responsibilities: parsed.data.supportResponsibilities,
        schedule: parsed.data.supportSchedule,
        active: parsed.data.supportAgentActive,
        canEditGlobalContact:
          typeof parsed.data.canEditGlobalContact === 'boolean'
            ? parsed.data.canEditGlobalContact
            : Boolean(existingSupportStaff?.canEditGlobalContact),
        updatedAt: now,
        updatedByUid: req.admin!.uid,
      };
      await firestoreSetDoc(
        'support_staff',
        uid,
        supportStaffPayload as unknown as Record<string, unknown>,
        req.admin!.idToken
      );

      // Recompute sanitized public agent roster summary (zero private emails/phones)
      const allAdmins = await firestoreListCollection('admin_users', req.admin!.idToken).catch(
        () => []
      );
      const activeAgents: SupportAgentRosterEntry[] = allAdmins
        .filter(
          (a) =>
            a.status === 'active' &&
            a.supportAgentActive === true &&
            typeof a.uid === 'string' &&
            typeof a.displayName === 'string'
        )
        .map((a) => ({
          uid: String(a.uid),
          displayName: String(a.displayName).slice(0, 120),
          departmentLabel: String(
            a.primaryDepartment && a.primaryDepartment !== 'all'
              ? String(a.primaryDepartment).replace(/_/g, ' ')
              : a.role === 'SUPER_ADMIN'
              ? 'Support Oversight'
              : 'Operations Support'
          ).slice(0, 100),
          ...(a.supportResponsibilities
            ? { responsibilities: String(a.supportResponsibilities).slice(0, 240) }
            : {}),
          ...(a.supportSchedule
            ? { schedule: String(a.supportSchedule).slice(0, 120) }
            : {}),
        }));

      const existingDoc = await loadMergedSupportDoc(req.admin!.idToken);
      const nextPortal = buildSanitizedSupportSettings({
        ...(existingDoc || {}),
        activeAgents,
        updatedAt: now,
        updatedBy: req.admin!.uid,
      });
      await firestoreSetDoc(
        'support_settings',
        'default',
        { ...nextPortal, settingId: 'default' } as unknown as Record<string, unknown>,
        req.admin!.idToken
      );
      await firestoreSetDoc(
        'systemSettings',
        'support',
        buildLegacyMirrorDoc(nextPortal),
        req.admin!.idToken
      ).catch(() => undefined);
      invalidateWhatsAppSupportFooterCache();

      const evtId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await firestoreSetDoc(
        'activity_logs',
        evtId,
        {
          eventId: evtId,
          category: 'admin',
          actorId: req.admin!.uid,
          actorEmail: req.admin!.email,
          actorRole: req.admin!.role,
          action: 'SUPPORT_AGENT_ROSTER_UPDATED',
          affectedRecord: `support_staff/${uid}`,
          result: 'success',
          metadata: {
            supportAgentActive: parsed.data.supportAgentActive,
            canEditGlobalContact: supportStaffPayload.canEditGlobalContact,
            activeAgentsCount: activeAgents.length,
          },
          createdAt: now,
        },
        req.admin!.idToken
      ).catch(() => undefined);

      res.json({
        staff: updatedStaff,
        supportStaffMember: supportStaffPayload,
        support: nextPortal,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update support agent status.',
      });
    }
  }
);

// --- Admin Support FAQs CRUD ---
const faqSchema = z
  .object({
    question: z.string().trim().min(4).max(240),
    answer: z.string().trim().min(4).max(2000),
    category: z.string().trim().min(2).max(60),
    order: z.number().int().min(0).max(999).optional().default(0),
    active: z.boolean().optional().default(true),
  })
  .strict();

supportRouter.post(
  '/admin/support-faqs',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const authz = await isAuthorizedSupportManager(req);
    if (!authz.allowed) {
      res.status(403).json({ error: 'Support management permission required.' });
      return;
    }
    const parsed = faqSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid FAQ item.', details: parsed.error.flatten() });
      return;
    }
    const faqId = `faq_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const now = new Date().toISOString();
    const record: SupportFaqItem = {
      faqId,
      ...parsed.data,
      createdAt: now,
      updatedAt: now,
      updatedByUid: req.admin!.uid,
    };
    const saved = await firestoreSetDoc(
      'support_faqs',
      faqId,
      record as unknown as Record<string, unknown>,
      req.admin!.idToken
    );
    res.status(201).json({ faq: saved });
  }
);

supportRouter.patch(
  '/admin/support-faqs/:faqId',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const authz = await isAuthorizedSupportManager(req);
    if (!authz.allowed) {
      res.status(403).json({ error: 'Support management permission required.' });
      return;
    }
    const faqId = String(req.params.faqId || '').trim();
    if (!SAFE_ID_REGEX.test(faqId)) {
      res.status(400).json({ error: 'Invalid FAQ ID.' });
      return;
    }
    const parsed = faqSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid FAQ update.', details: parsed.error.flatten() });
      return;
    }
    const saved = await firestorePatchFields(
      'support_faqs',
      faqId,
      {
        ...parsed.data,
        updatedAt: new Date().toISOString(),
        updatedByUid: req.admin!.uid,
      },
      req.admin!.idToken
    );
    res.json({ faq: saved });
  }
);

supportRouter.delete(
  '/admin/support-faqs/:faqId',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const authz = await isAuthorizedSupportManager(req);
    if (!authz.allowed) {
      res.status(403).json({ error: 'Support management permission required.' });
      return;
    }
    const faqId = String(req.params.faqId || '').trim();
    if (!SAFE_ID_REGEX.test(faqId)) {
      res.status(400).json({ error: 'Invalid FAQ ID.' });
      return;
    }
    await firestoreDeleteDoc('support_faqs', faqId, req.admin!.idToken);
    res.json({ deleted: true, faqId });
  }
);

// --- Admin Support Announcements CRUD ---
const supportAnnouncementSchema = z
  .object({
    title: z.string().trim().min(3).max(160),
    message: z.string().trim().min(4).max(2000),
    severity: z.enum(['info', 'warning', 'critical']).default('info'),
    audience: z.enum(['all', 'clients', 'workers', 'staff']).default('all'),
    active: z.boolean().default(true),
  })
  .strict();

supportRouter.post(
  '/admin/support-announcements',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const authz = await isAuthorizedSupportManager(req);
    if (!authz.allowed) {
      res.status(403).json({ error: 'Support management permission required.' });
      return;
    }
    const parsed = supportAnnouncementSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid support notice.', details: parsed.error.flatten() });
      return;
    }
    const announcementId = `sann_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const now = new Date().toISOString();
    const record: SupportAnnouncementItem = {
      announcementId,
      ...parsed.data,
      createdAt: now,
      updatedAt: now,
      createdByUid: req.admin!.uid,
    };
    const saved = await firestoreSetDoc(
      'support_announcements',
      announcementId,
      record as unknown as Record<string, unknown>,
      req.admin!.idToken
    );
    res.status(201).json({ announcement: saved });
  }
);

supportRouter.patch(
  '/admin/support-announcements/:announcementId',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const authz = await isAuthorizedSupportManager(req);
    if (!authz.allowed) {
      res.status(403).json({ error: 'Support management permission required.' });
      return;
    }
    const announcementId = String(req.params.announcementId || '').trim();
    if (!SAFE_ID_REGEX.test(announcementId)) {
      res.status(400).json({ error: 'Invalid announcement ID.' });
      return;
    }
    const parsed = supportAnnouncementSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid update.', details: parsed.error.flatten() });
      return;
    }
    const saved = await firestorePatchFields(
      'support_announcements',
      announcementId,
      {
        ...parsed.data,
        updatedAt: new Date().toISOString(),
      },
      req.admin!.idToken
    );
    res.json({ announcement: saved });
  }
);

supportRouter.delete(
  '/admin/support-announcements/:announcementId',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const authz = await isAuthorizedSupportManager(req);
    if (!authz.allowed) {
      res.status(403).json({ error: 'Support management permission required.' });
      return;
    }
    const announcementId = String(req.params.announcementId || '').trim();
    if (!SAFE_ID_REGEX.test(announcementId)) {
      res.status(400).json({ error: 'Invalid announcement ID.' });
      return;
    }
    await firestoreDeleteDoc('support_announcements', announcementId, req.admin!.idToken);
    res.json({ deleted: true, announcementId });
  }
);

// --- Authenticated Support Ticket Submission, Replies & Lifecycle ---
const createTicketSchema = z
  .object({
    subject: z.string().trim().min(3).max(200),
    description: z.string().trim().min(5).max(4000),
    category: z.string().trim().min(2).max(80).optional().default('Account & Verification'),
    priority: z.enum(['low', 'medium', 'high', 'urgent']).default('medium'),
    attachmentUrl: z.string().trim().max(1000).optional(),
    attachmentName: z.string().trim().max(200).optional(),
  })
  .strict();

supportRouter.get('/support/tickets', async (req: express.Request, res: Response) => {
  const authRes = await resolveSupportCaller(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const { caller } = authRes;
  const scopeAll = req.query.scope === 'admin' && caller.isSupportOfficer;

  try {
    const ticketsRaw = scopeAll
      ? await firestoreListCollection('support_tickets', caller.idToken)
      : await firestoreQueryByField(
          'support_tickets',
          'requesterUid',
          'EQUAL',
          caller.uid,
          caller.idToken
        );

    const tickets = ticketsRaw.sort((a, b) =>
      String(b.updatedAt || b.createdAt || '').localeCompare(
        String(a.updatedAt || a.createdAt || '')
      )
    );

    const ticketIdFilter =
      typeof req.query.ticketId === 'string' && SAFE_ID_REGEX.test(req.query.ticketId)
        ? req.query.ticketId
        : null;

    let messages: Record<string, unknown>[] = [];
    if (ticketIdFilter) {
      const target = tickets.find((t) => t.ticketId === ticketIdFilter);
      if (target) {
        messages = await firestoreQueryByField(
          'support_messages',
          'ticketId',
          'EQUAL',
          ticketIdFilter,
          caller.idToken
        ).catch(() => []);
        messages.sort((a, b) =>
          String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
        );
      }
    }

    res.json({ tickets, messages });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load support tickets.',
    });
  }
});

supportRouter.post('/support/tickets', async (req: express.Request, res: Response) => {
  const authRes = await resolveSupportCaller(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const { caller } = authRes;

  const parsed = createTicketSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid ticket submission.', details: parsed.error.flatten() });
    return;
  }

  const now = new Date().toISOString();
  const ticketId = `tkt_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const requesterType: 'client' | 'worker' | 'staff' =
    caller.callerType === 'worker'
      ? 'worker'
      : caller.callerType === 'staff' || caller.callerType === 'super_admin'
      ? 'staff'
      : 'client';

  const safeAttachUrl = sanitizeSafeUrl(parsed.data.attachmentUrl);
  const ticketPayload: SupportTicket = {
    ticketId,
    requesterUid: caller.uid,
    requesterType,
    requesterName: caller.displayName,
    requesterEmail: caller.email,
    category: parsed.data.category,
    subject: parsed.data.subject,
    description: parsed.data.description,
    priority: parsed.data.priority,
    status: 'open',
    ...(safeAttachUrl ? { attachmentUrl: safeAttachUrl } : {}),
    ...(parsed.data.attachmentName
      ? { attachmentName: parsed.data.attachmentName.slice(0, 200) }
      : {}),
    lastMessageAt: now,
    createdAt: now,
    updatedAt: now,
  };

  try {
    const saved = await firestoreSetDoc(
      'support_tickets',
      ticketId,
      ticketPayload as unknown as Record<string, unknown>,
      caller.idToken
    );

    const initialMsgId = `smsg_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const initialMsg: SupportMessageRecord = {
      messageId: initialMsgId,
      ticketId,
      senderUid: caller.uid,
      senderName: caller.displayName,
      senderRole: caller.callerType,
      body: parsed.data.description,
      ...(safeAttachUrl ? { attachmentUrl: safeAttachUrl } : {}),
      ...(parsed.data.attachmentName
        ? { attachmentName: parsed.data.attachmentName.slice(0, 200) }
        : {}),
      createdAt: now,
    };
    await firestoreSetDoc(
      'support_messages',
      initialMsgId,
      initialMsg as unknown as Record<string, unknown>,
      caller.idToken
    ).catch(() => undefined);

    const supportCfg = buildSanitizedSupportSettings(await loadMergedSupportDoc(caller.idToken));
    if (supportCfg.autoResponseEnabled && supportCfg.autoResponseMessage) {
      const autoId = `smsg_auto_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const autoMsg: SupportMessageRecord = {
        messageId: autoId,
        ticketId,
        senderUid: 'system_support',
        senderName: 'SWAS TASKS Support Desk',
        senderRole: 'system',
        body: supportCfg.autoResponseMessage,
        isAutoReply: true,
        createdAt: new Date(Date.now() + 50).toISOString(),
      };
      await firestoreSetDoc(
        'support_messages',
        autoId,
        autoMsg as unknown as Record<string, unknown>,
        caller.idToken
      ).catch(() => undefined);
    }

    if (caller.email) {
      void triggerAutomaticWorkflowEmail({
        toEmail: caller.email,
        recipientName: caller.displayName,
        recipientUid: caller.uid,
        recipientType:
          requesterType === 'worker' ? 'worker' : requesterType === 'staff' ? 'admin' : 'client',
        department: 'client_management',
        eventType: 'support_ticket_submitted',
        ctaUrl: `${OFFICIAL_PLATFORM_URL}/support-portal`,
        vars: {
          DISPLAY_NAME: caller.displayName,
          TASK_TITLE: parsed.data.subject,
          TRANSACTION_REFERENCE: ticketId,
          LINK: `${OFFICIAL_PLATFORM_URL}/support-portal`,
          PLATFORM_NAME: supportCfg.businessName || 'SWAS TASKS',
        },
        sourceRecord: `support_tickets/${ticketId}`,
        idempotencyKey: `support_submitted_${ticketId}`,
        triggeredByUid: caller.uid,
        triggeredByEmail: caller.email,
        idToken: caller.idToken,
      }).catch(() => undefined);
    }

    res.status(201).json({ ticket: saved });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to create support ticket.',
    });
  }
});

const postMessageSchema = z
  .object({
    body: z.string().trim().min(1).max(3000),
    attachmentUrl: z.string().trim().max(1000).optional(),
    attachmentName: z.string().trim().max(200).optional(),
  })
  .strict();

supportRouter.post(
  '/support/tickets/:ticketId/messages',
  async (req: express.Request, res: Response) => {
    const authRes = await resolveSupportCaller(req);
    if (!authRes.ok) {
      res.status(authRes.status).json({ error: authRes.error });
      return;
    }
    const { caller } = authRes;
    const ticketId = String(req.params.ticketId || '').trim();
    if (!SAFE_ID_REGEX.test(ticketId)) {
      res.status(400).json({ error: 'Invalid ticket ID.' });
      return;
    }

    const parsed = postMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Reply message cannot be empty.' });
      return;
    }

    try {
      const ticket = await firestoreGetDoc('support_tickets', ticketId, caller.idToken);
      if (!ticket) {
        res.status(404).json({ error: 'Support ticket not found.' });
        return;
      }
      const isOwner = ticket.requesterUid === caller.uid;
      if (!isOwner && !caller.isSupportOfficer) {
        res.status(403).json({ error: 'Not authorized to reply to this support ticket.' });
        return;
      }

      const now = new Date().toISOString();
      const messageId = `smsg_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const safeAttachUrl = sanitizeSafeUrl(parsed.data.attachmentUrl);
      const msg: SupportMessageRecord = {
        messageId,
        ticketId,
        senderUid: caller.uid,
        senderName: caller.displayName,
        senderRole: caller.callerType,
        body: parsed.data.body,
        ...(safeAttachUrl ? { attachmentUrl: safeAttachUrl } : {}),
        ...(parsed.data.attachmentName
          ? { attachmentName: parsed.data.attachmentName.slice(0, 200) }
          : {}),
        createdAt: now,
      };

      await firestoreSetDoc(
        'support_messages',
        messageId,
        msg as unknown as Record<string, unknown>,
        caller.idToken
      );

      const nextStatus: SupportTicketStatus = caller.isSupportOfficer && !isOwner
        ? 'awaiting_customer'
        : ticket.status === 'resolved' || ticket.status === 'closed' || ticket.status === 'awaiting_customer'
        ? 'open'
        : (ticket.status as SupportTicketStatus);

      await firestorePatchFields(
        'support_tickets',
        ticketId,
        {
          status: nextStatus,
          lastMessageAt: now,
          updatedAt: now,
        },
        caller.idToken
      );

      // Trigger SWAS MAIL notification to the ticket owner when an officer replies
      const requesterEmail =
        typeof ticket.requesterEmail === 'string' ? ticket.requesterEmail.trim() : '';
      if (caller.isSupportOfficer && !isOwner && requesterEmail) {
        void triggerAutomaticWorkflowEmail({
          toEmail: requesterEmail,
          recipientName: String(ticket.requesterName || 'Valued User'),
          recipientUid: typeof ticket.requesterUid === 'string' ? ticket.requesterUid : undefined,
          recipientType:
            ticket.requesterType === 'worker'
              ? 'worker'
              : ticket.requesterType === 'staff'
              ? 'admin'
              : 'client',
          department: 'client_management',
          eventType: 'support_ticket_reply',
          ctaUrl: `${OFFICIAL_PLATFORM_URL}/support-portal`,
          vars: {
            DISPLAY_NAME: String(ticket.requesterName || 'Customer'),
            TASK_TITLE: String(ticket.subject || ticketId),
            TRANSACTION_REFERENCE: ticketId,
            LINK: `${OFFICIAL_PLATFORM_URL}/support-portal`,
            PLATFORM_NAME: 'SWAS TASKS',
          },
          sourceRecord: `support_tickets/${ticketId}`,
          idempotencyKey: `support_reply_${messageId}`,
          triggeredByUid: caller.uid,
          triggeredByEmail: caller.email,
          idToken: caller.idToken,
        }).catch(() => undefined);
      }

      res.status(201).json({ message: msg, status: nextStatus });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to post support reply.',
      });
    }
  }
);

const adminTicketUpdateSchema = z
  .object({
    status: z
      .enum([
        'open',
        'under_review',
        'assigned',
        'awaiting_customer',
        'in_progress',
        'resolved',
        'closed',
      ])
      .optional(),
    priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
    assignedOfficerUid: z.string().trim().max(128).optional(),
    assignedOfficerName: z.string().trim().max(120).optional(),
    escalated: z.boolean().optional(),
    escalatedNote: z.string().trim().max(500).optional(),
  })
  .strict();

supportRouter.patch(
  '/admin/support/tickets/:ticketId',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const authz = await isAuthorizedSupportManager(req);
    if (!authz.allowed) {
      res.status(403).json({ error: 'Support management permission required.' });
      return;
    }
    const ticketId = String(req.params.ticketId || '').trim();
    if (!SAFE_ID_REGEX.test(ticketId)) {
      res.status(400).json({ error: 'Invalid ticket ID.' });
      return;
    }
    const parsed = adminTicketUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid ticket update.', details: parsed.error.flatten() });
      return;
    }

    try {
      const existing = await firestoreGetDoc('support_tickets', ticketId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Support ticket not found.' });
        return;
      }

      const now = new Date().toISOString();
      const d = parsed.data;
      const patch: Record<string, unknown> = {
        assignedAdmin: req.admin!.uid,
        updatedAt: now,
      };
      if (d.status) patch.status = d.status;
      if (d.priority) patch.priority = d.priority;
      if (d.assignedOfficerUid !== undefined) patch.assignedOfficerUid = d.assignedOfficerUid;
      if (d.assignedOfficerName !== undefined) patch.assignedOfficerName = d.assignedOfficerName;
      if (typeof d.escalated === 'boolean') patch.escalated = d.escalated;
      if (d.escalatedNote !== undefined) patch.escalatedNote = d.escalatedNote;
      if (d.assignedOfficerUid && !d.status && existing.status === 'open') {
        patch.status = 'assigned';
      }

      const saved = await firestorePatchFields(
        'support_tickets',
        ticketId,
        patch,
        req.admin!.idToken
      );

      const evtId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await firestoreSetDoc(
        'activity_logs',
        evtId,
        {
          eventId: evtId,
          category: 'client',
          actorId: req.admin!.uid,
          actorEmail: req.admin!.email,
          actorRole: req.admin!.role,
          action: 'SUPPORT_TICKET_UPDATED',
          affectedRecord: `support_tickets/${ticketId}`,
          result: 'success',
          metadata: {
            previousStatus: existing.status,
            nextStatus: patch.status || existing.status,
            assignedOfficerUid: d.assignedOfficerUid || null,
            escalated: d.escalated ?? existing.escalated ?? false,
          },
          createdAt: now,
        },
        req.admin!.idToken
      ).catch(() => undefined);

      const requesterEmail =
        typeof existing.requesterEmail === 'string' ? existing.requesterEmail.trim() : '';
      if (requesterEmail) {
        const assignedChanged =
          d.assignedOfficerUid && d.assignedOfficerUid !== existing.assignedOfficerUid;
        const resolvedNow = patch.status === 'resolved' || patch.status === 'closed';
        const statusChanged = patch.status && patch.status !== existing.status;

        const eventType = resolvedNow
          ? 'support_ticket_resolved'
          : assignedChanged
          ? 'support_ticket_assigned'
          : statusChanged
          ? 'support_ticket_status_changed'
          : null;

        if (eventType) {
          void triggerAutomaticWorkflowEmail({
            toEmail: requesterEmail,
            recipientName: String(existing.requesterName || 'Customer'),
            recipientUid:
              typeof existing.requesterUid === 'string' ? existing.requesterUid : undefined,
            recipientType:
              existing.requesterType === 'worker'
                ? 'worker'
                : existing.requesterType === 'staff'
                ? 'admin'
                : 'client',
            department: 'client_management',
            eventType,
            ctaUrl: `${OFFICIAL_PLATFORM_URL}/support-portal`,
            vars: {
              DISPLAY_NAME: String(existing.requesterName || 'Customer'),
              TASK_TITLE: String(existing.subject || ticketId),
              TRANSACTION_REFERENCE: ticketId,
              LINK: `${OFFICIAL_PLATFORM_URL}/support-portal`,
              PLATFORM_NAME: 'SWAS TASKS',
            },
            sourceRecord: `support_tickets/${ticketId}`,
            idempotencyKey: `support_${eventType}_${ticketId}_${now.slice(0, 16)}`,
            triggeredByUid: req.admin!.uid,
            triggeredByEmail: req.admin!.email,
            idToken: req.admin!.idToken,
          }).catch(() => undefined);
        }
      }

      res.json({ ticket: saved });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update support ticket.',
      });
    }
  }
);
