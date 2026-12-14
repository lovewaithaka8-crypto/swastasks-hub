import crypto from 'node:crypto';
import {
  firestoreGetDoc,
  firestoreListCollection,
  firestorePatchFields,
  firestoreQueryByField,
  firestoreSetDoc,
} from '../firestoreRest.ts';
import {
  OFFICIAL_PLATFORM_URL,
  buildAdminRouteUrl,
  buildAssignmentWorkspaceUrl,
  buildDisputeUrl,
  buildDocumentUrl,
  buildProposalUrl,
  buildPublicTaskUrl,
  buildShortUniversalUrl,
  normalizeCanonicalUrl,
} from '../../src/config/platformIdentity.ts';
import { getCachedAdminIdToken } from './messaging.ts';

export type UniversalLinkEntityType =
  | 'task'
  | 'proposal'
  | 'assignment'
  | 'document'
  | 'dispute'
  | 'withdrawal'
  | 'invitation'
  | 'admin_route'
  | 'password_reset'
  | 'email_verification';

export type UniversalLinkAccessScope =
  | 'public'
  | 'authenticated'
  | 'client_owner'
  | 'assigned_worker'
  | 'participants'
  | 'admin'
  | 'invite_token';

export type UniversalLinkStatus = 'active' | 'expired' | 'revoked' | 'consumed';

export interface UniversalLinkRecord {
  linkId: string;
  shortCode: string;
  entityType: UniversalLinkEntityType;
  entityId: string;
  targetPath: string;
  canonicalUrl: string;
  shortUrl: string;
  title?: string;
  accessScope: UniversalLinkAccessScope;
  singleUse: boolean;
  status: UniversalLinkStatus;
  expiresAt?: string;
  openedCount: number;
  lastOpenedAt?: string;
  lastResolvedBrowser?: string;
  createdByUid?: string;
  revokedByUid?: string;
  revokedAt?: string;
  revokeReason?: string;
  createdAt: string;
  updatedAt: string;
}

const SHORT_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

function generateShortCode(length = 10): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += SHORT_ALPHABET[bytes[i] % SHORT_ALPHABET.length];
  }
  return out;
}

function deterministicEntityLinkId(entityType: UniversalLinkEntityType, entityId: string): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${entityType}:${entityId}`)
    .digest('hex')
    .slice(0, 20);
  return `ulnk_${entityType}_${hash}`;
}

export function resolveEntityTargetAndCanonicalUrl(
  entityType: UniversalLinkEntityType,
  entityId: string,
  explicitTargetPath?: string
): { targetPath: string; canonicalUrl: string } {
  const cleanId = entityId.trim();
  if (explicitTargetPath && explicitTargetPath.trim().startsWith('/')) {
    const cleanPath = explicitTargetPath.trim();
    return {
      targetPath: cleanPath,
      canonicalUrl: `${OFFICIAL_PLATFORM_URL.replace(/\/+$/, '')}${cleanPath}`,
    };
  }

  switch (entityType) {
    case 'task':
      return {
        targetPath: `/tasks/${encodeURIComponent(cleanId)}`,
        canonicalUrl: buildPublicTaskUrl(cleanId),
      };
    case 'proposal':
      return {
        targetPath: `/proposals/${encodeURIComponent(cleanId)}`,
        canonicalUrl: buildProposalUrl(cleanId),
      };
    case 'assignment':
      return {
        targetPath: `/assignments/${encodeURIComponent(cleanId)}`,
        canonicalUrl: buildAssignmentWorkspaceUrl(cleanId),
      };
    case 'document':
      return {
        targetPath: `/documents/${encodeURIComponent(cleanId)}`,
        canonicalUrl: buildDocumentUrl(cleanId),
      };
    case 'dispute':
      return {
        targetPath: `/disputes/${encodeURIComponent(cleanId)}`,
        canonicalUrl: buildDisputeUrl(cleanId),
      };
    case 'withdrawal':
      return {
        targetPath: `/control-centre#/finance_control/withdrawals?ref=${encodeURIComponent(cleanId)}`,
        canonicalUrl: `${OFFICIAL_PLATFORM_URL}/control-centre#/finance_control/withdrawals?ref=${encodeURIComponent(cleanId)}`,
      };
    case 'invitation':
      return {
        targetPath: `/invitation/accept?token=${encodeURIComponent(cleanId)}`,
        canonicalUrl: `${OFFICIAL_PLATFORM_URL}/invitation/accept?token=${encodeURIComponent(cleanId)}`,
      };
    case 'admin_route': {
      const [dept, sub] = cleanId.split('/');
      const canonical = buildAdminRouteUrl(dept || 'overview', sub);
      const parsed = new URL(canonical);
      return {
        targetPath: `${parsed.pathname}${parsed.search}${parsed.hash}`,
        canonicalUrl: canonical,
      };
    }
    case 'password_reset':
      return {
        targetPath: '/forgot-password',
        canonicalUrl: `${OFFICIAL_PLATFORM_URL}/forgot-password`,
      };
    case 'email_verification':
      return {
        targetPath: '/verify-email',
        canonicalUrl: `${OFFICIAL_PLATFORM_URL}/verify-email`,
      };
  }
}

