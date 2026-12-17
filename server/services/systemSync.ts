import { OFFICIAL_PLATFORM_URL } from '../../src/config/platformIdentity.ts';
import { firebaseConfig, getMessagingStatus, serverConfig } from '../config.ts';
import { firestoreGetDoc, firestoreListCollection } from '../firestoreRest.ts';

export interface GitHubSyncStatus {
  configured: boolean;
  status: 'connected' | 'not_configured' | 'error';
  repo: string | null;
  productionBranch: string;
  missingEnvKeys: string[];
  latestCommit: {
    sha: string;
    shortSha: string;
    message: string;
    authorName: string;
    committedAt: string;
    htmlUrl: string;
  } | null;
  recentWorkflowRuns: Array<{
    id: number;
    name: string;
    branch: string;
    status: string;
    conclusion: string | null;
    createdAt: string;
    htmlUrl: string;
    headSha: string;
  }>;
  error: string | null;
  checkedAt: string;
}

export interface VercelDeploymentSummary {
  uid: string;
  name: string;
  url: string;
  state: string;
  target: string | null;
  createdAt: string;
  commitSha: string | null;
  commitMessage: string | null;
  branch: string | null;
  inspectorUrl: string | null;
  canRollback: boolean;
}

export interface VercelSyncStatus {
  configured: boolean;
  status: 'connected' | 'not_configured' | 'error';
  projectId: string | null;
  projectName: string | null;
  productionUrl: string;
  missingEnvKeys: string[];
  runtime: {
    runningOnVercel: boolean;
    vercelEnv: string | null;
    vercelUrl: string | null;
    gitCommitSha: string | null;
    gitCommitRef: string | null;
    gitCommitMessage: string | null;
  };
  latestProductionDeployment: VercelDeploymentSummary | null;
  deployments: VercelDeploymentSummary[];
  error: string | null;
  checkedAt: string;
}

export interface SystemSyncReport {
  checkedAt: string;
  overallStatus: 'operational' | 'degraded';
  productionUrl: string;
  lastSuccessfulSyncAt: string | null;
  runtime: {
    service: string;
    environment: string;
    isVercelServerless: boolean;
    nodeVersion: string;
    uptimeSeconds: number;
    apiLatencyMs: number;
    status: 'operational' | 'degraded';
  };
  firebase: {
    projectId: string;
    databaseId: string;
    storageBucket: string;
    authDomain: string;
    firestoreReachable: boolean;
    firestoreLatencyMs: number;
    firestoreError: string | null;
    publicConfigPresent: boolean;
    publicConfigUpdatedAt: string | null;
    supportConfigPresent: boolean;
    supportConfigUpdatedAt: string | null;
    maintenanceMode: boolean;
    registrationOpen: boolean;
  };
  github: GitHubSyncStatus;
  vercel: VercelSyncStatus;
  email: {
    emailConfigured: boolean;
    emailProvider: string;
    emailProviderType: string;
    emailStatusLabel: string;
    officialEmail: string;
    queue: {
      pending: number;
      processing: number;
      retryScheduled: number;
      deadLetter: number;
      sent: number;
      failed: number;
    };
    unresolvedNotificationFailures: number;
  };
  recentErrors: Array<{
    id: string;
    source: 'security_event' | 'email_failure' | 'email_log' | 'api_log';
    severity: string;
    title: string;
    detail: string;
    createdAt: string;
  }>;
  recentConfigChanges: Array<{
    eventId: string;
    action: string;
    affectedRecord: string;
    actorEmail: string;
    changedFields: string[];
    createdAt: string;
  }>;
  recentConfigAudits: Array<{
    eventId: string;
    action: string;
    affectedRecord: string;
    actorEmail: string;
    changedFields: string[];
    createdAt: string;
  }>;
}

function asIsoFromEpochOrString(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    return value;
  }
  return new Date().toISOString();
}

