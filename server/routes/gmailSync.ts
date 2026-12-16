import express, { type Response } from 'express';
import { z } from 'zod';
import {
  firestoreGetDoc,
  firestoreListCollection,
  firestorePatchFields,
} from '../firestoreRest.ts';
import {
  hasEmailPermission,
  requireAdminAuth,
  requireEmailPermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import {
  disconnectMailAccountRecord,
  dispatchReplyOrForward,
  downloadGmailAttachment,
  fetchGmailMessageDetail,
  GmailSessionAuthError,
  listStoredMailInbox,
  loadMailSettings,
  modifyGmailMessageLabels,
  recordMailAuditLog,
  registerConnectedGoogleAccount,
  syncDefaultSettingsForAccountList,
  syncGmailAccountInbox,
} from '../services/gmailInbox.ts';
import { normalizeEmailAddress } from '../services/messaging.ts';
import type { MailAccountRecord } from '../../src/types/admin.ts';

export const gmailSyncRouter = express.Router();

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function extractGmailToken(req: AuthenticatedRequest): string | undefined {
  const raw = req.headers['x-gmail-access-token'];
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

function canManageAccounts(admin: NonNullable<AuthenticatedRequest['admin']>): boolean {
  return (
    admin.role === 'SUPER_ADMIN' ||
    hasEmailPermission(admin, 'email.manage_settings') ||
    admin.departments.includes('platform_settings')
  );
}

// List all connected Google Mail accounts, mail settings & recent mail audit logs
gmailSyncRouter.get(
  '/admin/email/accounts',
  requireAdminAuth,
  requireEmailPermission('email.view', 'email.compose', 'email.manage_settings'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    try {
      const [accountsRaw, settings, auditsRaw] = await Promise.all([
        firestoreListCollection('mail_accounts', admin.idToken, 100).catch(() => []),
        loadMailSettings(admin.idToken),
        firestoreListCollection('mail_audit_logs', admin.idToken, 50).catch(() => []),
      ]);
      const accounts = (accountsRaw as unknown as MailAccountRecord[]).sort((a, b) =>
        Number(b.isDefault) - Number(a.isDefault) ||
        String(a.email || '').localeCompare(String(b.email || ''))
      );
      const auditLogs = auditsRaw.sort((a, b) =>
        String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
      );
      res.json({ accounts, settings, auditLogs });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to list connected mail accounts.',
      });
    }
  }
);

const connectAccountSchema = z
  .object({
    label: z.string().trim().max(80).optional(),
    setAsDefault: z.boolean().optional(),
    departments: z.array(z.string().trim().max(64)).max(12).optional(),
    displayNameHint: z.string().trim().max(120).optional(),
    photoUrlHint: z.string().trim().max(500).optional(),
  })
  .strict();

// Connect or reconnect a Google account automatically from Google OAuth 2.0
gmailSyncRouter.post(
  '/admin/email/accounts/connect',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    if (!canManageAccounts(admin)) {
      res.status(403).json({
        error: 'Insufficient permissions: Super Admin or email.manage_settings required to connect Google accounts.',
      });
      return;
    }

    const token = extractGmailToken(req);
    if (!token) {
      res.status(400).json({ error: 'Missing Google OAuth access token (X-Gmail-Access-Token).' });
      return;
    }

    const parsed = connectAccountSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid account connection payload.', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await registerConnectedGoogleAccount({
        accessToken: token,
        actor: { uid: admin.uid, email: admin.email, idToken: admin.idToken },
        ...parsed.data,
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to connect Google account.',
      });
    }
  }
);

const updateAccountSchema = z
  .object({
    label: z.string().trim().min(1).max(80).optional(),
    isDefault: z.boolean().optional(),
    departments: z.array(z.string().trim().max(64)).max(12).optional(),
    inboxSyncEnabled: z.boolean().optional(),
  })
  .strict();

