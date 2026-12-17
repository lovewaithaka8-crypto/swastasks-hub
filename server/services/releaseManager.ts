import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  firestoreGetDoc,
  firestoreListCollection,
  firestoreSetDoc,
} from '../firestoreRest.ts';
import { GENERATED_VERSION } from '../generated-version.ts';
import { fetchVercelSyncStatus } from './systemSync.ts';

export type DeploymentStatusState =
  | 'READY'
  | 'BUILDING'
  | 'ERROR'
  | 'CANCELED'
  | 'ROLLED_BACK';

export interface FailedDeploymentEntry {
  deploymentId: string;
  commitSha: string | null;
  branch: string;
  state: string;
  createdAt: string;
  reason: string;
}

export interface ReleaseRollbackEntry {
  rollbackId: string;
  targetDeploymentId: string;
  targetVersion: string;
  previousVersion: string;
  actorEmail: string;
  status: string;
  timestamp: string;
  note: string;
}

export interface ReleaseManifestConfig {
  currentVersion: string;
  previousVersion: string | null;
  deploymentDate: string;
  commitSha: string | null;
  branch: string;
  deploymentStatus: DeploymentStatusState;
  releaseNotes: string;
  publishedByEmail: string;
  vercelDeploymentId: string | null;
  failedDeployments: FailedDeploymentEntry[];
  rollbackHistory: ReleaseRollbackEntry[];
}

export interface SystemReleaseRecord {
  releaseId: string;
  version: string;
  previousVersion: string | null;
  commitSha: string | null;
  branch: string;
  deploymentStatus: DeploymentStatusState;
  deploymentDate: string;
  releaseNotes: string;
  source: 'build' | 'vercel_sync' | 'manual_publish' | 'rollback';
  vercelDeploymentId: string | null;
  publishedByUid: string;
  publishedByEmail: string;
  createdAt: string;
}

export interface PublicSystemVersionPayload {
  version: string;
  builtAt: string;
  commitSha: string | null;
  branch: string;
  releaseNotes: string;
  deploymentDate: string;
  deploymentStatus: DeploymentStatusState;
  previousVersion: string | null;
}

export function readPackagedVersionInfo(): {
  version: string;
  builtAt: string;
  commitSha: string | null;
  branch: string;
} {
  const candidates = [
    path.resolve(process.cwd(), 'dist', 'version.json'),
    path.resolve(process.cwd(), 'server', 'generated-version.json'),
  ];

  for (const file of candidates) {
    try {
      if (fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as {
          version?: string;
          builtAt?: string;
          commitSha?: string | null;
          branch?: string;
        };
        if (parsed.version && parsed.version.trim()) {
          return {
            version:
              process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) || parsed.version.trim(),
            builtAt: parsed.builtAt || GENERATED_VERSION.builtAt || new Date().toISOString(),
            commitSha:
              process.env.VERCEL_GIT_COMMIT_SHA ||
              parsed.commitSha ||
              GENERATED_VERSION.commitSha ||
              null,
            branch:
              process.env.VERCEL_GIT_COMMIT_REF ||
              parsed.branch ||
              GENERATED_VERSION.branch ||
              'main',
          };
        }
      }
    } catch {
      // fall through to bundled generated version
    }
  }

  return {
    version:
      process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ||
      GENERATED_VERSION.version ||
      process.env.npm_package_version ||
      '1.0.0',
    builtAt: GENERATED_VERSION.builtAt || new Date().toISOString(),
    commitSha: process.env.VERCEL_GIT_COMMIT_SHA || GENERATED_VERSION.commitSha || null,
    branch: process.env.VERCEL_GIT_COMMIT_REF || GENERATED_VERSION.branch || 'main',
  };
}