export async function fetchGitHubSyncStatus(): Promise<GitHubSyncStatus> {
  const checkedAt = new Date().toISOString();
  const branch = serverConfig.githubProductionBranch || 'main';
  const repo = serverConfig.githubRepo;

  if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    const missingEnvKeys = [
      !repo ? 'GITHUB_REPO' : '',
      !serverConfig.githubToken ? 'GITHUB_TOKEN' : '',
    ].filter(Boolean);
    return {
      configured: false,
      status: 'not_configured',
      repo: repo || null,
      productionBranch: branch,
      missingEnvKeys,
      latestCommit: null,
      recentWorkflowRuns: [],
      error: 'GITHUB_REPO is not configured in the backend environment.',
      checkedAt,
    };
  }

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'SWAS-TASKS-Control-Centre',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (serverConfig.githubToken) {
    headers.Authorization = `Bearer ${serverConfig.githubToken}`;
  }

  try {
    const [branchRes, runsRes] = await Promise.all([
      fetch(`https://api.github.com/repos/${repo}/branches/${encodeURIComponent(branch)}`, {
        headers,
        signal: AbortSignal.timeout(6500),
      }),
      fetch(`https://api.github.com/repos/${repo}/actions/runs?per_page=5`, {
        headers,
        signal: AbortSignal.timeout(6500),
      }).catch(() => null),
    ]);

    if (!branchRes.ok) {
      const errBody = await branchRes.text().catch(() => '');
      return {
        configured: Boolean(serverConfig.githubToken),
        status: branchRes.status === 401 || branchRes.status === 404 ? 'error' : 'error',
        repo,
        productionBranch: branch,
        missingEnvKeys: !serverConfig.githubToken ? ['GITHUB_TOKEN'] : [],
        latestCommit: null,
        recentWorkflowRuns: [],
        error: `GitHub API returned HTTP ${branchRes.status}${errBody ? `: ${errBody.slice(0, 180)}` : ''}`,
        checkedAt,
      };
    }

    const branchData = (await branchRes.json()) as {
      commit?: {
        sha?: string;
        html_url?: string;
        commit?: {
          message?: string;
          author?: { name?: string; date?: string };
        };
      };
    };

    const sha = branchData.commit?.sha || '';
    const latestCommit = sha
      ? {
          sha,
          shortSha: sha.slice(0, 7),
          message: String(branchData.commit?.commit?.message || '').split('\n')[0],
          authorName: String(branchData.commit?.commit?.author?.name || 'Unknown'),
          committedAt: String(branchData.commit?.commit?.author?.date || checkedAt),
          htmlUrl: String(branchData.commit?.html_url || `https://github.com/${repo}/commit/${sha}`),
        }
      : null;

    let recentWorkflowRuns: GitHubSyncStatus['recentWorkflowRuns'] = [];
    if (runsRes && runsRes.ok) {
      const runsData = (await runsRes.json()) as {
        workflow_runs?: Array<{
          id: number;
          name?: string;
          head_branch?: string;
          status?: string;
          conclusion?: string | null;
          created_at?: string;
          html_url?: string;
          head_sha?: string;
        }>;
      };
      recentWorkflowRuns = (runsData.workflow_runs || []).slice(0, 5).map((r) => ({
        id: r.id,
        name: r.name || 'Workflow',
        branch: r.head_branch || branch,
        status: r.status || 'unknown',
        conclusion: r.conclusion ?? null,
        createdAt: r.created_at || checkedAt,
        htmlUrl: r.html_url || `https://github.com/${repo}/actions`,
        headSha: (r.head_sha || '').slice(0, 7),
      }));
    }

    return {
      configured: true,
      status: 'connected',
      repo,
      productionBranch: branch,
      missingEnvKeys: [],
      latestCommit,
      recentWorkflowRuns,
      error: null,
      checkedAt,
    };
  } catch (err) {
    return {
      configured: Boolean(serverConfig.githubToken),
      status: 'error',
      repo,
      productionBranch: branch,
      missingEnvKeys: !serverConfig.githubToken ? ['GITHUB_TOKEN'] : [],
      latestCommit: null,
      recentWorkflowRuns: [],
      error: err instanceof Error ? err.message : 'GitHub API query failed',
      checkedAt,
    };
  }
}

