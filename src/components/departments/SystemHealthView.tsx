import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  GitBranch,
  Globe,
  History,
  Mail,
  RefreshCw,
  Rocket,
  RotateCcw,
  Server,
  ShieldAlert,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { firebaseRuntimeConfig, testConnection } from '../../lib/firebase';
import {
  exportSystemBackupSnapshot,
  fetchAdminReleases,
  fetchAdminSystemSyncReport,
  publishPlatformRelease,
  syncPlatformReleasesFromVercel,
  triggerVercelRollback,
} from '../../services/firestoreService';
import type {
  ReleaseManifestConfig,
  SystemReleaseRecord,
  SystemSyncReport,
} from '../../types/admin';
import { ConfirmModal } from '../common/ConfirmModal';
import { StatusText } from '../common/StatusText';
import { FirebaseQuotaMonitorCard } from './FirebaseQuotaMonitorCard';

function formatTs(ts?: string | null): string {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleString();
}

export function SystemHealthView() {
  const { isSuperAdmin } = useAuth();
  const [report, setReport] = useState<SystemSyncReport | null>(null);
  const [clientFirestoreOk, setClientFirestoreOk] = useState<boolean | null>(null);
  const [clientFirestoreErr, setClientFirestoreErr] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [rollbackTarget, setRollbackTarget] = useState<{
    uid: string;
    commitSha: string | null;
    url: string;
  } | null>(null);
  const [rollbackFeedback, setRollbackFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [exportingBackup, setExportingBackup] = useState(false);
  const [backupFeedback, setBackupFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const [releaseInfo, setReleaseInfo] = useState<{
    runtime: {
      version: string;
      builtAt: string;
      commitSha: string | null;
      branch: string;
    };
    manifest: ReleaseManifestConfig;
    releases: SystemReleaseRecord[];
  } | null>(null);
  const [releaseNotesInput, setReleaseNotesInput] = useState('');
  const [publishingRelease, setPublishingRelease] = useState(false);
  const [syncingRelease, setSyncingRelease] = useState(false);
  const [releaseFeedback, setReleaseFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const runHealthChecks = useCallback(async () => {
    setChecking(true);
    setLoadError(null);
    try {
      const [syncReport, clientRes, releasesRes] = await Promise.all([
        fetchAdminSystemSyncReport(),
        testConnection(),
        fetchAdminReleases().catch(() => null),
      ]);
      setReport(syncReport);
      setClientFirestoreOk(clientRes.ok);
      setClientFirestoreErr(clientRes.error || null);
      if (releasesRes) {
        setReleaseInfo(releasesRes);
        setReleaseNotesInput((prev) => prev || releasesRes.manifest.releaseNotes || '');
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load system status report.');
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void runHealthChecks();
  }, [runHealthChecks]);

  const handlePublishRelease = async () => {
    if (!releaseNotesInput.trim() || releaseNotesInput.trim().length < 3) {
      setReleaseFeedback({
        type: 'err',
        text: 'Please enter short release notes (minimum 3 characters) before notifying subaccounts.',
      });
      return;
    }
    setPublishingRelease(true);
    setReleaseFeedback(null);
    try {
      const published = await publishPlatformRelease({
        version: releaseInfo?.runtime.version,
        commitSha: releaseInfo?.runtime.commitSha,
        branch: releaseInfo?.runtime.branch,
        releaseNotes: releaseNotesInput.trim(),
        vercelDeploymentId: report?.vercel.latestProductionDeployment?.uid || null,
      });
      setReleaseFeedback({
        type: 'ok',
        text: `Published version ${published.manifest.currentVersion}. All connected Super Admin, Staff, Client, and Worker sessions now see the live update prompt.`,
      });
      await runHealthChecks();
    } catch (err) {
      setReleaseFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to publish platform release.',
      });
    } finally {
      setPublishingRelease(false);
    }
  };

  const handleSyncVercelReleases = async () => {
    setSyncingRelease(true);
    setReleaseFeedback(null);
    try {
      const res = await syncPlatformReleasesFromVercel();
      setReleaseFeedback({
        type: res.synced ? 'ok' : 'err',
        text: res.message,
      });
      await runHealthChecks();
    } catch (err) {
      setReleaseFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to sync Vercel deployments.',
      });
    } finally {
      setSyncingRelease(false);
    }
  };

  const executeRollback = async () => {
    if (!rollbackTarget) return;
    setRollbackFeedback(null);
    try {
      const res = await triggerVercelRollback(rollbackTarget.uid);
      if (res.ok) {
        setRollbackFeedback({
          type: 'ok',
          text:
            res.message ||
            `Production traffic promoted to deployment ${rollbackTarget.uid}.`,
        });
        await runHealthChecks();
      } else {
        setRollbackFeedback({
          type: 'err',
          text: res.error || res.message || 'Vercel rollback did not complete.',
        });
      }
    } catch (err) {
      setRollbackFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Vercel rollback failed.',
      });
    } finally {
      setRollbackTarget(null);
    }
  };

  const handleExportFullBackup = async () => {
    setExportingBackup(true);
    setBackupFeedback(null);
    try {
      const snapshot = await exportSystemBackupSnapshot();
      const totalRecords = Object.values(snapshot.counts || {}).reduce(
        (sum, count) => sum + Number(count || 0),
        0
      );
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `swas-tasks-full-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setBackupFeedback({
        type: 'ok',
        text: `Full backup snapshot downloaded (${totalRecords.toLocaleString()} sanitized records across ${Object.keys(snapshot.counts || {}).length} collections).`,
      });
    } catch (err) {
      setBackupFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Full database backup export failed.',
      });
    } finally {
      setExportingBackup(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="typo-page-heading text-[#172B46]">
            System Status &amp; Platform Synchronization
          </h1>
          <p className="mt-1 typo-body text-[#75869D]">
            Live telemetry across GitHub repository builds, Vercel production deployments, Firebase Firestore sync, and SWAS MAIL queue health.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {isSuperAdmin ? (
            <button
              type="button"
              onClick={() => void handleExportFullBackup()}
              disabled={exportingBackup}
              className="inline-flex items-center gap-2 px-4 py-2 typo-button text-white bg-[#15966B] hover:bg-[#117a57] rounded-md disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportingBackup ? 'Exporting Backup...' : 'Download Full Backup (JSON)'}</span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => void runHealthChecks()}
            disabled={checking}
            className="inline-flex items-center gap-2 px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
            <span>{checking ? 'Refreshing Telemetry...' : 'Verify Connectivity'}</span>
          </button>
        </div>
      </div>

      {loadError ? (
        <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-[#D34552] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{loadError}</span>
        </div>
      ) : null}

      {backupFeedback ? (
        <div
          className={`p-3.5 rounded-lg text-xs border ${
            backupFeedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-[#15966B]'
              : 'bg-red-50 border-red-200 text-[#D34552]'
          }`}
        >
          {backupFeedback.text}
        </div>
      ) : null}

      {rollbackFeedback ? (
        <div
          className={`p-3.5 rounded-lg text-xs border ${
            rollbackFeedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-[#15966B]'
              : 'bg-red-50 border-red-200 text-[#D34552]'
          }`}
        >
          {rollbackFeedback.text}
        </div>
      ) : null}

      {/* Top Connectivity Banner */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div
            className={`w-10 h-10 rounded-lg flex items-center justify-center ${
              report?.overallStatus === 'operational'
                ? 'bg-emerald-50 text-[#15966B]'
                : 'bg-amber-50 text-[#B45309]'
            }`}
          >
            {report?.overallStatus === 'operational' ? (
              <CheckCircle2 className="w-5 h-5" />
            ) : (
              <ShieldAlert className="w-5 h-5" />
            )}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <p className="typo-card-heading text-[#172B46]">Overall Platform Status</p>
              <StatusText status={report?.overallStatus || 'pending'} />
            </div>
            <p className="typo-meta text-[#75869D] mt-0.5">
              Canonical Origin:{' '}
              <a
                href={report?.productionUrl || 'https://swastasks-hub.vercel.app'}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-[#1265C8] hover:underline"
              >
                {report?.productionUrl || 'https://swastasks-hub.vercel.app'}
              </a>
            </p>
          </div>
        </div>

        <div className="text-right typo-meta text-[#75869D]">
          <p>
            Last Verified: <span className="text-[#172B46] font-medium">{formatTs(report?.checkedAt)}</span>
          </p>
          <p>
            Last Sync Write:{' '}
            <span className="text-[#172B46] font-medium">
              {formatTs(report?.lastSuccessfulSyncAt)}
            </span>
          </p>
        </div>
      </div>

      {/* 5 Core Subsystem Status Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="flex items-center justify-between text-[#75869D]">
            <p className="typo-meta">Express API Server</p>
            <Server className="w-4 h-4" />
          </div>
          <div className="mt-2">
            <StatusText status={report?.runtime.status || 'pending'} />
          </div>
          <p className="mt-1 typo-meta font-mono text-[#75869D] truncate">
            {report
              ? `Up ${report.runtime.uptimeSeconds}s · ${report.runtime.apiLatencyMs}ms`
              : 'Checking...'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="flex items-center justify-between text-[#75869D]">
            <p className="typo-meta">Firebase &amp; Firestore</p>
            <Database className="w-4 h-4" />
          </div>
          <div className="mt-2">
            <StatusText
              status={
                report?.firebase.firestoreReachable && clientFirestoreOk !== false
                  ? 'connected'
                  : report
                  ? 'error'
                  : 'pending'
              }
              label={
                report?.firebase.firestoreReachable && clientFirestoreOk !== false
                  ? 'Synchronized'
                  : report
                  ? 'Degraded'
                  : 'Checking'
              }
            />
          </div>
          <p className="mt-1 typo-meta font-mono text-[#75869D] truncate">
            {report
              ? `${report.firebase.firestoreLatencyMs}ms · ${report.firebase.projectId}`
              : firebaseRuntimeConfig.projectId}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="flex items-center justify-between text-[#75869D]">
            <p className="typo-meta">GitHub Repository</p>
            <GitBranch className="w-4 h-4" />
          </div>
          <div className="mt-2">
            <StatusText
              status={report?.github.status || 'pending'}
              label={
                report?.github.status === 'connected'
                  ? 'Connected'
                  : report?.github.status === 'not_configured'
                  ? 'Not Configured'
                  : report?.github.status === 'error'
                  ? 'Error'
                  : 'Checking'
              }
            />
          </div>
          <p className="mt-1 typo-meta font-mono text-[#75869D] truncate">
            {report?.github.repo || `Branch: ${report?.github.productionBranch || 'main'}`}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="flex items-center justify-between text-[#75869D]">
            <p className="typo-meta">Vercel Production</p>
            <Globe className="w-4 h-4" />
          </div>
          <div className="mt-2">
            <StatusText
              status={report?.vercel.status || 'pending'}
              label={
                report?.vercel.status === 'connected'
                  ? report.vercel.latestProductionDeployment?.state || 'Connected'
                  : report?.vercel.status === 'not_configured'
                  ? 'Not Configured'
                  : report?.vercel.status === 'error'
                  ? 'Error'
                  : 'Checking'
              }
            />
          </div>
          <p className="mt-1 typo-meta font-mono text-[#75869D] truncate">
            {report?.vercel.projectName ||
              (report?.vercel.runtime.runningOnVercel ? 'Serverless Active' : 'Local Runtime')}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="flex items-center justify-between text-[#75869D]">
            <p className="typo-meta">SWAS MAIL Queue</p>
            <Mail className="w-4 h-4" />
          </div>
          <div className="mt-2">
            <StatusText
              status={report?.email.emailConfigured ? 'connected' : 'not_configured'}
              label={
                report?.email.emailConfigured
                  ? report.email.emailProvider
                  : 'Not Configured'
              }
            />
          </div>
          <p className="mt-1 typo-meta font-mono text-[#75869D] truncate">
            {report
              ? `Sent: ${report.email.queue.sent} · Pending: ${report.email.queue.pending} · Dead: ${report.email.queue.deadLetter}`
              : '—'}
          </p>
        </div>
      </div>

      {/* GitHub & Vercel Telemetry Row */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* GitHub Panel */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-[#1265C8]" />
              <h2 className="typo-card-heading text-[#172B46]">
                GitHub Source &amp; CI Workflows
              </h2>
            </div>
            <span className="typo-meta font-mono text-[#75869D]">
              {report?.github.productionBranch || 'main'}
            </span>
          </div>

          {!report?.github.configured ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-4 space-y-2">
              <p className="typo-body font-semibold text-amber-900">
                GitHub API Telemetry Not Configured
              </p>
              <p className="typo-meta text-amber-800">
                Add server environment variables to stream live commits and GitHub Actions workflow runs directly into this Control Centre:
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                {(report?.github.missingEnvKeys || ['GITHUB_TOKEN', 'GITHUB_REPO']).map((key) => (
                  <code
                    key={key}
                    className="px-2 py-0.5 rounded bg-white border border-amber-200 text-xs font-mono text-amber-900"
                  >
                    {key}
                  </code>
                ))}
              </div>
              {report?.github.error ? (
                <p className="text-xs text-[#D34552] pt-1">{report.github.error}</p>
              ) : null}
            </div>
          ) : (
            <div className="space-y-4">
              {report.github.latestCommit ? (
                <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-slate-200 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#172B46]">
                      Latest Production Commit
                    </span>
                    <a
                      href={report.github.latestCommit.htmlUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-mono text-[#1265C8] hover:underline"
                    >
                      <span>{report.github.latestCommit.shortSha}</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                  <p className="typo-body text-[#172B46] font-medium">
                    {report.github.latestCommit.message}
                  </p>
                  <p className="typo-meta text-[#75869D]">
                    {report.github.latestCommit.authorName} ·{' '}
                    {formatTs(report.github.latestCommit.committedAt)}
                  </p>
                </div>
              ) : null}

              <div>
                <p className="typo-label text-[#172B46] mb-2">Recent GitHub Actions Runs</p>
                {report.github.recentWorkflowRuns.length === 0 ? (
                  <p className="typo-meta text-[#75869D]">No workflow runs recorded.</p>
                ) : (
                  <div className="overflow-x-auto border border-slate-200 rounded-lg">
                    <table className="w-full typo-table">
                      <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                        <tr>
                          <th className="px-3 py-2 font-medium">Workflow</th>
                          <th className="px-3 py-2 font-medium">Branch</th>
                          <th className="px-3 py-2 font-medium">Status</th>
                          <th className="px-3 py-2 font-medium text-right">Time</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {report.github.recentWorkflowRuns.map((run) => (
                          <tr key={run.id}>
                            <td className="px-3 py-2 font-medium text-[#172B46]">
                              <a
                                href={run.htmlUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="hover:text-[#1265C8] hover:underline"
                              >
                                {run.name}
                              </a>
                            </td>
                            <td className="px-3 py-2 font-mono text-xs text-[#75869D]">
                              {run.branch}
                            </td>
                            <td className="px-3 py-2">
                              <StatusText status={run.conclusion || run.status} />
                            </td>
                            <td className="px-3 py-2 text-right typo-meta text-[#75869D] tabular-nums">
                              {formatTs(run.createdAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Vercel Deployment Panel */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              <Globe className="w-4 h-4 text-[#1265C8]" />
              <h2 className="typo-card-heading text-[#172B46]">
                Vercel Deployments &amp; Rollback
              </h2>
            </div>
            <span className="typo-meta font-mono text-[#75869D]">
              {report?.vercel.runtime.vercelEnv || 'production'}
            </span>
          </div>

          {!report?.vercel.configured ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-4 space-y-2">
              <p className="typo-body font-semibold text-amber-900">
                Vercel Deployment API Not Configured
              </p>
              <p className="typo-meta text-amber-800">
                Add server environment variables to inspect deployment history and promote/rollback production builds from here:
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                {(report?.vercel.missingEnvKeys || ['VERCEL_TOKEN', 'VERCEL_PROJECT_ID']).map(
                  (key) => (
                    <code
                      key={key}
                      className="px-2 py-0.5 rounded bg-white border border-amber-200 text-xs font-mono text-amber-900"
                    >
                      {key}
                    </code>
                  )
                )}
              </div>
              {report?.vercel.runtime.gitCommitSha ? (
                <p className="typo-meta text-amber-900 pt-1">
                  Active Runtime Commit:{' '}
                  <code className="font-mono">
                    {report.vercel.runtime.gitCommitSha.slice(0, 7)}
                  </code>{' '}
                  ({report.vercel.runtime.gitCommitRef || 'unknown branch'})
                </p>
              ) : null}
              {report?.vercel.error ? (
                <p className="text-xs text-[#D34552] pt-1">{report.vercel.error}</p>
              ) : null}
            </div>
          ) : (
            <div className="space-y-3">
              {report.vercel.deployments.length === 0 ? (
                <p className="typo-meta text-[#75869D]">No Vercel deployments returned.</p>
              ) : (
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full typo-table">
                    <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                      <tr>
                        <th className="px-3 py-2 font-medium">Commit / Target</th>
                        <th className="px-3 py-2 font-medium">State</th>
                        <th className="px-3 py-2 font-medium">Created</th>
                        <th className="px-3 py-2 font-medium text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {report.vercel.deployments.map((dep) => (
                        <tr key={dep.uid}>
                          <td className="px-3 py-2">
                            <p className="text-xs font-semibold text-[#172B46] truncate max-w-[220px]">
                              {dep.commitMessage || dep.name}
                            </p>
                            <p className="text-[11px] font-mono text-[#75869D]">
                              {dep.commitSha ? dep.commitSha.slice(0, 7) : dep.uid.slice(0, 10)} ·{' '}
                              {dep.target || 'preview'}
                            </p>
                          </td>
                          <td className="px-3 py-2">
                            <StatusText status={dep.state.toLowerCase()} label={dep.state} />
                          </td>
                          <td className="px-3 py-2 typo-meta text-[#75869D] tabular-nums">
                            {formatTs(dep.createdAt)}
                          </td>
                          <td className="px-3 py-2 text-right space-x-2 whitespace-nowrap">
                            {dep.inspectorUrl ? (
                              <a
                                href={dep.inspectorUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#1265C8] hover:underline"
                              >
                                <span>Inspect</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            ) : null}
                            {isSuperAdmin && dep.canRollback ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setRollbackTarget({
                                    uid: dep.uid,
                                    commitSha: dep.commitSha,
                                    url: dep.url,
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-300 bg-amber-50 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Rollback</span>
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Centralized Release Version Governance & Live Propagation */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div className="flex items-center gap-2">
            <Rocket className="w-4 h-4 text-[#1265C8]" />
            <div>
              <h2 className="typo-card-heading text-[#172B46]">
                Release Governance &amp; Live Subaccount Updates
              </h2>
              <p className="typo-meta text-[#75869D]">
                Only validated READY production deployments propagate update prompts across active subaccounts.
              </p>
            </div>
          </div>

          {isSuperAdmin ? (
            <button
              type="button"
              disabled={syncingRelease}
              onClick={() => void handleSyncVercelReleases()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-[#172B46] disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingRelease ? 'animate-spin' : ''}`} />
              <span>{syncingRelease ? 'Syncing Release...' : 'Sync READY Deployment'}</span>
            </button>
          ) : null}
        </div>

        {releaseFeedback ? (
          <div
            className={`p-3 rounded-lg text-xs border ${
              releaseFeedback.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-[#15966B]'
                : 'bg-red-50 border-red-200 text-[#D34552]'
            }`}
          >
            {releaseFeedback.text}
          </div>
        ) : null}

        <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 typo-meta">
          <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200">
            <dt className="text-[#75869D]">Published Live Version</dt>
            <dd className="mt-1 font-mono font-semibold text-[#172B46]">
              {releaseInfo?.manifest.currentVersion || releaseInfo?.runtime.version || '—'}
            </dd>
          </div>
          <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200">
            <dt className="text-[#75869D]">Previous Version</dt>
            <dd className="mt-1 font-mono text-[#172B46]">
              {releaseInfo?.manifest.previousVersion || '—'}
            </dd>
          </div>
          <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200">
            <dt className="text-[#75869D]">Deployment Branch &amp; State</dt>
            <dd className="mt-1 text-[#172B46]">
              <span className="font-mono">{releaseInfo?.manifest.branch || 'main'}</span> ·{' '}
              <StatusText
                status={(releaseInfo?.manifest.deploymentStatus || 'READY').toLowerCase()}
                label={releaseInfo?.manifest.deploymentStatus || 'READY'}
              />
            </dd>
          </div>
          <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200">
            <dt className="text-[#75869D]">Published At</dt>
            <dd className="mt-1 text-[#172B46] tabular-nums">
              {formatTs(releaseInfo?.manifest.deploymentDate || releaseInfo?.runtime.builtAt)}
            </dd>
          </div>
        </dl>

        {isSuperAdmin ? (
          <div className="p-4 rounded-lg bg-[#F8FAFC] border border-slate-200 space-y-3">
            <label className="block typo-label text-[#172B46]">
              Broadcast Release Notes for Version {releaseInfo?.runtime.version || ''}
            </label>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                type="text"
                value={releaseNotesInput}
                onChange={(e) => setReleaseNotesInput(e.target.value)}
                placeholder="Describe approved platform updates for active users..."
                className="flex-1 px-3 py-2 typo-input bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1265C8]"
              />
              <button
                type="button"
                disabled={publishingRelease}
                onClick={() => void handlePublishRelease()}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-60 cursor-pointer shrink-0"
              >
                <Rocket className="w-3.5 h-3.5" />
                <span>{publishingRelease ? 'Publishing...' : 'Publish Live Update'}</span>
              </button>
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="border border-slate-200 rounded-lg p-3.5 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#172B46]">
              <History className="w-3.5 h-3.5 text-[#1265C8]" />
              <span>Release &amp; Rollback Log ({releaseInfo?.releases.length || 0})</span>
            </div>
            {!releaseInfo || releaseInfo.releases.length === 0 ? (
              <p className="typo-meta text-[#75869D]">
                No manual release or rollback entries recorded yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 max-h-48 overflow-y-auto">
                {releaseInfo.releases.slice(0, 8).map((rel) => (
                  <div key={rel.releaseId} className="py-2 text-xs space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-[#172B46]">
                        {rel.version} ({rel.source})
                      </span>
                      <span className="text-[11px] text-[#75869D] tabular-nums">
                        {formatTs(rel.createdAt)}
                      </span>
                    </div>
                    <p className="text-[#546881]">{rel.releaseNotes}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="border border-slate-200 rounded-lg p-3.5 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#172B46]">
              <AlertTriangle className="w-3.5 h-3.5 text-[#B45309]" />
              <span>
                Blocked / Failed Deployments ({releaseInfo?.manifest.failedDeployments.length || 0})
              </span>
            </div>
            {!releaseInfo || releaseInfo.manifest.failedDeployments.length === 0 ? (
              <p className="typo-meta text-[#15966B]">
                Zero failed deployments recorded; only validated READY builds reach live users.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 max-h-48 overflow-y-auto">
                {releaseInfo.manifest.failedDeployments.map((f) => (
                  <div key={f.deploymentId} className="py-2 text-xs space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[#D34552]">
                        {f.commitSha ? f.commitSha.slice(0, 7) : f.deploymentId} · {f.state}
                      </span>
                      <span className="text-[11px] text-[#75869D] tabular-nums">
                        {formatTs(f.createdAt)}
                      </span>
                    </div>
                    <p className="text-[#546881]">{f.reason}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Firebase Config Sync & Queue Breakdown */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
          <Activity className="w-4 h-4 text-[#1265C8]" />
          <h2 className="typo-card-heading text-[#172B46]">
            Firebase Sync, Storage &amp; Email Queue Details
          </h2>
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 typo-meta">
          <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200">
            <dt className="text-[#75869D]">Firebase Project &amp; DB</dt>
            <dd className="mt-1 font-mono text-[#172B46] truncate">
              {firebaseRuntimeConfig.projectId} / {firebaseRuntimeConfig.firestoreDatabaseId}
            </dd>
          </div>
          <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200">
            <dt className="text-[#75869D]">Public Config Synced At</dt>
            <dd className="mt-1 text-[#172B46] tabular-nums">
              {formatTs(report?.firebase.publicConfigUpdatedAt)}
            </dd>
          </div>
          <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200">
            <dt className="text-[#75869D]">Support Portal Synced At</dt>
            <dd className="mt-1 text-[#172B46] tabular-nums">
              {formatTs(report?.firebase.supportConfigUpdatedAt)}
            </dd>
          </div>
          <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200">
            <dt className="text-[#75869D]">Platform Switches</dt>
            <dd className="mt-1 text-[#172B46]">
              Maintenance:{' '}
              <strong>{report?.firebase.maintenanceMode ? 'ON' : 'OFF'}</strong> · Registrations:{' '}
              <strong>{report?.firebase.registrationOpen !== false ? 'OPEN' : 'PAUSED'}</strong>
            </dd>
          </div>
        </dl>

        {clientFirestoreErr || report?.firebase.firestoreError ? (
          <div className="p-3 rounded bg-red-50 border border-red-200 text-xs text-[#D34552]">
            {clientFirestoreErr || report?.firebase.firestoreError}
          </div>
        ) : null}
      </div>

      <FirebaseQuotaMonitorCard />

      {/* Recent Errors & Config Audit Diffs */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <h2 className="typo-card-heading text-[#172B46]">
            Recent Platform Errors &amp; Delivery Alerts ({report?.recentErrors.length || 0})
          </h2>
          {!report || report.recentErrors.length === 0 ? (
            <p className="typo-meta text-[#15966B]">
              Zero unresolved system errors or dead-letter notification alerts reported.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {report.recentErrors.map((err) => (
                <div key={err.id} className="p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#172B46]">{err.title}</span>
                    <StatusText status={err.severity} />
                  </div>
                  <p className="text-xs text-[#546881]">{err.detail}</p>
                  <p className="text-[11px] font-mono text-[#75869D]">
                    {err.source} · {formatTs(err.createdAt)}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <h2 className="typo-card-heading text-[#172B46]">
            Recent Configuration Sync Audits ({report?.recentConfigAudits?.length || 0})
          </h2>
          {!report || !report.recentConfigAudits || report.recentConfigAudits.length === 0 ? (
            <p className="typo-meta text-[#75869D]">No recent configuration audit events.</p>
          ) : (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {(report.recentConfigAudits || []).map((audit) => (
                <div key={audit.eventId} className="p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#172B46]">{audit.action}</span>
                    <span className="text-[11px] font-mono text-[#75869D]">
                      {formatTs(audit.createdAt)}
                    </span>
                  </div>
                  <p className="text-xs text-[#546881]">
                    Record: <span className="font-mono">{audit.affectedRecord}</span> · By:{' '}
                    {audit.actorEmail}
                  </p>
                  {audit.changedFields.length > 0 ? (
                    <p className="text-[11px] text-[#1265C8]">
                      Changed fields: {audit.changedFields.join(', ')}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <ConfirmModal
        open={Boolean(rollbackTarget)}
        danger
        title="Confirm Vercel Production Rollback"
        description={
          rollbackTarget
            ? `Promote deployment ${rollbackTarget.uid}${
                rollbackTarget.commitSha ? ` (commit ${rollbackTarget.commitSha.slice(0, 7)})` : ''
              } to become the active production site at https://swastasks-hub.vercel.app?`
            : ''
        }
        confirmLabel="Promote Rollback"
        onCancel={() => setRollbackTarget(null)}
        onConfirm={() => void executeRollback()}
      />
    </div>
  );
}
