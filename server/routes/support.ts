import crypto from 'node:crypto';
import express, { type Response } from 'express';
import { z } from 'zod';
import {
  firestoreGetDoc,
  firestoreListCollection,
  firestorePatchFields,
  firestoreSetDoc,
} from '../firestoreRest.ts';
import {
  requireAdminAuth,
  requireSuperAdmin,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { normalizeInternationalPhone } from '../../src/lib/phone.ts';
import { invalidateWhatsAppSupportFooterCache } from '../services/emailQueue.ts';
import type {
  SupportAgentRosterEntry,
  SupportAvailabilityStatus,
  SystemSupportSettings,
} from '../../src/types/admin.ts';

export const supportRouter = express.Router();

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function sanitizeAvailability(raw: unknown): SupportAvailabilityStatus {
  if (raw === 'online' || raw === 'away' || raw === 'offline') return raw;
  return 'online';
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

export function buildSanitizedSupportSettings(
  doc?: Record<string, unknown> | null
): SystemSupportSettings {
  const enabled = doc?.whatsappEnabled === true;
  const rawCountry = typeof doc?.countryCode === 'string' && doc.countryCode.trim()
    ? doc.countryCode.trim()
    : '+254';
  const rawNumber = typeof doc?.whatsappNumber === 'string' ? doc.whatsappNumber.trim() : '';
  const parsed = rawNumber ? normalizeInternationalPhone(rawNumber, rawCountry) : null;
  const hasValidNumber = Boolean(parsed?.ok && parsed.digits.length >= 7);
  const canonicalLink =
    enabled && hasValidNumber && parsed ? `https://wa.me/${parsed.digits}` : '';

  return {
    settingId: 'support',
    whatsappEnabled: enabled && hasValidNumber,
    whatsappNumber: parsed?.ok ? parsed.e164 : rawNumber,
    countryCode: parsed?.ok ? parsed.countryCode : rawCountry,
    whatsappLink: canonicalLink,
    welcomeMessage:
      typeof doc?.welcomeMessage === 'string' && doc.welcomeMessage.trim()
        ? doc.welcomeMessage.trim()
        : 'Connect directly with the SWAS TASKS Customer Support Desk on WhatsApp for task, workspace, and verification assistance.',
    prefilledMessage:
      typeof doc?.prefilledMessage === 'string' && doc.prefilledMessage.trim()
        ? doc.prefilledMessage.trim()
        : 'Hello SWAS TASKS Support, I need assistance with my account or task workspace.',
    supportHours:
      typeof doc?.supportHours === 'string' && doc.supportHours.trim()
        ? doc.supportHours.trim()
        : 'Mon - Sat · 08:00 - 18:00 EAT',
    availabilityStatus: sanitizeAvailability(doc?.availabilityStatus),
    activeAgents: sanitizeAgentRoster(doc?.activeAgents),
    isConfigured: enabled && hasValidNumber,
    updatedAt: typeof doc?.updatedAt === 'string' ? doc.updatedAt : '',
    ...(typeof doc?.updatedBy === 'string' && doc.updatedBy ? { updatedBy: doc.updatedBy } : {}),
  };
}

// Public read endpoint — reads Firestore systemSettings/support (zero PII)
supportRouter.get('/public/support-config', async (_req, res: Response) => {
  try {
    const doc = await firestoreGetDoc('systemSettings', 'support').catch(() => null);
    const support = buildSanitizedSupportSettings(doc);
    res.setHeader('Cache-Control', 'public, max-age=20, stale-while-revalidate=40');
    res.json({ support });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load WhatsApp support configuration.',
    });
  }
});

// Admin read endpoint
supportRouter.get(
  '/admin/support-config',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const doc = await firestoreGetDoc('systemSettings', 'support', req.admin!.idToken).catch(
        () => null
      );
      res.json({ support: buildSanitizedSupportSettings(doc) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load support configuration.',
      });
    }
  }
);

const supportConfigUpdateSchema = z
  .object({
    whatsappEnabled: z.boolean(),
    whatsappNumber: z.string().trim().max(40).optional().default(''),
    countryCode: z.string().trim().min(1).max(8).optional().default('+254'),
    welcomeMessage: z.string().trim().min(3).max(500),
    prefilledMessage: z.string().trim().min(3).max(500),
    supportHours: z.string().trim().min(2).max(160),
    availabilityStatus: z.enum(['online', 'away', 'offline']),
  })
  .strict();