export async function fetchVercelSyncStatus(): Promise<VercelSyncStatus> {
  const checkedAt = new Date().toISOString();
  const runtime = {
    runningOnVercel: Boolean(process.env.VERCEL),
    vercelEnv: process.env.VERCEL_ENV || null,
    vercelUrl: process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null,
    gitCommitSha: process.env.VERCEL_GIT_COMMIT_SHA || null,
    gitCommitRef: process.env.VERCEL_GIT_COMMIT_REF || null,
    gitCommitMessage: process.env.VERCEL_GIT_COMMIT_MESSAGE || null,
  };

  const missingEnvKeys = [
    !serverConfig.vercelToken ? 'VERCEL_TOKEN' : '',
    !serverConfig.vercelProjectId ? 'VERCEL_PROJECT_ID' : '',
  ].filter(Boolean);

  if (missingEnvKeys.length > 0) {
    return {
      configured: false,
      status: 'not_configured',
      projectId: serverConfig.vercelProjectId || null,
      projectName: process.env.VERCEL_PROJECT_NAME || 'swastasks-hub',
      productionUrl: OFFICIAL_PLATFORM_URL,
      missingEnvKeys,
      runtime,
      latestProductionDeployment: null,
      deployments: [],
      error: `Missing ${missingEnvKeys.join(' and ')} in backend environment variables.`,
      checkedAt,
    };
  }

  const teamSuffix = serverConfig.vercelTeamId
    ? `teamId=${encodeURIComponent(serverConfig.vercelTeamId)}`
    : '';
  const projectQs = teamSuffix ? `?${teamSuffix}` : '';
  const deployQs = `?projectId=${encodeURIComponent(serverConfig.vercelProjectId)}&limit=8${
    teamSuffix ? `&${teamSuffix}` : ''
  }`;
  const headers = {
    Authorization: `Bearer ${serverConfig.vercelToken}`,
    Accept: 'application/json',
  };

  try {
    const [projRes, depRes] = await Promise.all([
      fetch(
        `https://api.vercel.com/v9/projects/${encodeURIComponent(
          serverConfig.vercelProjectId
        )}${projectQs}`,
        { headers, signal: AbortSignal.timeout(6500) }
      ),
      fetch(`https://api.vercel.com/v6/deployments${deployQs}`, {
        headers,
        signal: AbortSignal.timeout(6500),
      }),
    ]);

    if (!depRes.ok) {
      const errText = await depRes.text().catch(() => '');
      return {
        configured: true,
        status: 'error',
        projectId: serverConfig.vercelProjectId,
        projectName: null,
        productionUrl: OFFICIAL_PLATFORM_URL,
        missingEnvKeys: [],
        runtime,
        latestProductionDeployment: null,
        deployments: [],
        error: `Vercel API returned HTTP ${depRes.status}${errText ? `: ${errText.slice(0, 180)}` : ''}`,
        checkedAt,
      };
    }

    const projData = projRes.ok
      ? ((await projRes.json()) as {
          name?: string;
          targets?: { production?: { alias?: string[]; url?: string } };
        })
      : null;

    const depData = (await depRes.json()) as {
      deployments?: Array<{
        uid?: string;
        name?: string;
        url?: string;
        state?: string;
        readyState?: string;
        target?: string | null;
        createdAt?: number;
        created?: number;
        inspectorUrl?: string;
        meta?: Record<string, unknown>;
      }>;
    };

    const deployments: VercelDeploymentSummary[] = (depData.deployments || []).map((d) => {
      const state = String(d.readyState || d.state || 'UNKNOWN').toUpperCase();
      const target = d.target ? String(d.target) : null;
      const meta = d.meta || {};
      const commitSha =
        typeof meta.githubCommitSha === 'string'
          ? meta.githubCommitSha
          : typeof meta.gitlabCommitSha === 'string'
          ? meta.gitlabCommitSha
          : null;
      const commitMessage =
        typeof meta.githubCommitMessage === 'string'
          ? meta.githubCommitMessage.split('\n')[0]
          : null;
      const branch =
        typeof meta.githubCommitRef === 'string' ? meta.githubCommitRef : null;
      return {
        uid: String(d.uid || ''),
        name: String(d.name || projData?.name || 'swastasks-hub'),
        url: d.url ? (String(d.url).startsWith('http') ? String(d.url) : `https://${d.url}`) : OFFICIAL_PLATFORM_URL,
        state,
        target,
        createdAt: asIsoFromEpochOrString(d.createdAt || d.created),
        commitSha,
        commitMessage,
        branch,
        inspectorUrl: d.inspectorUrl || null,
        canRollback: target === 'production' && state === 'READY' && Boolean(d.uid),
      };
    });

    const latestProductionDeployment =
      deployments.find((d) => d.target === 'production') || deployments[0] || null;
    const prodAlias = projData?.targets?.production?.alias?.[0];
    const productionUrl = prodAlias ? `https://${prodAlias}` : OFFICIAL_PLATFORM_URL;

    return {
      configured: true,
      status: 'connected',
      projectId: serverConfig.vercelProjectId,
      projectName: projData?.name || 'swastasks-hub',
      productionUrl,
      missingEnvKeys: [],
      runtime,
      latestProductionDeployment,
      deployments,
      error: null,
      checkedAt,
    };
  } catch (err) {
    return {
      configured: true,
      status: 'error',
      projectId: serverConfig.vercelProjectId,
      projectName: null,
      productionUrl: OFFICIAL_PLATFORM_URL,
      missingEnvKeys: [],
      runtime,
      latestProductionDeployment: null,
      deployments: [],
      error: err instanceof Error ? err.message : 'Vercel API query failed',
      checkedAt,
    };
  }
}