// Update account label, default sender status, or department routing
gmailSyncRouter.patch(
  '/admin/email/accounts/:accountId',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    if (!canManageAccounts(admin)) {
      res.status(403).json({ error: 'Insufficient permissions to modify mail account routing.' });
      return;
    }

    const accountId = String(req.params.accountId || '').trim();
    if (!SAFE_ID_REGEX.test(accountId)) {
      res.status(400).json({ error: 'Invalid mail account ID.' });
      return;
    }

    const parsed = updateAccountSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid account update fields.', details: parsed.error.flatten() });
      return;
    }

    try {
      const existingRaw = await firestoreGetDoc('mail_accounts', accountId, admin.idToken);
      if (!existingRaw) {
        res.status(404).json({ error: 'Mail account not found.' });
        return;
      }

      const now = new Date().toISOString();
      if (parsed.data.isDefault === true) {
        const allRaw = await firestoreListCollection('mail_accounts', admin.idToken, 100).catch(() => []);
        for (const item of allRaw) {
          const itemId = String(item.accountId || '');
          if (itemId && itemId !== accountId && item.isDefault) {
            await firestorePatchFields(
              'mail_accounts',
              itemId,
              { isDefault: false, updatedAt: now },
              admin.idToken
            ).catch(() => undefined);
          }
        }
      }

      const updatedRaw = await firestorePatchFields(
        'mail_accounts',
        accountId,
        {
          ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
          ...(parsed.data.isDefault !== undefined ? { isDefault: parsed.data.isDefault } : {}),
          ...(parsed.data.departments !== undefined ? { departments: parsed.data.departments } : {}),
          ...(parsed.data.inboxSyncEnabled !== undefined
            ? { inboxSyncEnabled: parsed.data.inboxSyncEnabled }
            : {}),
          updatedAt: now,
        },
        admin.idToken
      );

      const updated = updatedRaw as unknown as MailAccountRecord;
      const settings = await syncDefaultSettingsForAccountList(
        admin.idToken,
        admin.uid,
        parsed.data.isDefault ? updated : undefined
      );

      await recordMailAuditLog(
        {
          action: parsed.data.isDefault ? 'DEFAULT_SENDER_CHANGED' : 'ACCOUNT_UPDATED',
          actorUid: admin.uid,
          actorEmail: admin.email,
          accountId,
          accountEmail: updated.email,
          detail: parsed.data.isDefault
            ? `Set ${updated.email} as default SWAS MAIL sender.`
            : `Updated SWAS MAIL settings for ${updated.email}.`,
        },
        admin.idToken
      );

      res.json({ account: updated, settings });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update mail account.',
      });
    }
  }
);

// Disconnect a Google account cleanly and revoke browser token if supplied
gmailSyncRouter.post(
  '/admin/email/accounts/:accountId/disconnect',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    if (!canManageAccounts(admin)) {
      res.status(403).json({ error: 'Insufficient permissions to disconnect Google accounts.' });
      return;
    }

    const accountId = String(req.params.accountId || '').trim();
    if (!SAFE_ID_REGEX.test(accountId)) {
      res.status(400).json({ error: 'Invalid mail account ID.' });
      return;
    }

    try {
      const result = await disconnectMailAccountRecord({
        accountId,
        actor: { uid: admin.uid, email: admin.email, idToken: admin.idToken },
        accessTokenToRevoke: extractGmailToken(req),
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to disconnect Google account.',
      });
    }
  }
);

// List stored inbox messages from mail_inbox
gmailSyncRouter.get(
  '/admin/email/inbox',
  requireAdminAuth,
  requireEmailPermission('email.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    try {
      const accountEmail =
        typeof req.query.accountEmail === 'string' && req.query.accountEmail.trim()
          ? normalizeEmailAddress(req.query.accountEmail)
          : undefined;
      const folder = typeof req.query.folder === 'string' ? req.query.folder : 'INBOX';
      const search = typeof req.query.q === 'string' ? req.query.q : undefined;
      const messages = await listStoredMailInbox({
        idToken: admin.idToken,
        accountEmail,
        folder,
        search,
      });
      res.json({ messages });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load synced inbox messages.',
      });
    }
  }
);

