import crypto from 'node:crypto';
import { getAuth, type Auth, type UserRecord } from 'firebase-admin/auth';
import { getAdminApp, getAdminAuthStatus, hasAdminIamCredentials } from '../firebaseAuth.ts';
import {
  firestoreGetDoc,
  firestorePatchFields,
  firestoreQueryByField,
  firestoreSetDoc,
} from '../firestoreRest.ts';
import type { AdminPrincipal } from '../middleware/auth.ts';
import { OFFICIAL_PLATFORM_URL } from '../../src/config/platformIdentity.ts';
import { sendPlatformEmail } from './messaging.ts';

export interface LiveFirebaseAuthSnapshot {
  uid: string;
  email: string;
  emailVerified: boolean;
  disabled: boolean;
  creationTime?: string;
  lastSignInTime?: string;
  displayName?: string;
  phoneNumber?: string;
  providerIds: string[];
  checkedAt: string;
}

export interface VerificationEmailDispatchRecord {
  eventId: string;
  clientUid: string;
  recipientEmail: string;
  actionType: 'email_verification' | 'password_reset';
  status: 'queued' | 'accepted' | 'delivered' | 'bounced' | 'failed' | 'skipped_already_verified';
  provider: string;
  providerMessageId?: string;
  detail: string;
  error?: string;
  initiatedByUid: string;
  initiatedByEmail: string;
  initiatedByRole: string;
  firebaseEmailVerifiedAtAttempt: boolean;
  createdAt: string;
}

const VERIFICATION_CLIENT_COOLDOWN_MS = 60_000;
const VERIFICATION_ADMIN_WINDOW_MS = 15 * 60_000;
const VERIFICATION_ADMIN_MAX_PER_WINDOW = 15;
const clientVerificationLastAttempt = new Map<string, number>();
const adminVerificationAttempts = new Map<string, number[]>();

function checkVerificationRateLimit(clientUid: string, adminUid: string, clientLastSentIso?: string): string | null {
  const nowMs = Date.now();
  const memLast = clientVerificationLastAttempt.get(clientUid) || 0;
  const docLast = clientLastSentIso ? Date.parse(clientLastSentIso) : 0;
  const lastClientMs = Math.max(memLast, Number.isFinite(docLast) ? docLast : 0);
  if (lastClientMs > 0 && nowMs - lastClientMs < VERIFICATION_CLIENT_COOLDOWN_MS) {
    const waitSec = Math.ceil((VERIFICATION_CLIENT_COOLDOWN_MS - (nowMs - lastClientMs)) / 1000);
    return `Duplicate-send protection: A verification email was recently requested for this client. Please wait ${waitSec} seconds before retrying.`;
  }

  const recentAdmin = (adminVerificationAttempts.get(adminUid) || []).filter(
    (ts) => nowMs - ts < VERIFICATION_ADMIN_WINDOW_MS
  );
  if (recentAdmin.length >= VERIFICATION_ADMIN_MAX_PER_WINDOW) {
    adminVerificationAttempts.set(adminUid, recentAdmin);
    return `Rate limit reached: Maximum ${VERIFICATION_ADMIN_MAX_PER_WINDOW} manual verification emails per 15 minutes per administrator. Please wait before trying again.`;
  }
  return null;
}

function recordVerificationAttemptTimestamp(clientUid: string, adminUid: string): void {
  const nowMs = Date.now();
  clientVerificationLastAttempt.set(clientUid, nowMs);
  const recentAdmin = (adminVerificationAttempts.get(adminUid) || []).filter(
    (ts) => nowMs - ts < VERIFICATION_ADMIN_WINDOW_MS
  );
  recentAdmin.push(nowMs);
  adminVerificationAttempts.set(adminUid, recentAdmin);
}

async function loadPlatformLogoUrl(idToken: string): Promise<string | null> {
  try {
    const publicSettings = await firestoreGetDoc('platform_settings', 'public', idToken).catch(() => null);
    const raw = typeof publicSettings?.logoUrl === 'string' ? publicSettings.logoUrl.trim() : '';
    if (raw && /^https:\/\//i.test(raw)) {
      return raw;
    }
  } catch {
    // ignore missing logo setting
  }
  return null;
}

function getAdminAuthClientOrError():
  | { ok: true; auth: Auth }
  | { ok: false; code: string; message: string; iamRequired: boolean; httpStatus: number } {
  const status = getAdminAuthStatus();
  if (!hasAdminIamCredentials()) {
    const detail =
      status.mode === 'invalid_credential' && status.error
        ? `Firebase Admin credentials could not be loaded: ${status.error} Fix FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY (or FIREBASE_SERVICE_ACCOUNT_JSON) in Vercel Environment Variables and redeploy.`
        : 'Firebase Admin Auth credentials are not configured on this server runtime. Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY (or FIREBASE_SERVICE_ACCOUNT_JSON) in Vercel Environment Variables and grant roles/firebaseauth.admin to that service account.';
    return {
      ok: false,
      code: status.mode === 'invalid_credential' ? 'app/invalid-credential' : 'auth/missing-credentials',
      message: detail,
      iamRequired: true,
      httpStatus: 503,
    };
  }
  try {
    return { ok: true, auth: getAuth(getAdminApp()) };
  } catch (err) {
    return { ok: false, ...classifyFirebaseAdminAuthError(err) };
  }
}