function normalizeManifestFromDoc(
  doc: Record<string, unknown> | null,
  fallback: ReturnType<typeof readPackagedVersionInfo>
): ReleaseManifestConfig | null {
  if (!doc || typeof doc.config !== 'object' || !doc.config) return null;
  const cfg = doc.config as Record<string, unknown>;
  const currentVersion = String(cfg.currentVersion || '').trim();
  if (!currentVersion) return null;

  const statusRaw = String(cfg.deploymentStatus || 'READY').toUpperCase();
  const deploymentStatus: DeploymentStatusState =
    statusRaw === 'BUILDING' ||
    statusRaw === 'ERROR' ||
    statusRaw === 'CANCELED' ||
    statusRaw === 'ROLLED_BACK'
      ? (statusRaw as DeploymentStatusState)
      : 'READY';

  return {
    currentVersion,
    previousVersion:
      typeof cfg.previousVersion === 'string' && cfg.previousVersion.trim()
        ? cfg.previousVersion.trim()
        : null,
    deploymentDate:
      typeof cfg.deploymentDate === 'string' && cfg.deploymentDate.trim()
        ? cfg.deploymentDate
        : fallback.builtAt,
    commitSha:
      typeof cfg.commitSha === 'string' && cfg.commitSha.trim()
        ? cfg.commitSha.trim()
        : null,
    branch:
      typeof cfg.branch === 'string' && cfg.branch.trim()
        ? cfg.branch.trim()
        : fallback.branch,
    deploymentStatus,
    releaseNotes:
      typeof cfg.releaseNotes === 'string' ? cfg.releaseNotes : '',
    publishedByEmail:
      typeof cfg.publishedByEmail === 'string' ? cfg.publishedByEmail : 'system',
    vercelDeploymentId:
      typeof cfg.vercelDeploymentId === 'string' && cfg.vercelDeploymentId.trim()
        ? cfg.vercelDeploymentId.trim()
        : null,
    failedDeployments: Array.isArray(cfg.failedDeployments)
      ? (cfg.failedDeployments as FailedDeploymentEntry[])
      : [],
    rollbackHistory: Array.isArray(cfg.rollbackHistory)
      ? (cfg.rollbackHistory as ReleaseRollbackEntry[])
      : [],
  };
}

export async function getPublicSystemVersionPayload(): Promise<PublicSystemVersionPayload> {
  const packaged = readPackagedVersionInfo();
  const manifestDoc = await firestoreGetDoc('platform_settings', 'release_manifest').catch(
    () => null
  );
  const manifest = normalizeManifestFromDoc(manifestDoc, packaged);

  // Only propagate READY production releases from the centralized manifest.
  // If a newer runtime build was deployed directly via CI/Vercel after the last manifest write,
  // the packaged version automatically takes precedence so clients see it immediately.
  if (manifest && manifest.deploymentStatus === 'READY') {
    const manifestMs = Date.parse(manifest.deploymentDate) || 0;
    const packagedMs = Date.parse(packaged.builtAt) || 0;
    const useManifestVersion = manifestMs >= packagedMs;
    return {
      version: useManifestVersion ? manifest.currentVersion : packaged.version,
      builtAt: packaged.builtAt,
      commitSha: (useManifestVersion ? manifest.commitSha : packaged.commitSha) || packaged.commitSha,
      branch: (useManifestVersion ? manifest.branch : packaged.branch) || packaged.branch,
      releaseNotes:
        manifest.releaseNotes || 'Platform updates and security enhancements are live.',
      deploymentDate: useManifestVersion ? manifest.deploymentDate : packaged.builtAt,
      deploymentStatus: 'READY',
      previousVersion: manifest.previousVersion,
    };
  }

  return {
    version: packaged.version,
    builtAt: packaged.builtAt,
    commitSha: packaged.commitSha,
    branch: packaged.branch,
    releaseNotes: 'Production build active.',
    deploymentDate: packaged.builtAt,
    deploymentStatus: 'READY',
    previousVersion: manifest?.previousVersion || null,
  };
}