const syncInboxSchema = z
  .object({
    accountEmail: z.string().trim().email().max(254),
    maxResults: z.number().int().min(5).max(40).optional(),
    query: z.string().trim().max(200).optional(),
    labelId: z.string().trim().max(40).optional(),
  })
  .strict();

// Sync live messages from Gmail REST API for a connected account
gmailSyncRouter.post(
  '/admin/email/inbox/sync',
  requireAdminAuth,
  requireEmailPermission('email.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    const parsed = syncInboxSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid accountEmail is required to sync inbox.', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await syncGmailAccountInbox({
        accountEmail: parsed.data.accountEmail,
        accessToken: extractGmailToken(req),
        maxResults: parsed.data.maxResults,
        query: parsed.data.query,
        labelId: parsed.data.labelId,
        actor: { uid: admin.uid, email: admin.email, idToken: admin.idToken },
      });
      res.json(result);
    } catch (err) {
      if (err instanceof GmailSessionAuthError) {
        res.status(err.statusCode).json({
          error: err.message,
          authStatus: err.authStatus,
          accountEmail: err.accountEmail,
        });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to sync Gmail inbox.',
      });
    }
  }
);

// Fetch full message detail (sanitized HTML + plain text + attachments)
gmailSyncRouter.get(
  '/admin/email/inbox/:messageId',
  requireAdminAuth,
  requireEmailPermission('email.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    const gmailMessageId = String(req.params.messageId || '').trim();
    const accountEmail =
      typeof req.query.accountEmail === 'string' ? normalizeEmailAddress(req.query.accountEmail) : '';
    if (!gmailMessageId || !accountEmail) {
      res.status(400).json({ error: 'messageId and accountEmail query parameter are required.' });
      return;
    }

    try {
      const message = await fetchGmailMessageDetail({
        accountEmail,
        gmailMessageId,
        accessToken: extractGmailToken(req),
        actor: { uid: admin.uid, email: admin.email, idToken: admin.idToken },
      });
      res.json({ message });
    } catch (err) {
      if (err instanceof GmailSessionAuthError) {
        res.status(err.statusCode).json({
          error: err.message,
          authStatus: err.authStatus,
          accountEmail: err.accountEmail,
        });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to fetch email message.',
      });
    }
  }
);

// Securely download an email attachment via Gmail API
gmailSyncRouter.get(
  '/admin/email/inbox/:messageId/attachments/:attachmentId',
  requireAdminAuth,
  requireEmailPermission('email.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    const gmailMessageId = String(req.params.messageId || '').trim();
    const attachmentId = String(req.params.attachmentId || '').trim();
    const accountEmail =
      typeof req.query.accountEmail === 'string' ? normalizeEmailAddress(req.query.accountEmail) : '';
    const filename =
      typeof req.query.filename === 'string' && req.query.filename.trim()
        ? req.query.filename.replace(/[^a-zA-Z0-9._-]/g, '_')
        : 'attachment';
    const mimeType =
      typeof req.query.mimeType === 'string' && req.query.mimeType.trim()
        ? req.query.mimeType
        : 'application/octet-stream';

    if (!gmailMessageId || !attachmentId || !accountEmail) {
      res.status(400).json({ error: 'messageId, attachmentId, and accountEmail are required.' });
      return;
    }

    try {
      const { dataBuffer } = await downloadGmailAttachment({
        accountEmail,
        gmailMessageId,
        attachmentId,
        accessToken: extractGmailToken(req),
        actor: { uid: admin.uid, email: admin.email, idToken: admin.idToken },
      });
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(dataBuffer);
    } catch (err) {
      if (err instanceof GmailSessionAuthError) {
        res.status(err.statusCode).json({
          error: err.message,
          authStatus: err.authStatus,
          accountEmail: err.accountEmail,
        });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to download Gmail attachment.',
      });
    }
  }
);