export async function ensureEntityUniversalLink(params: {
  entityType: UniversalLinkEntityType;
  entityId: string;
  targetPath?: string;
  title?: string;
  accessScope: UniversalLinkAccessScope;
  singleUse?: boolean;
  expiresAt?: string;
  createdByUid?: string;
  idToken?: string;
}): Promise<UniversalLinkRecord> {
  const linkId = deterministicEntityLinkId(params.entityType, params.entityId);
  const now = new Date().toISOString();
  const { targetPath, canonicalUrl } = resolveEntityTargetAndCanonicalUrl(
    params.entityType,
    params.entityId,
    params.targetPath
  );

  const authToken = params.idToken || getCachedAdminIdToken();
  const existing = await firestoreGetDoc('universal_links', linkId, authToken).catch(() => null);

  if (existing && typeof existing.shortCode === 'string' && existing.shortCode) {
    const shortCode = existing.shortCode;
    const shortUrl = buildShortUniversalUrl(shortCode);
    const updatedFields: Record<string, unknown> = {
      targetPath,
      canonicalUrl,
      shortUrl,
      accessScope: params.accessScope,
      ...(params.title ? { title: params.title.slice(0, 180) } : {}),
      ...(params.expiresAt ? { expiresAt: params.expiresAt } : {}),
      updatedAt: now,
    };
    const patched = authToken
      ? await firestorePatchFields('universal_links', linkId, updatedFields, authToken).catch(() => null)
      : null;
    return {
      ...(existing as unknown as UniversalLinkRecord),
      ...(patched || updatedFields),
      shortUrl,
      canonicalUrl,
      targetPath,
    } as UniversalLinkRecord;
  }

  const shortCode = generateShortCode(10);
  const shortUrl = buildShortUniversalUrl(shortCode);
  const record: UniversalLinkRecord = {
    linkId,
    shortCode,
    entityType: params.entityType,
    entityId: params.entityId.slice(0, 128),
    targetPath,
    canonicalUrl,
    shortUrl,
    ...(params.title ? { title: params.title.slice(0, 180) } : {}),
    accessScope: params.accessScope,
    singleUse: params.singleUse === true,
    status: 'active',
    ...(params.expiresAt ? { expiresAt: params.expiresAt } : {}),
    openedCount: 0,
    ...(params.createdByUid ? { createdByUid: params.createdByUid } : {}),
    createdAt: now,
    updatedAt: now,
  };

  // Note: universal_links stores zero PII so safe records remain publicly resolvable before sign-in
  if (authToken) {
    await firestoreSetDoc('universal_links', linkId, record as unknown as Record<string, unknown>, authToken);
  }
  return record;
}