function classifyFirebaseAdminAuthError(err: unknown): {
  code: string;
  message: string;
  iamRequired: boolean;
  httpStatus: number;
} {
  const obj = (err && typeof err === 'object' ? err : {}) as { code?: string; message?: string };
  const code = String(obj.code || 'auth/unknown');
  const rawMessage = String(obj.message || (err instanceof Error ? err.message : 'Firebase Auth error.'));

  if (code === 'auth/user-not-found') {
    return {
      code,
      message: 'No Firebase Authentication account was found for this UID.',
      iamRequired: false,
      httpStatus: 404,
    };
  }
  if (
    code === 'auth/internal-error' ||
    code === 'auth/insufficient-permission' ||
    code === 'app/invalid-credential' ||
    code === 'app/no-app' ||
    /identitytoolkit|PERMISSION_DENIED|403|insufficient authentication scopes|Could not load the default credentials|Unable to detect a Project Id|Error fetching access token|credential implementation|UNAUTHENTICATED/i.test(rawMessage)
  ) {
    return {
      code,
      message:
        'Firebase Admin Auth permission is not enabled for this server runtime. Grant roles/firebaseauth.admin to the server runtime identity on the Firebase project (or configure production Admin credentials on Vercel) and try again.',
      iamRequired: true,
      httpStatus: 503,
    };
  }
  return {
    code,
    message: rawMessage,
    iamRequired: false,
    httpStatus: 503,
  };
}

function mapUserRecord(u: UserRecord): LiveFirebaseAuthSnapshot {
  return {
    uid: u.uid,
    email: (u.email || '').toLowerCase(),
    emailVerified: u.emailVerified === true,
    disabled: u.disabled === true,
    creationTime: u.metadata?.creationTime || undefined,
    lastSignInTime: u.metadata?.lastSignInTime || undefined,
    displayName: u.displayName || undefined,
    phoneNumber: u.phoneNumber || undefined,
    providerIds: (u.providerData || []).map((p) => p.providerId),
    checkedAt: new Date().toISOString(),
  };
}

export async function getLiveFirebaseAuthUser(
  uid: string
): Promise<
  | { ok: true; user: LiveFirebaseAuthSnapshot }
  | { ok: false; code: string; message: string; iamRequired: boolean; httpStatus: number }
> {
  const client = getAdminAuthClientOrError();
  if (!client.ok) {
    return client;
  }
  try {
    const record = await client.auth.getUser(uid);
    return { ok: true, user: mapUserRecord(record) };
  } catch (err) {
    return { ok: false, ...classifyFirebaseAdminAuthError(err) };
  }
}