export async function getAdminReleasesOverview(adminIdToken: string): Promise<{
  runtime: ReturnType<typeof readPackagedVersionInfo>;
  manifest: ReleaseManifestConfig;
  releases: SystemReleaseRecord[];
}> {
  const runtime = readPackagedVersionInfo();
  const [manifestDoc, releaseDocs] = await Promise.all([
    firestoreGetDoc('platform_settings', 'release_manifest', adminIdToken).catch(() => null),
    firestoreListCollection('system_releases', adminIdToken).catch(() => []),
  ]);

  const manifest: ReleaseManifestConfig =
    normalizeManifestFromDoc(manifestDoc, runtime) || {
      currentVersion: runtime.version,
      previousVersion: null,
      deploymentDate: runtime.builtAt,
      commitSha: runtime.commitSha,
      branch: runtime.branch,
      deploymentStatus: 'READY',
      releaseNotes: 'Initial verified production build.',
      publishedByEmail: 'system',
      vercelDeploymentId: null,
      failedDeployments: [],
      rollbackHistory: [],
    };

  const releases = (releaseDocs as unknown as SystemReleaseRecord[]).sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );

  return { runtime, manifest, releases };
}

export async function publishVerifiedRelease(params: {
  adminUid: string;
  adminEmail: string;
  adminIdToken: string;
  version?: string;
  commitSha?: string | null;
  branch?: string;
  releaseNotes: string;
  vercelDeploymentId?: string | null;
  source?: 'build' | 'vercel_sync' | 'manual_publish';
}): Promise<{ manifest: ReleaseManifestConfig; release: SystemReleaseRecord }> {
  const runtime = readPackagedVersionInfo();
  const existingDoc = await firestoreGetDoc(
    'platform_settings',
    'release_manifest',
    params.adminIdToken
  ).catch(() => null);
  const existing = normalizeManifestFromDoc(existingDoc, runtime);

  const nextVersion = (params.version || runtime.version).trim();
  const nextCommit =
    (params.commitSha !== undefined ? params.commitSha : runtime.commitSha) || null;
  const nextBranch = (params.branch || runtime.branch || 'main').trim();
  const now = new Date().toISOString();

  // Gate against failed or non-READY Vercel deployments when Vercel API is configured
  if (params.vercelDeploymentId) {
    const vercel = await fetchVercelSyncStatus();
    if (vercel.configured && vercel.status === 'connected') {
      const targetDep = vercel.deployments.find((d) => d.uid === params.vercelDeploymentId);
      if (targetDep && targetDep.state !== 'READY') {
        const failedEntry: FailedDeploymentEntry = {
          deploymentId: targetDep.uid,
          commitSha: targetDep.commitSha,
          branch: targetDep.branch || nextBranch,
          state: targetDep.state,
          createdAt: targetDep.createdAt,
          reason: `Blocked propagation of non-READY deployment (${targetDep.state}).`,
        };
        const updatedFailed = [
          failedEntry,
          ...(existing?.failedDeployments || []).filter(
            (f) => f.deploymentId !== failedEntry.deploymentId
          ),
        ].slice(0, 20);
        if (existing) {
          await firestoreSetDoc(
            'platform_settings',
            'release_manifest',
            {
              sectionId: 'release_manifest',
              config: { ...existing, failedDeployments: updatedFailed },
              updatedBy: params.adminEmail,
              updatedAt: now,
            },
            params.adminIdToken
          ).catch(() => undefined);
        }
        throw new Error(
          `Deployment ${params.vercelDeploymentId} is in state '${targetDep.state}'. Only READY production builds can be published to all accounts.`
        );
      }
    }
  }

  const previousVersion =
    existing && existing.currentVersion !== nextVersion
      ? existing.currentVersion
      : existing?.previousVersion || null;

  const manifest: ReleaseManifestConfig = {
    currentVersion: nextVersion,
    previousVersion,
    deploymentDate: now,
    commitSha: nextCommit,
    branch: nextBranch,
    deploymentStatus: 'READY',
    releaseNotes: params.releaseNotes.trim(),
    publishedByEmail: params.adminEmail,
    vercelDeploymentId: params.vercelDeploymentId || existing?.vercelDeploymentId || null,
    failedDeployments: existing?.failedDeployments || [],
    rollbackHistory: existing?.rollbackHistory || [],
  };

  const releaseId = `rel_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const release: SystemReleaseRecord = {
    releaseId,
    version: nextVersion,
    previousVersion,
    commitSha: nextCommit,
    branch: nextBranch,
    deploymentStatus: 'READY',
    deploymentDate: now,
    releaseNotes: params.releaseNotes.trim(),
    source: params.source || 'manual_publish',
    vercelDeploymentId: params.vercelDeploymentId || null,
    publishedByUid: params.adminUid,
    publishedByEmail: params.adminEmail,
    createdAt: now,
  };

  await Promise.all([
    firestoreSetDoc(
      'platform_settings',
      'release_manifest',
      {
        sectionId: 'release_manifest',
        config: manifest,
        updatedBy: params.adminEmail,
        updatedAt: now,
      },
      params.adminIdToken
    ),
    firestoreSetDoc('system_releases', releaseId, release as unknown as Record<string, unknown>, params.adminIdToken),
  ]);

  return { manifest, release };
}

export async function syncReleaseManifestFromVercel(params: {
  adminUid: string;
  adminEmail: string;
  adminIdToken: string;
}): Promise<{
  synced: boolean;
  message: string;
  manifest: ReleaseManifestConfig;
}> {
  const runtime = readPackagedVersionInfo();
  const existingDoc = await firestoreGetDoc(
    'platform_settings',
    'release_manifest',
    params.adminIdToken
  ).catch(() => null);
  const existing: ReleaseManifestConfig =
    normalizeManifestFromDoc(existingDoc, runtime) || {
      currentVersion: runtime.version,
      previousVersion: null,
      deploymentDate: runtime.builtAt,
      commitSha: runtime.commitSha,
      branch: runtime.branch,
      deploymentStatus: 'READY',
      releaseNotes: 'Verified build synchronized.',
      publishedByEmail: params.adminEmail,
      vercelDeploymentId: null,
      failedDeployments: [],
      rollbackHistory: [],
    };

  const vercel = await fetchVercelSyncStatus();
  if (!vercel.configured || vercel.status !== 'connected') {
    await firestoreSetDoc(
      'platform_settings',
      'release_manifest',
      {
        sectionId: 'release_manifest',
        config: {
          ...existing,
          currentVersion: runtime.version,
          commitSha: runtime.commitSha,
          branch: runtime.branch,
          deploymentDate: runtime.builtAt,
          deploymentStatus: 'READY',
          publishedByEmail: params.adminEmail,
        },
        updatedBy: params.adminEmail,
        updatedAt: new Date().toISOString(),
      },
      params.adminIdToken
    );
    return {
      synced: true,
      message:
        'Vercel API tokens are not configured; synchronized centralized release manifest from the active production build.',
      manifest: {
        ...existing,
        currentVersion: runtime.version,
        commitSha: runtime.commitSha,
        branch: runtime.branch,
        deploymentDate: runtime.builtAt,
      },
    };
  }

  const failedEntries: FailedDeploymentEntry[] = vercel.deployments
    .filter((d) => ['ERROR', 'CANCELED'].includes(d.state))
    .map((d) => ({
      deploymentId: d.uid,
      commitSha: d.commitSha,
      branch: d.branch || runtime.branch,
      state: d.state,
      createdAt: d.createdAt,
      reason: d.commitMessage || `Vercel deployment ended in ${d.state}`,
    }));

  const mergedFailed = [
    ...failedEntries,
    ...existing.failedDeployments.filter(
      (old) => !failedEntries.some((f) => f.deploymentId === old.deploymentId)
    ),
  ].slice(0, 20);

  const readyProd = vercel.deployments.find(
    (d) => d.target === 'production' && d.state === 'READY'
  );

  if (!readyProd) {
    const updatedManifest: ReleaseManifestConfig = {
      ...existing,
      failedDeployments: mergedFailed,
    };
    await firestoreSetDoc(
      'platform_settings',
      'release_manifest',
      {
        sectionId: 'release_manifest',
        config: updatedManifest,
        updatedBy: params.adminEmail,
        updatedAt: new Date().toISOString(),
      },
      params.adminIdToken
    );
    return {
      synced: false,
      message:
        'No READY production deployment found on Vercel; preserved existing active release and logged failed builds.',
      manifest: updatedManifest,
    };
  }

  const targetVersion =
    readyProd.commitSha?.slice(0, 12) || runtime.version;
  const now = new Date().toISOString();
  const nextManifest: ReleaseManifestConfig = {
    currentVersion: targetVersion,
    previousVersion:
      existing.currentVersion !== targetVersion
        ? existing.currentVersion
        : existing.previousVersion,
    deploymentDate: readyProd.createdAt || now,
    commitSha: readyProd.commitSha || runtime.commitSha,
    branch: readyProd.branch || runtime.branch,
    deploymentStatus: 'READY',
    releaseNotes:
      readyProd.commitMessage || existing.releaseNotes || 'Verified Vercel production release.',
    publishedByEmail: params.adminEmail,
    vercelDeploymentId: readyProd.uid,
    failedDeployments: mergedFailed,
    rollbackHistory: existing.rollbackHistory,
  };

  await firestoreSetDoc(
    'platform_settings',
    'release_manifest',
    {
      sectionId: 'release_manifest',
      config: nextManifest,
      updatedBy: params.adminEmail,
      updatedAt: now,
    },
    params.adminIdToken
  );

  return {
    synced: true,
    message: `Synchronized READY production deployment ${targetVersion} across all subaccounts.`,
    manifest: nextManifest,
  };
}

export async function recordRollbackInManifest(params: {
  adminUid: string;
  adminEmail: string;
  adminIdToken: string;
  deploymentId: string;
  status: string;
  note: string;
}): Promise<void> {
  const runtime = readPackagedVersionInfo();
  const existingDoc = await firestoreGetDoc(
    'platform_settings',
    'release_manifest',
    params.adminIdToken
  ).catch(() => null);
  const existing = normalizeManifestFromDoc(existingDoc, runtime);
  const now = new Date().toISOString();

  let targetVersion = params.deploymentId.slice(0, 12);
  let targetCommit: string | null = null;
  let targetNotes = params.note;
  const vercel = await fetchVercelSyncStatus().catch(() => null);
  const matchedDep = vercel?.deployments.find((d) => d.uid === params.deploymentId);
  if (matchedDep) {
    targetVersion = matchedDep.commitSha?.slice(0, 12) || params.deploymentId.slice(0, 12);
    targetCommit = matchedDep.commitSha;
    targetNotes = matchedDep.commitMessage
      ? `Rollback to "${matchedDep.commitMessage}"`
      : params.note;
  }

  const prevVersion = existing?.currentVersion || runtime.version;
  const rollbackEntry: ReleaseRollbackEntry = {
    rollbackId: `rb_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    targetDeploymentId: params.deploymentId,
    targetVersion,
    previousVersion: prevVersion,
    actorEmail: params.adminEmail,
    status: params.status,
    timestamp: now,
    note: targetNotes,
  };

  const nextManifest: ReleaseManifestConfig = {
    currentVersion: targetVersion,
    previousVersion: prevVersion,
    deploymentDate: now,
    commitSha: targetCommit,
    branch: existing?.branch || runtime.branch,
    deploymentStatus: 'READY',
    releaseNotes: targetNotes,
    publishedByEmail: params.adminEmail,
    vercelDeploymentId: params.deploymentId,
    failedDeployments: existing?.failedDeployments || [],
    rollbackHistory: [rollbackEntry, ...(existing?.rollbackHistory || [])].slice(0, 20),
  };

  const releaseId = `rel_rb_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  await Promise.all([
    firestoreSetDoc(
      'platform_settings',
      'release_manifest',
      {
        sectionId: 'release_manifest',
        config: nextManifest,
        updatedBy: params.adminEmail,
        updatedAt: now,
      },
      params.adminIdToken
    ),
    firestoreSetDoc(
      'system_releases',
      releaseId,
      {
        releaseId,
        version: targetVersion,
        previousVersion: prevVersion,
        commitSha: targetCommit,
        branch: nextManifest.branch,
        deploymentStatus: 'READY',
        deploymentDate: now,
        releaseNotes: targetNotes,
        source: 'rollback',
        vercelDeploymentId: params.deploymentId,
        publishedByUid: params.adminUid,
        publishedByEmail: params.adminEmail,
        createdAt: now,
      },
      params.adminIdToken
    ),
  ]);
}