export function evaluateUniversalLinkState(link: UniversalLinkRecord): {
  valid: boolean;
  code: 'active' | 'expired' | 'revoked' | 'consumed' | 'invalid';
  reason?: string;
} {
  if (link.status === 'revoked') {
    return {
      valid: false,
      code: 'revoked',
      reason: link.revokeReason || 'This link has been revoked by an administrator or owner.',
    };
  }
  if (link.status === 'consumed' && link.singleUse) {
    return {
      valid: false,
      code: 'consumed',
      reason: 'This single-use link has already been completed.',
    };
  }
  if (
    link.status === 'expired' ||
    (link.expiresAt && Number.isFinite(Date.parse(link.expiresAt)) && Date.now() > Date.parse(link.expiresAt))
  ) {
    return {
      valid: false,
      code: 'expired',
      reason: 'This link has expired. Request a new link from the SWAS TASKS workspace.',
    };
  }
  if (link.status !== 'active') {
    return {
      valid: false,
      code: 'invalid',
      reason: 'This link is no longer active.',
    };
  }
  return { valid: true, code: 'active' };
}

export async function resolveUniversalLink(params: {
  shortCode?: string;
  linkId?: string;
  entityType?: UniversalLinkEntityType;
  entityId?: string;
  browserLabel?: string;
  idToken?: string;
  trackOpen?: boolean;
}): Promise<
  | { ok: true; link: UniversalLinkRecord }
  | {
      ok: false;
      status: number;
      code: 'expired' | 'revoked' | 'consumed' | 'invalid' | 'not_found';
      error: string;
      link?: UniversalLinkRecord;
    }