const replyForwardSchema = z
  .object({
    accountEmail: z.string().trim().email().max(254),
    toEmail: z.string().trim().email().max(254),
    ccEmails: z.array(z.string().trim().email().max(254)).max(20).optional(),
    subject: z.string().trim().min(1).max(240),
    bodyText: z.string().trim().min(1).max(16000),
    bodyHtml: z.string().max(32000).optional(),
  })
  .strict();

// Reply within thread from explicit account
gmailSyncRouter.post(
  '/admin/email/inbox/:messageId/reply',
  requireAdminAuth,
  requireEmailPermission('email.send'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    const gmailMessageId = String(req.params.messageId || '').trim();
    const parsed = replyForwardSchema.safeParse(req.body || {});
    if (!parsed.success || !gmailMessageId) {
      res.status(400).json({ error: 'Invalid reply payload.', details: parsed.success ? undefined : parsed.error.flatten() });
      return;
    }

    try {
      const result = await dispatchReplyOrForward({
        mode: 'reply',
        gmailMessageId,
        ...parsed.data,
        accessToken: extractGmailToken(req),
        actor: { uid: admin.uid, email: admin.email, idToken: admin.idToken },
      });
      res.json(result);
    } catch (err) {
      if (err instanceof GmailSessionAuthError) {
        res.status(err.statusCode).json({
          error: err.message,
          authStatus: err.authStatus,
          accountEmail: err.accountEmail,
        });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : 'Reply failed.' });
    }
  }
);

// Forward email from explicit account
gmailSyncRouter.post(
  '/admin/email/inbox/:messageId/forward',
  requireAdminAuth,
  requireEmailPermission('email.send'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    const gmailMessageId = String(req.params.messageId || '').trim();
    const parsed = replyForwardSchema.safeParse(req.body || {});
    if (!parsed.success || !gmailMessageId) {
      res.status(400).json({ error: 'Invalid forward payload.', details: parsed.success ? undefined : parsed.error.flatten() });
      return;
    }

    try {
      const result = await dispatchReplyOrForward({
        mode: 'forward',
        gmailMessageId,
        ...parsed.data,
        accessToken: extractGmailToken(req),
        actor: { uid: admin.uid, email: admin.email, idToken: admin.idToken },
      });
      res.json(result);
    } catch (err) {
      if (err instanceof GmailSessionAuthError) {
        res.status(err.statusCode).json({
          error: err.message,
          authStatus: err.authStatus,
          accountEmail: err.accountEmail,
        });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : 'Forward failed.' });
    }
  }
);

const labelUpdateSchema = z
  .object({
    accountEmail: z.string().trim().email().max(254),
    addLabelIds: z.array(z.string().trim().max(40)).max(10).optional(),
    removeLabelIds: z.array(z.string().trim().max(40)).max(10).optional(),
    moveToTrash: z.boolean().optional(),
  })
  .strict();

// Modify Gmail labels (Read/Unread, Starred, Archive, Trash)
gmailSyncRouter.patch(
  '/admin/email/inbox/:messageId/labels',
  requireAdminAuth,
  requireEmailPermission('email.view', 'email.compose', 'email.send'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    const gmailMessageId = String(req.params.messageId || '').trim();
    const parsed = labelUpdateSchema.safeParse(req.body || {});
    if (!parsed.success || !gmailMessageId) {
      res.status(400).json({ error: 'Invalid label update payload.' });
      return;
    }

    try {
      const updated = await modifyGmailMessageLabels({
        gmailMessageId,
        ...parsed.data,
        accessToken: extractGmailToken(req),
        actor: { uid: admin.uid, email: admin.email, idToken: admin.idToken },
      });
      res.json({ message: updated });
    } catch (err) {
      if (err instanceof GmailSessionAuthError) {
        res.status(err.statusCode).json({
          error: err.message,
          authStatus: err.authStatus,
          accountEmail: err.accountEmail,
        });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update Gmail message labels.',
      });
    }
  }
);