export async function getSystemSyncReport(adminIdToken?: string): Promise<SystemSyncReport> {
  const started = Date.now();

  let firestoreReachable = false;
  let firestoreError: string | null = null;
  const fsStart = Date.now();
  try {
    await firestoreGetDoc('test', 'connection');
    firestoreReachable = true;
  } catch (err) {
    firestoreError = err instanceof Error ? err.message : 'Firestore connectivity check failed';
  }
  const firestoreLatencyMs = Date.now() - fsStart;

  const [
    publicDoc,
    supportDoc,
    github,
    vercel,
    emailQueueDocs,
    notificationFailures,
    emailLogs,
    securityEvents,
    apiLogs,
    activityLogs,
  ] = await Promise.all([
    firestoreGetDoc('platform_settings', 'public').catch(() => null),
    firestoreGetDoc('systemSettings', 'support').catch(() => null),
    fetchGitHubSyncStatus(),
    fetchVercelSyncStatus(),
    adminIdToken
      ? firestoreListCollection('emailQueue', adminIdToken).catch(() => [])
      : Promise.resolve([]),
    adminIdToken
      ? firestoreListCollection('notificationFailures', adminIdToken).catch(() => [])
      : Promise.resolve([]),
    adminIdToken
      ? firestoreListCollection('email_logs', adminIdToken).catch(() => [])
      : Promise.resolve([]),
    adminIdToken
      ? firestoreListCollection('security_events', adminIdToken).catch(() => [])
      : Promise.resolve([]),
    adminIdToken
      ? firestoreListCollection('api_logs', adminIdToken).catch(() => [])
      : Promise.resolve([]),
    adminIdToken
      ? firestoreListCollection('activity_logs', adminIdToken).catch(() => [])
      : Promise.resolve([]),
  ]);

  const queueCounts = {
    pending: 0,
    processing: 0,
    retryScheduled: 0,
    deadLetter: 0,
    sent: 0,
    failed: 0,
  };
  for (const job of emailQueueDocs) {
    const st = String(job.status || '');
    if (st === 'pending') queueCounts.pending += 1;
    else if (st === 'processing') queueCounts.processing += 1;
    else if (st === 'retry_scheduled') queueCounts.retryScheduled += 1;
    else if (st === 'dead_letter') queueCounts.deadLetter += 1;
    else if (st === 'sent') queueCounts.sent += 1;
    else if (st === 'failed') queueCounts.failed += 1;
  }

  const unresolvedFailures = notificationFailures.filter((f) => f.resolved !== true);
  const recentErrors: SystemSyncReport['recentErrors'] = [];

  for (const ev of securityEvents) {
    const sev = String(ev.severity || 'info');
    if (ev.resolved !== true || sev === 'critical' || sev === 'warning') {
      recentErrors.push({
        id: String(ev.eventId || ev.id || Math.random()),
        source: 'security_event',
        severity: sev,
        title: String(ev.eventType || 'SECURITY_EVENT'),
        detail: String(ev.detail || ''),
        createdAt: String(ev.createdAt || ''),
      });
    }
  }

  for (const fail of unresolvedFailures.slice(0, 8)) {
    recentErrors.push({
      id: String(fail.failureId || fail.id || Math.random()),
      source: 'email_failure',
      severity: fail.deadLetter === true ? 'critical' : 'warning',
      title: `Email failure: ${String(fail.eventType || 'notification')}`,
      detail: `${String(fail.toEmail || '')} — ${String(fail.error || 'Delivery error')}`,
      createdAt: String(fail.createdAt || ''),
    });
  }

  for (const log of emailLogs) {
    const st = String(log.status || '');
    if (st === 'failed' || st === 'bounced' || st === 'rejected') {
      recentErrors.push({
        id: String(log.emailLogId || log.id || Math.random()),
        source: 'email_log',
        severity: 'warning',
        title: `Email ${st}: ${String(log.subject || log.eventType || 'message')}`,
        detail: `${String(log.recipientEmail || '')} — ${String(log.errorDetail || log.bounceReason || st)}`,
        createdAt: String(log.updatedAt || log.createdAt || ''),
      });
    }
  }

  for (const al of apiLogs) {
    const code = Number(al.statusCode || 200);
    if (code >= 500) {
      recentErrors.push({
        id: String(al.logId || al.id || Math.random()),
        source: 'api_log',
        severity: 'critical',
        title: `API HTTP ${code}: ${String(al.method || 'GET')} ${String(al.path || '')}`,
        detail: `Duration ${Number(al.durationMs || 0)} ms`,
        createdAt: String(al.createdAt || ''),
      });
    }
  }

  recentErrors.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

  const recentConfigChanges = activityLogs
    .filter((l) => {
      const rec = String(l.affectedRecord || '');
      const act = String(l.action || '');
      return (
        rec.startsWith('platform_settings/') ||
        rec.startsWith('systemSettings/') ||
        act.includes('ROLLBACK') ||
        act.includes('PLATFORM_SETTINGS') ||
        act.includes('REGISTRATION_PORTAL')
      );
    })
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, 12)
    .map((l) => {
      const meta = (l.metadata && typeof l.metadata === 'object'
        ? l.metadata
        : {}) as Record<string, unknown>;
      const changedFields = Array.isArray(meta.changedFields)
        ? meta.changedFields.map((x) => String(x))
        : [];
      return {
        eventId: String(l.eventId || l.id || ''),
        action: String(l.action || ''),
        affectedRecord: String(l.affectedRecord || ''),
        actorEmail: String(l.actorEmail || l.actorId || 'admin'),
        changedFields,
        createdAt: String(l.createdAt || ''),
      };
    });

  const messaging = getMessagingStatus();
  const checkedAt = new Date().toISOString();
  const syncTimestamps = [
    typeof publicDoc?.updatedAt === 'string' ? publicDoc.updatedAt : '',
    typeof supportDoc?.updatedAt === 'string' ? supportDoc.updatedAt : '',
    vercel.latestProductionDeployment?.createdAt || '',
    github.latestCommit?.committedAt || '',
    recentConfigChanges[0]?.createdAt || '',
  ].filter(Boolean);
  syncTimestamps.sort((a, b) => b.localeCompare(a));

  return {
    checkedAt,
    overallStatus: firestoreReachable ? 'operational' : 'degraded',
    productionUrl: vercel.productionUrl || OFFICIAL_PLATFORM_URL,
    lastSuccessfulSyncAt: syncTimestamps[0] || (firestoreReachable ? checkedAt : null),
    runtime: {
      service: 'SWAS TASKS – Unified Platform & Control Centre API',
      environment: serverConfig.nodeEnv,
      isVercelServerless: Boolean(process.env.VERCEL),
      nodeVersion: process.version,
      uptimeSeconds: Math.floor(process.uptime()),
      apiLatencyMs: Date.now() - started,
      status: firestoreReachable ? 'operational' : 'degraded',
    },
    firebase: {
      projectId: firebaseConfig.projectId,
      databaseId: firebaseConfig.firestoreDatabaseId,
      storageBucket: firebaseConfig.storageBucket,
      authDomain: firebaseConfig.authDomain,
      firestoreReachable,
      firestoreLatencyMs,
      firestoreError,
      publicConfigPresent: Boolean(publicDoc),
      publicConfigUpdatedAt:
        typeof publicDoc?.updatedAt === 'string' ? publicDoc.updatedAt : null,
      supportConfigPresent: Boolean(supportDoc),
      supportConfigUpdatedAt:
        typeof supportDoc?.updatedAt === 'string' ? supportDoc.updatedAt : null,
      maintenanceMode: publicDoc?.maintenanceMode === true,
      registrationOpen: publicDoc?.registrationOpen !== false,
    },
    github,
    vercel,
    email: {
      emailConfigured: messaging.emailConfigured,
      emailProvider: messaging.emailProvider,
      emailProviderType: messaging.emailProviderType,
      emailStatusLabel: messaging.emailStatusLabel,
      officialEmail: messaging.officialEmail,
      queue: queueCounts,
      unresolvedNotificationFailures: unresolvedFailures.length,
    },
    recentErrors: recentErrors.slice(0, 15),
    recentConfigChanges,
    recentConfigAudits: recentConfigChanges,
  };
}