> {
  const token = params.idToken || getCachedAdminIdToken();
  let rawDoc: Record<string, unknown> | null = null;

  if (params.linkId) {
    rawDoc = await firestoreGetDoc('universal_links', params.linkId.trim(), token).catch(() => null);
  } else if (params.shortCode) {
    const cleanCode = params.shortCode.trim();
    const matches = await firestoreQueryByField(
      'universal_links',
      'shortCode',
      'EQUAL',
      cleanCode,
      token,
      2
    ).catch(() => []);
    rawDoc = matches[0] || null;
  } else if (params.entityType && params.entityId) {
    const detId = deterministicEntityLinkId(params.entityType, params.entityId.trim());
    rawDoc = await firestoreGetDoc('universal_links', detId, token).catch(() => null);
    if (!rawDoc && (params.entityType === 'task' || params.entityType === 'proposal' || params.entityType === 'assignment' || params.entityType === 'document' || params.entityType === 'dispute')) {
      // Check entity exists cleanly or synthesize canonical descriptor without exposing restricted fields
      const { targetPath, canonicalUrl } = resolveEntityTargetAndCanonicalUrl(
        params.entityType,
        params.entityId.trim()
      );
      const collectionName =
        params.entityType === 'task'
          ? 'tasks'
          : params.entityType === 'proposal'
          ? 'task_proposals'
          : params.entityType === 'assignment'
          ? 'task_assignments'
          : params.entityType === 'document'
          ? 'task_documents'
          : 'disputes';
      const fallbackCollection =
        params.entityType === 'proposal'
          ? 'bids'
          : params.entityType === 'assignment'
          ? 'assignments'
          : null;
      const entityDoc =
        (await firestoreGetDoc(collectionName, params.entityId.trim(), token).catch(() => null)) ||
        (fallbackCollection
          ? await firestoreGetDoc(fallbackCollection, params.entityId.trim(), token).catch(() => null)
          : null);
      if (entityDoc) {
        const now = new Date().toISOString();
        const createdLink: UniversalLinkRecord = {
          linkId: detId,
          shortCode: generateShortCode(10),
          entityType: params.entityType,
          entityId: params.entityId.trim(),
          targetPath,
          canonicalUrl,
          shortUrl: canonicalUrl,
          title:
            typeof entityDoc.title === 'string'
              ? entityDoc.title
              : typeof entityDoc.taskTitle === 'string'
              ? entityDoc.taskTitle
              : typeof entityDoc.fileName === 'string'
              ? entityDoc.fileName
              : undefined,
          accessScope:
            params.entityType === 'task' &&
            (entityDoc.status === 'published' || entityDoc.status === 'open_for_proposals')
              ? 'public'
              : 'participants',
          singleUse: false,
          status: 'active',
          openedCount: 1,
          lastOpenedAt: now,
          lastResolvedBrowser: params.browserLabel?.slice(0, 120),
          createdAt: now,
          updatedAt: now,
        };
        return { ok: true, link: createdLink };
      }
    }
  }

  if (!rawDoc) {
    return {
      ok: false,
      status: 404,
      code: 'not_found',
      error: 'Universal link record not found or no longer exists.',
    };
  }

  const link: UniversalLinkRecord = {
    ...(rawDoc as unknown as UniversalLinkRecord),
    canonicalUrl: normalizeCanonicalUrl(String(rawDoc.canonicalUrl || ''), String(rawDoc.targetPath || '/')),
    shortUrl: buildShortUniversalUrl(String(rawDoc.shortCode || '')),
    openedCount: Number(rawDoc.openedCount || 0),
  };

  const evalResult = evaluateUniversalLinkState(link);
  if (!evalResult.valid) {
    return {
      ok: false,
      status: 410,
      code: evalResult.code === 'active' ? 'invalid' : evalResult.code,
      error: evalResult.reason || 'This link is unavailable.',
      link,
    };
  }

  if (params.trackOpen !== false && token) {
    const now = new Date().toISOString();
    const nextOpened = Number(link.openedCount || 0) + 1;
    void firestorePatchFields(
      'universal_links',
      link.linkId,
      {
        openedCount: nextOpened,
        lastOpenedAt: now,
        ...(params.browserLabel ? { lastResolvedBrowser: params.browserLabel.slice(0, 120) } : {}),
        updatedAt: now,
      },
      token
    ).catch(() => undefined);
    link.openedCount = nextOpened;
    link.lastOpenedAt = now;
  }

  return { ok: true, link };
}

export async function listUniversalLinks(idToken: string, limitCount = 200): Promise<UniversalLinkRecord[]> {
  const docs = await firestoreListCollection('universal_links', idToken, limitCount);
  return docs
    .map((d) => ({
      ...(d as unknown as UniversalLinkRecord),
      canonicalUrl: normalizeCanonicalUrl(String(d.canonicalUrl || ''), String(d.targetPath || '/')),
      shortUrl: buildShortUniversalUrl(String(d.shortCode || '')),
      openedCount: Number(d.openedCount || 0),
    }))
    .sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
}

export async function revokeUniversalLink(params: {
  linkId: string;
  adminUid: string;
  reason?: string;
  idToken: string;
}): Promise<UniversalLinkRecord | null> {
  const existing = await firestoreGetDoc('universal_links', params.linkId, params.idToken);
  if (!existing) return null;
  const now = new Date().toISOString();
  const updated = await firestorePatchFields(
    'universal_links',
    params.linkId,
    {
      status: 'revoked',
      revokedByUid: params.adminUid,
      revokedAt: now,
      revokeReason: (params.reason || 'Revoked by administrator').slice(0, 240),
      updatedAt: now,
    },
    params.idToken
  );
  return updated as unknown as UniversalLinkRecord;
}

export async function consumeUniversalLink(params: {
  linkId: string;
  idToken?: string;
}): Promise<void> {
  const token = params.idToken || getCachedAdminIdToken();
  if (!token) return;
  await firestorePatchFields(
    'universal_links',
    params.linkId,
    {
      status: 'consumed',
      updatedAt: new Date().toISOString(),
    },
    token
  ).catch(() => undefined);
}