async function appendClientAuditEvent(params: {
  idToken: string;
  admin: AdminPrincipal;
  action: string;
  clientId: string;
  previousStatus?: string;
  newStatus?: string;
  reason?: string;
  result: 'success' | 'failed';
  metadata?: Record<string, unknown>;
}): Promise<string> {
  const eventId = `aud_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();
  await firestoreSetDoc(
    'activity_logs',
    eventId,
    {
      eventId,
      category: 'client',
      actorId: params.admin.uid,
      actorEmail: params.admin.email,
      actorRole: params.admin.role,
      action: params.action,
      affectedRecord: `clients/${params.clientId}`,
      previousStatus: params.previousStatus || '',
      newStatus: params.newStatus || '',
      reason: params.reason || '',
      result: params.result,
      metadata: params.metadata || {},
      createdAt: now,
    },
    params.idToken
  ).catch(() => undefined);
  return eventId;
}

export async function syncClientAuthStatus(params: {
  clientId: string;
  admin: AdminPrincipal;
}): Promise<
  | { ok: true; authUser: LiveFirebaseAuthSnapshot; client: Record<string, unknown> }
  | { ok: false; httpStatus: number; error: string; iamRequired?: boolean }
> {
  const clientDoc = await firestoreGetDoc('clients', params.clientId, params.admin.idToken);
  if (!clientDoc) {
    return { ok: false, httpStatus: 404, error: 'Client record not found.' };
  }
  const targetUid = String(clientDoc.ownerUid || params.clientId);
  const authRes = await getLiveFirebaseAuthUser(targetUid);
  if (!authRes.ok) {
    return {
      ok: false,
      httpStatus: authRes.httpStatus,
      error: authRes.message,
      iamRequired: authRes.iamRequired,
    };
  }

  // Reflect real Firebase Auth state as a read-only snapshot (never claim verified unless Firebase says true)
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = {
    emailVerified: authRes.user.emailVerified,
    emailVerifiedSyncedAt: now,
    authDisabled: authRes.user.disabled,
    updatedAt: now,
  };
  if (authRes.user.lastSignInTime) {
    patch.lastLoginAt = authRes.user.lastSignInTime;
  }

  const updated = await firestorePatchFields('clients', params.clientId, patch, params.admin.idToken);
  await firestorePatchFields(
    'users',
    targetUid,
    {
      emailVerified: authRes.user.emailVerified,
      emailVerifiedSyncedAt: now,
      ...(authRes.user.lastSignInTime ? { lastLoginAt: authRes.user.lastSignInTime } : {}),
      updatedAt: now,
    },
    params.admin.idToken
  ).catch(() => undefined);

  await appendClientAuditEvent({
    idToken: params.admin.idToken,
    admin: params.admin,
    action: 'SYNC_FIREBASE_AUTH_STATUS',
    clientId: params.clientId,
    result: 'success',
    metadata: {
      targetUid,
      emailVerified: authRes.user.emailVerified,
      lastSignInTime: authRes.user.lastSignInTime || null,
      disabled: authRes.user.disabled,
    },
  });

  return { ok: true, authUser: authRes.user, client: updated };
}

function buildBrandedVerificationEmailHtml(params: {
  recipientName: string;
  recipientEmail: string;
  actionUrl: string;
  kind: 'verify' | 'reset';
  logoUrl?: string | null;
}): { subject: string; html: string; text: string } {
  const isVerify = params.kind === 'verify';
  const escape = (v: string) =>
    v
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  const safeName = escape(params.recipientName || 'Client');
  const safeEmail = escape(params.recipientEmail || '');
  const safeUrl = escape(params.actionUrl);
  const safeLogoUrl =
    params.logoUrl && /^https:\/\//i.test(params.logoUrl) ? escape(params.logoUrl) : null;

  const subject = isVerify
    ? 'SWAS TASKS – Verify Your Email Address'
    : 'SWAS TASKS – Reset Your Password';
  const badgeText = isVerify ? 'EMAIL VERIFICATION REQUIRED' : 'PASSWORD RESET REQUEST';
  const heading = isVerify
    ? 'Verify Your Email Address'
    : 'Reset Your Password';
  const greeting = isVerify ? 'Dear Client,' : `Hello ${safeName},`;
  const plainGreeting = isVerify ? 'Dear Client,' : `Hello ${params.recipientName || 'Client'},`;
  const bodyLead = isVerify
    ? 'An administrator initiated a fresh Firebase email verification link for your SWAS TASKS client account. Confirm your email address below to protect your identity and enable full account access.'
    : 'A password reset link was requested for your SWAS TASKS client account. Click the button below to choose a new password securely.';
  const ctaLabel = isVerify ? 'VERIFY MY EMAIL' : 'RESET MY PASSWORD';

  const logoBlock = safeLogoUrl
    ? `<img src="${safeLogoUrl}" alt="SWAS TASKS" style="max-height:42px;width:auto;display:block;margin:0 auto 12px;" />`
    : `<div style="display:inline-block;padding:8px 14px;border-radius:8px;background:rgba(56,189,248,0.12);border:1px solid rgba(56,189,248,0.35);margin-bottom:10px;">
         <span style="font-size:15px;font-weight:800;letter-spacing:0.14em;color:#38BDF8;">SWAS</span>
         <span style="font-size:15px;font-weight:800;letter-spacing:0.14em;color:#00D98B;">&nbsp;TASKS</span>
       </div>`;

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1.0" />
    <title>${escape(subject)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#050A12;font-family:Arial,Helvetica,sans-serif;color:#E2E8F0;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#050A12;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background-color:#0A1424;border:1px solid #1E324D;border-radius:14px;overflow:hidden;">
            <tr>
              <td align="center" style="background-color:#07101D;padding:28px 28px 22px;border-bottom:1px solid #172B46;">
                ${logoBlock}
                <div style="font-size:20px;font-weight:700;letter-spacing:0.08em;color:#FFFFFF;">SWAS TASKS</div>
                <div style="font-size:12px;color:#38BDF8;margin-top:4px;letter-spacing:0.04em;">Work Smart. Earn with Confidence.</div>
              </td>
            </tr>
            <tr>
              <td style="padding:30px 28px 24px;">
                <div style="display:inline-block;padding:4px 10px;border-radius:4px;background-color:rgba(56,189,248,0.12);border:1px solid rgba(56,189,248,0.3);color:#38BDF8;font-size:10px;font-weight:700;letter-spacing:0.08em;margin-bottom:14px;">
                  ${badgeText}
                </div>
                <h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;color:#FFFFFF;font-weight:700;">${heading}</h1>
                <p style="margin:0 0 14px;font-size:14px;line-height:1.65;color:#E2E8F0;font-weight:600;">${greeting}</p>
                <p style="margin:0 0 14px;font-size:14px;line-height:1.65;color:#CBD5E1;">${bodyLead}</p>
                ${
                  safeEmail
                    ? `<p style="margin:0 0 22px;font-size:13px;line-height:1.5;color:#94A3B8;">Registered account email: <strong style="color:#38BDF8;">${safeEmail}</strong></p>`
                    : ''
                }
                <table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 0 24px;">
                  <tr>
                    <td align="center" style="border-radius:8px;background-color:#00D98B;">
                      <a href="${safeUrl}" style="display:inline-block;padding:13px 28px;font-size:14px;font-weight:700;letter-spacing:0.04em;color:#050A12;text-decoration:none;border-radius:8px;">${ctaLabel}</a>
                    </td>
                  </tr>
                </table>
                <div style="padding:14px 16px;background-color:#060D18;border:1px solid #1E324D;border-radius:8px;margin-bottom:20px;">
                  <div style="font-size:11px;font-weight:700;color:#94A3B8;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:6px;">
                    Fallback Verification Link
                  </div>
                  <div style="font-size:11px;color:#64748B;margin-bottom:6px;">
                    If the button above does not open in your email app, copy and paste this secure link into your browser:
                  </div>
                  <a href="${safeUrl}" style="font-size:12px;line-height:1.5;color:#38BDF8;word-break:break-all;text-decoration:underline;">${safeUrl}</a>
                </div>
                <p style="margin:0;font-size:12px;line-height:1.6;color:#94A3B8;">
                  This secure Firebase Authentication link works on desktop and mobile browsers and expires automatically for your protection. If you did not expect this email, you can safely ignore it or contact <a href="mailto:sswastasksorg@gmail.com" style="color:#00D98B;text-decoration:none;">sswastasksorg@gmail.com</a>.
                </p>
              </td>
            </tr>
            <tr>
              <td style="background-color:#07101D;padding:18px 28px;border-top:1px solid #172B46;">
                <p style="margin:0;font-size:11px;line-height:1.6;color:#64748B;">
                  Official Portal: <a href="${OFFICIAL_PLATFORM_URL}" style="color:#38BDF8;text-decoration:none;">${OFFICIAL_PLATFORM_URL}</a><br />
                  &copy; ${new Date().getUTCFullYear()} SWAS TASKS. All rights reserved.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const text = [
    'SWAS TASKS – Work Smart. Earn with Confidence.',
    '',
    plainGreeting,
    '',
    bodyLead,
    ...(params.recipientEmail ? [`Account email: ${params.recipientEmail}`] : []),
    '',
    `${ctaLabel}: ${params.actionUrl}`,
    '',
    'If the button does not work in your email application, copy and paste the link above directly into your browser.',
    'This link expires automatically for your security. If you did not expect this email, contact sswastasksorg@gmail.com.',
    `Official Portal: ${OFFICIAL_PLATFORM_URL}`,
  ].join('\n');

  return { subject, html, text };
}

export async function resendClientFirebaseVerificationEmail(params: {
  clientId: string;
  admin: AdminPrincipal;
  reason?: string;
}): Promise<{
  ok: boolean;
  httpStatus: number;
  sent: boolean;
  alreadyVerified: boolean;
  emailVerified: boolean;
  status: VerificationEmailDispatchRecord['status'];
  provider: string;
  providerMessageId?: string;
  message: string;
  iamRequired?: boolean;
}> {
  const clientDoc = await firestoreGetDoc('clients', params.clientId, params.admin.idToken);
  if (!clientDoc) {
    return {
      ok: false,
      httpStatus: 404,
      sent: false,
      alreadyVerified: false,
      emailVerified: false,
      status: 'failed',
      provider: 'none',
      message: 'Client record not found.',
    };
  }

  const targetUid = String(clientDoc.ownerUid || params.clientId);
  const recipientName = String(clientDoc.name || clientDoc.companyName || 'Client');
  const now = new Date().toISOString();

  // 1. Always read the real Firebase Auth record via Admin SDK (never trust Firestore)
  const authRes = await getLiveFirebaseAuthUser(targetUid);
  if (!authRes.ok) {
    await appendClientAuditEvent({
      idToken: params.admin.idToken,
      admin: params.admin,
      action: 'RESEND_FIREBASE_VERIFICATION_EMAIL',
      clientId: params.clientId,
      result: 'failed',
      reason: params.reason || 'Manual verification email resend requested',
      metadata: {
        targetUid,
        recipientEmail: String(clientDoc.email || ''),
        status: 'failed',
        errorCode: authRes.code,
        detail: authRes.message,
      },
    });
    return {
      ok: false,
      httpStatus: authRes.httpStatus,
      sent: false,
      alreadyVerified: false,
      emailVerified: false,
      status: 'failed',
      provider: 'firebase_admin_auth',
      message: authRes.message,
      iamRequired: authRes.iamRequired,
    };
  }

  const authUser = authRes.user;
  if (!authUser.email) {
    return {
      ok: false,
      httpStatus: 400,
      sent: false,
      alreadyVerified: false,
      emailVerified: false,
      status: 'failed',
      provider: 'firebase_admin_auth',
      message: 'Firebase Auth user has no email address associated with this UID.',
    };
  }

  // 1b. Confirm client record email matches Firebase Authentication email for this UID
  const recordedClientEmail =
    typeof clientDoc.email === 'string' ? clientDoc.email.trim().toLowerCase() : '';
  if (recordedClientEmail && recordedClientEmail !== authUser.email.toLowerCase()) {
    const mismatchMsg = `Email mismatch blocked: client record email (${recordedClientEmail}) does not match Firebase Authentication email (${authUser.email}) for UID ${targetUid}. Sync or review this account before sending.`;
    await appendClientAuditEvent({
      idToken: params.admin.idToken,
      admin: params.admin,
      action: 'RESEND_FIREBASE_VERIFICATION_EMAIL',
      clientId: params.clientId,
      result: 'failed',
      reason: mismatchMsg,
      metadata: {
        targetUid,
        recordedClientEmail,
        firebaseAuthEmail: authUser.email,
        status: 'failed',
        errorCode: 'client_email_mismatch',
      },
    });
    return {
      ok: false,
      httpStatus: 409,
      sent: false,
      alreadyVerified: false,
      emailVerified: authUser.emailVerified,
      status: 'failed',
      provider: 'firebase_admin_auth',
      message: mismatchMsg,
    };
  }

  // 2. If already verified in Firebase Auth, skip sending unnecessary email and sync both collections
  if (authUser.emailVerified) {
    await firestorePatchFields(
      'clients',
      params.clientId,
      {
        emailVerified: true,
        emailVerifiedSyncedAt: now,
        updatedAt: now,
      },
      params.admin.idToken
    ).catch(() => undefined);
    await firestorePatchFields(
      'users',
      targetUid,
      {
        emailVerified: true,
        emailVerifiedSyncedAt: now,
        updatedAt: now,
      },
      params.admin.idToken
    ).catch(() => undefined);

    await appendClientAuditEvent({
      idToken: params.admin.idToken,
      admin: params.admin,
      action: 'RESEND_FIREBASE_VERIFICATION_EMAIL',
      clientId: params.clientId,
      result: 'success',
      reason: params.reason || 'Skipped: already verified in Firebase Authentication',
      metadata: {
        targetUid,
        recipientEmail: authUser.email,
        status: 'skipped_already_verified',
        firebaseEmailVerified: true,
      },
    });

    return {
      ok: true,
      httpStatus: 200,
      sent: false,
      alreadyVerified: true,
      emailVerified: true,
      status: 'skipped_already_verified',
      provider: 'firebase_auth',
      message: `Email address ${authUser.email} is already verified in Firebase Authentication. No unnecessary verification email was sent.`,
    };
  }

  // 2b. Per-client cooldown & per-admin rate limiting before generating a fresh link
  const rateLimitError = checkVerificationRateLimit(
    targetUid,
    params.admin.uid,
    typeof clientDoc.lastVerificationSentAt === 'string' ? clientDoc.lastVerificationSentAt : undefined
  );
  if (rateLimitError) {
    await appendClientAuditEvent({
      idToken: params.admin.idToken,
      admin: params.admin,
      action: 'RESEND_FIREBASE_VERIFICATION_EMAIL',
      clientId: params.clientId,
      result: 'failed',
      reason: rateLimitError,
      metadata: {
        targetUid,
        recipientEmail: authUser.email,
        status: 'failed',
        errorCode: 'rate_limited',
      },
    });
    return {
      ok: false,
      httpStatus: 429,
      sent: false,
      alreadyVerified: false,
      emailVerified: false,
      status: 'failed',
      provider: 'rate_limiter',
      message: rateLimitError,
    };
  }

  // 3. Generate fresh Firebase email verification action link using Admin SDK (kept strictly server-side!)
  let actionLink: string;
  const authClient = getAdminAuthClientOrError();
  if (!authClient.ok) {
    await appendClientAuditEvent({
      idToken: params.admin.idToken,
      admin: params.admin,
      action: 'RESEND_FIREBASE_VERIFICATION_EMAIL',
      clientId: params.clientId,
      result: 'failed',
      reason: params.reason || 'Firebase Admin Auth unavailable',
      metadata: {
        targetUid,
        recipientEmail: authUser.email,
        status: 'failed',
        errorCode: authClient.code,
        detail: authClient.message,
      },
    });
    return {
      ok: false,
      httpStatus: authClient.httpStatus,
      sent: false,
      alreadyVerified: false,
      emailVerified: false,
      status: 'failed',
      provider: 'firebase_admin_auth',
      message: authClient.message,
      iamRequired: authClient.iamRequired,
    };
  }
  try {
    actionLink = await authClient.auth.generateEmailVerificationLink(authUser.email, {
      url: `${OFFICIAL_PLATFORM_URL}/verify-email`,
      handleCodeInApp: false,
    });
  } catch (err) {
    const classified = classifyFirebaseAdminAuthError(err);
    await appendClientAuditEvent({
      idToken: params.admin.idToken,
      admin: params.admin,
      action: 'RESEND_FIREBASE_VERIFICATION_EMAIL',
      clientId: params.clientId,
      result: 'failed',
      reason: params.reason || 'Failed to generate Firebase verification link',
      metadata: {
        targetUid,
        recipientEmail: authUser.email,
        status: 'failed',
        errorCode: classified.code,
        detail: classified.message,
      },
    });
    return {
      ok: false,
      httpStatus: classified.httpStatus,
      sent: false,
      alreadyVerified: false,
      emailVerified: false,
      status: 'failed',
      provider: 'firebase_admin_auth',
      message: classified.message,
      iamRequired: classified.iamRequired,
    };
  }

  // 4. Send via configured transactional email provider with branded dark-navy HTML template
  const logoUrl = await loadPlatformLogoUrl(params.admin.idToken);
  const content = buildBrandedVerificationEmailHtml({
    recipientName,
    recipientEmail: authUser.email,
    actionUrl: actionLink,
    kind: 'verify',
    logoUrl,
  });

  const emailRes = await sendPlatformEmail({
    toEmail: authUser.email,
    recipientName,
    recipientUid: targetUid,
    recipientType: 'client',
    scope: 'public_website',
    department: 'client_management',
    eventType: 'email_verification',
    subject: content.subject,
    title: 'Verify Your Email Address',
    greeting: 'Dear Client,',
    bodyHtml: content.html,
    preRenderedHtml: content.html,
    bodyText: content.text,
    ctaLabel: 'VERIFY MY EMAIL',
    ctaUrl: actionLink,
    sourceRecord: `clients/${params.clientId}`,
    triggeredByUid: params.admin.uid,
    triggeredByEmail: params.admin.email,
    idToken: params.admin.idToken,
    idempotencyKey: `admin_verify_${targetUid}_${now.slice(0, 16)}`,
  });
  const delivery = emailRes.delivery;
  if (delivery.sent) {
    recordVerificationAttemptTimestamp(targetUid, params.admin.uid);
  }

  // Distinguish queued / accepted / delivered / bounced / failed accurately
  const normalizedStatus: VerificationEmailDispatchRecord['status'] =
    delivery.status === 'delivered'
      ? 'delivered'
      : delivery.status === 'accepted'
      ? 'accepted'
      : delivery.status === 'scheduled' || delivery.status === 'deferred'
      ? 'queued'
      : delivery.status === 'bounced'
      ? 'bounced'
      : 'failed';

  // 5. Record attempt timestamp & provider status on client doc (NEVER flip emailVerified to true!)
  await firestorePatchFields(
    'clients',
    params.clientId,
    {
      emailVerified: false,
      lastVerificationSentAt: now,
      lastVerificationStatus: normalizedStatus,
      lastVerificationProvider: delivery.provider || 'unconfigured',
      lastVerificationMessageId: delivery.providerMessageId || '',
      updatedAt: now,
    },
    params.admin.idToken
  ).catch(() => undefined);

  await appendClientAuditEvent({
    idToken: params.admin.idToken,
    admin: params.admin,
    action: 'RESEND_FIREBASE_VERIFICATION_EMAIL',
    clientId: params.clientId,
    result: delivery.sent ? 'success' : 'failed',
    reason: params.reason || 'Manual administrator verification email request',
    metadata: {
      targetUid,
      recipientEmail: authUser.email,
      status: normalizedStatus,
      provider: delivery.provider || 'unconfigured',
      providerMessageId: delivery.providerMessageId || null,
      detail: delivery.detail || delivery.error || '',
      firebaseEmailVerifiedAtAttempt: false,
    },
  });

  if (!delivery.sent) {
    return {
      ok: false,
      httpStatus: 503,
      sent: false,
      alreadyVerified: false,
      emailVerified: false,
      status: normalizedStatus,
      provider: delivery.provider || 'unconfigured',
      providerMessageId: delivery.providerMessageId,
      message:
        delivery.error ||
        delivery.detail ||
        'Verification link was generated, but the email provider is not configured or could not send the message.',
    };
  }

  return {
    ok: true,
    httpStatus: 200,
    sent: true,
    alreadyVerified: false,
    emailVerified: false,
    status: normalizedStatus,
    provider: delivery.provider || 'resend',
    providerMessageId: delivery.providerMessageId,
    message:
      normalizedStatus === 'accepted'
        ? `Verification email request accepted by ${delivery.provider} for ${authUser.email} (not yet confirmed delivered).`
        : `Verification email ${normalizedStatus} via ${delivery.provider} for ${authUser.email}.`,
  };
}

export async function sendClientPasswordResetEmail(params: {
  clientId: string;
  admin: AdminPrincipal;
  reason?: string;
}): Promise<{
  ok: boolean;
  httpStatus: number;
  sent: boolean;
  status: VerificationEmailDispatchRecord['status'];
  provider: string;
  providerMessageId?: string;
  message: string;
  iamRequired?: boolean;
}> {
  const clientDoc = await firestoreGetDoc('clients', params.clientId, params.admin.idToken);
  if (!clientDoc) {
    return {
      ok: false,
      httpStatus: 404,
      sent: false,
      status: 'failed',
      provider: 'none',
      message: 'Client record not found.',
    };
  }

  const targetUid = String(clientDoc.ownerUid || params.clientId);
  const recipientName = String(clientDoc.name || clientDoc.companyName || 'Client');
  const authRes = await getLiveFirebaseAuthUser(targetUid);
  if (!authRes.ok) {
    await appendClientAuditEvent({
      idToken: params.admin.idToken,
      admin: params.admin,
      action: 'SEND_CLIENT_PASSWORD_RESET',
      clientId: params.clientId,
      result: 'failed',
      reason: params.reason || 'Password reset email failed',
      metadata: { targetUid, errorCode: authRes.code, detail: authRes.message },
    });
    return {
      ok: false,
      httpStatus: authRes.httpStatus,
      sent: false,
      status: 'failed',
      provider: 'firebase_admin_auth',
      message: authRes.message,
      iamRequired: authRes.iamRequired,
    };
  }

  let resetLink: string;
  const resetAuthClient = getAdminAuthClientOrError();
  if (!resetAuthClient.ok) {
    return {
      ok: false,
      httpStatus: resetAuthClient.httpStatus,
      sent: false,
      status: 'failed',
      provider: 'firebase_admin_auth',
      message: resetAuthClient.message,
      iamRequired: resetAuthClient.iamRequired,
    };
  }
  try {
    resetLink = await resetAuthClient.auth.generatePasswordResetLink(authRes.user.email, {
      url: `${OFFICIAL_PLATFORM_URL}/login`,
      handleCodeInApp: false,
    });
  } catch (err) {
    const classified = classifyFirebaseAdminAuthError(err);
    return {
      ok: false,
      httpStatus: classified.httpStatus,
      sent: false,
      status: 'failed',
      provider: 'firebase_admin_auth',
      message: classified.message,
      iamRequired: classified.iamRequired,
    };
  }

  const logoUrl = await loadPlatformLogoUrl(params.admin.idToken);
  const content = buildBrandedVerificationEmailHtml({
    recipientName,
    recipientEmail: authRes.user.email,
    actionUrl: resetLink,
    kind: 'reset',
    logoUrl,
  });
  const emailRes = await sendPlatformEmail({
    toEmail: authRes.user.email,
    recipientName,
    recipientUid: targetUid,
    recipientType: 'client',
    scope: 'public_website',
    department: 'client_management',
    eventType: 'password_reset',
    subject: content.subject,
    title: 'Reset Your Password',
    bodyHtml: content.html,
    preRenderedHtml: content.html,
    bodyText: content.text,
    ctaLabel: 'RESET MY PASSWORD',
    ctaUrl: resetLink,
    sourceRecord: `clients/${params.clientId}`,
    triggeredByUid: params.admin.uid,
    triggeredByEmail: params.admin.email,
    idToken: params.admin.idToken,
    idempotencyKey: `admin_pwreset_${targetUid}_${new Date().toISOString().slice(0, 16)}`,
  });
  const delivery = emailRes.delivery;

  const normalizedStatus: VerificationEmailDispatchRecord['status'] =
    delivery.status === 'delivered'
      ? 'delivered'
      : delivery.status === 'accepted'
      ? 'accepted'
      : delivery.status === 'scheduled' || delivery.status === 'deferred'
      ? 'queued'
      : delivery.status === 'bounced'
      ? 'bounced'
      : 'failed';

  await appendClientAuditEvent({
    idToken: params.admin.idToken,
    admin: params.admin,
    action: 'SEND_CLIENT_PASSWORD_RESET',
    clientId: params.clientId,
    result: delivery.sent ? 'success' : 'failed',
    reason: params.reason || 'Manual administrator password reset email',
    metadata: {
      targetUid,
      recipientEmail: authRes.user.email,
      status: normalizedStatus,
      provider: delivery.provider || 'unconfigured',
      providerMessageId: delivery.providerMessageId || null,
      detail: delivery.detail || delivery.error || '',
    },
  });

  return {
    ok: delivery.sent,
    httpStatus: delivery.sent ? 200 : 503,
    sent: delivery.sent,
    status: normalizedStatus,
    provider: delivery.provider || 'unconfigured',
    providerMessageId: delivery.providerMessageId,
    message: delivery.sent
      ? `Password reset email ${normalizedStatus} via ${delivery.provider} for ${authRes.user.email}.`
      : delivery.error || delivery.detail || 'Password reset email could not be delivered.',
  };
}

export async function updateClientPermittedProfile(params: {
  clientId: string;
  admin: AdminPrincipal;
  updates: {
    name?: string;
    companyName?: string;
    phone?: string;
    country?: string;
    region?: string;
    town?: string;
    accountTier?: 'individual' | 'business' | 'enterprise';
    businessDescription?: string;
  };
  reason: string;
}): Promise<Record<string, unknown>> {
  const existing = await firestoreGetDoc('clients', params.clientId, params.admin.idToken);
  if (!existing) {
    throw new Error('Client record not found.');
  }
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = { updatedAt: now };
  if (params.updates.name !== undefined) patch.name = params.updates.name.trim().slice(0, 140);
  if (params.updates.companyName !== undefined) patch.companyName = params.updates.companyName.trim().slice(0, 160);
  if (params.updates.phone !== undefined) {
    patch.phone = params.updates.phone.trim().slice(0, 32);
    patch.phoneNumber = params.updates.phone.trim().slice(0, 32);
  }
  if (params.updates.country !== undefined) patch.country = params.updates.country.trim().slice(0, 80);
  if (params.updates.region !== undefined) patch.region = params.updates.region.trim().slice(0, 80);
  if (params.updates.town !== undefined) patch.town = params.updates.town.trim().slice(0, 80);
  if (params.updates.accountTier !== undefined) patch.accountTier = params.updates.accountTier;
  if (params.updates.businessDescription !== undefined) {
    patch.businessDescription = params.updates.businessDescription.trim().slice(0, 800);
  }

  const updated = await firestorePatchFields('clients', params.clientId, patch, params.admin.idToken);
  await appendClientAuditEvent({
    idToken: params.admin.idToken,
    admin: params.admin,
    action: 'UPDATE_CLIENT_PROFILE',
    clientId: params.clientId,
    result: 'success',
    reason: params.reason,
    metadata: {
      changedFields: Object.keys(params.updates),
    },
  });
  return updated;
}

export async function addClientInternalNote(params: {
  clientId: string;
  admin: AdminPrincipal;
  note: string;
}): Promise<{ noteId: string; internalNotes: Record<string, unknown>[] }> {
  const existing = await firestoreGetDoc('clients', params.clientId, params.admin.idToken);
  if (!existing) {
    throw new Error('Client record not found.');
  }
  const prevNotes = Array.isArray(existing.internalNotes)
    ? (existing.internalNotes as Record<string, unknown>[])
    : [];
  const noteId = `cnote_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const now = new Date().toISOString();
  const nextNote = {
    noteId,
    body: params.note.trim().slice(0, 1000),
    authorUid: params.admin.uid,
    authorEmail: params.admin.email,
    authorRole: params.admin.role,
    createdAt: now,
  };
  // Keep compact array (max 50 notes) for Firestore doc size & quota efficiency
  const internalNotes = [nextNote, ...prevNotes].slice(0, 50);

  await firestorePatchFields(
    'clients',
    params.clientId,
    { internalNotes, updatedAt: now },
    params.admin.idToken
  );
  await appendClientAuditEvent({
    idToken: params.admin.idToken,
    admin: params.admin,
    action: 'ADD_CLIENT_INTERNAL_NOTE',
    clientId: params.clientId,
    result: 'success',
    reason: 'Internal administrative note recorded',
    metadata: { noteId },
  });

  return { noteId, internalNotes };
}

export async function getClientVerificationAndActivityHistory(
  clientId: string,
  idToken: string
): Promise<{ events: Record<string, unknown>[] }> {
  const rows = await firestoreQueryByField(
    'activity_logs',
    'affectedRecord',
    'EQUAL',
    `clients/${clientId}`,
    idToken,
    100
  ).catch(() => []);
  rows.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return { events: rows.slice(0, 50) };
}