function canConfigureSupport(admin: AuthenticatedRequest['admin']): boolean {
  if (!admin) return false;
  if (admin.role === 'SUPER_ADMIN') return true;
  const hasSettingsDept = admin.departments.includes('platform_settings');
  const hasEditAction =
    admin.actions.includes('edit') ||
    admin.actions.includes('update') ||
    admin.actions.includes('manage');
  return hasSettingsDept && hasEditAction;
}

supportRouter.patch(
  '/admin/support-config',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    if (!canConfigureSupport(req.admin)) {
      res.status(403).json({
        error: 'Super Admin or Platform Settings edit permission is required to configure WhatsApp support.',
      });
      return;
    }

    const parsed = supportConfigUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid WhatsApp support configuration fields.',
        details: parsed.error.flatten(),
      });
      return;
    }

    const {
      whatsappEnabled,
      whatsappNumber,
      countryCode,
      welcomeMessage,
      prefilledMessage,
      supportHours,
      availabilityStatus,
    } = parsed.data;

    let normalizedE164 = '';
    let normalizedDial = countryCode.startsWith('+') ? countryCode : `+${countryCode.replace(/\D+/g, '')}`;
    let whatsappLink = '';

    if (whatsappNumber) {
      const phoneRes = normalizeInternationalPhone(whatsappNumber, normalizedDial || '+254');
      if (!phoneRes.ok) {
        res.status(400).json({ error: phoneRes.error || 'Invalid WhatsApp phone number.' });
        return;
      }
      normalizedE164 = phoneRes.e164;
      normalizedDial = phoneRes.countryCode;
      if (whatsappEnabled) {
        whatsappLink = `https://wa.me/${phoneRes.digits}`;
      }
    } else if (whatsappEnabled) {
      res.status(400).json({
        error: 'Enter a valid international WhatsApp support number before enabling WhatsApp support.',
      });
      return;
    }

    const now = new Date().toISOString();
    try {
      const existing = await firestoreGetDoc(
        'systemSettings',
        'support',
        req.admin!.idToken
      ).catch(() => null);

      const payload: SystemSupportSettings = {
        settingId: 'support',
        whatsappEnabled,
        whatsappNumber: normalizedE164,
        countryCode: normalizedDial || '+254',
        whatsappLink,
        welcomeMessage,
        prefilledMessage,
        supportHours,
        availabilityStatus,
        activeAgents: sanitizeAgentRoster(existing?.activeAgents),
        updatedAt: now,
        updatedBy: req.admin!.uid,
      };

      const saved = await firestoreSetDoc(
        'systemSettings',
        'support',
        payload as unknown as Record<string, unknown>,
        req.admin!.idToken
      );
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
          action: 'WHATSAPP_SUPPORT_CONFIG_UPDATED',
          affectedRecord: 'systemSettings/support',
          result: 'success',
          metadata: {
            whatsappEnabled,
            availabilityStatus,
            countryCode: normalizedDial,
            hasNumber: Boolean(normalizedE164),
          },
          createdAt: now,
        },
        req.admin!.idToken
      ).catch(() => undefined);

      res.json({ support: buildSanitizedSupportSettings(saved) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to save WhatsApp support configuration.',
      });
    }
  }
);

const supportAgentUpdateSchema = z
  .object({
    supportAgentActive: z.boolean(),
    supportResponsibilities: z.string().trim().max(240).optional().default(''),
    supportSchedule: z.string().trim().max(120).optional().default(''),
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

      const existingSupport = await firestoreGetDoc(
        'systemSettings',
        'support',
        req.admin!.idToken
      ).catch(() => null);
      const baseSupport = buildSanitizedSupportSettings(existingSupport);

      const updatedSupportDoc: SystemSupportSettings = {
        ...baseSupport,
        settingId: 'support',
        activeAgents,
        updatedAt: now,
        updatedBy: req.admin!.uid,
      };
      delete updatedSupportDoc.isConfigured;

      await firestoreSetDoc(
        'systemSettings',
        'support',
        updatedSupportDoc as unknown as Record<string, unknown>,
        req.admin!.idToken
      );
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
          affectedRecord: `admin_users/${uid}`,
          result: 'success',
          metadata: {
            supportAgentActive: parsed.data.supportAgentActive,
            activeAgentsCount: activeAgents.length,
          },
          createdAt: now,
        },
        req.admin!.idToken
      ).catch(() => undefined);

      res.json({
        staff: updatedStaff,
        support: buildSanitizedSupportSettings(
          updatedSupportDoc as unknown as Record<string, unknown>
        ),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update support agent status.',
      });
    }
  }
);