export async function executeVercelRollback(params: {
  deploymentId: string;
}): Promise<{
  deploymentId: string;
  targetUrl: string;
  status: string;
  detail: string;
}> {
  const deploymentId = params.deploymentId.trim();
  if (!deploymentId || !/^[A-Za-z0-9_.-]{4,128}$/.test(deploymentId)) {
    throw new Error('Invalid Vercel deploymentId.');
  }
  if (!serverConfig.vercelToken || !serverConfig.vercelProjectId) {
    throw new Error(
      'Vercel rollback requires VERCEL_TOKEN and VERCEL_PROJECT_ID in server environment variables.'
    );
  }

  const teamQuery = serverConfig.vercelTeamId
    ? `?teamId=${encodeURIComponent(serverConfig.vercelTeamId)}`
    : '';
  const headers = {
    Authorization: `Bearer ${serverConfig.vercelToken}`,
    'Content-Type': 'application/json',
  };

  // Verify the target deployment belongs to this project and is READY
  const inspectRes = await fetch(
    `https://api.vercel.com/v13/deployments/${encodeURIComponent(deploymentId)}${teamQuery}`,
    { headers, signal: AbortSignal.timeout(6500) }
  );
  if (!inspectRes.ok) {
    const errText = await inspectRes.text().catch(() => '');
    throw new Error(
      `Unable to inspect Vercel deployment (${inspectRes.status}): ${errText.slice(0, 200)}`
    );
  }
  const dep = (await inspectRes.json()) as {
    id?: string;
    uid?: string;
    projectId?: string;
    readyState?: string;
    status?: string;
    url?: string;
  };
  if (dep.projectId && dep.projectId !== serverConfig.vercelProjectId) {
    throw new Error('Target deployment does not belong to the configured Vercel project.');
  }
  const state = String(dep.readyState || dep.status || '').toUpperCase();
  if (state !== 'READY') {
    throw new Error(`Deployment ${deploymentId} is in state ${state}, not READY.`);
  }

  const rollbackRes = await fetch(
    `https://api.vercel.com/v9/projects/${encodeURIComponent(
      serverConfig.vercelProjectId
    )}/rollback/${encodeURIComponent(deploymentId)}${teamQuery}`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        description: 'Authorized rollback triggered from SWAS TASKS Control Centre',
      }),
      signal: AbortSignal.timeout(10000),
    }
  );

  if (!rollbackRes.ok) {
    const errText = await rollbackRes.text().catch(() => '');
    throw new Error(
      `Vercel rollback API returned HTTP ${rollbackRes.status}: ${errText.slice(0, 240)}`
    );
  }

  return {
    deploymentId,
    targetUrl: dep.url ? `https://${dep.url}` : OFFICIAL_PLATFORM_URL,
    status: 'rollback_initiated',
    detail: `Vercel production rollback requested for deployment ${deploymentId}.`,
  };
}
