import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  ShieldCheck,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { OFFICIAL_PLATFORM_URL } from '../../config/platformIdentity';
import { useAuth } from '../../context/AuthContext';
import { copyUniversalLinkToClipboard } from '../../lib/universalLinks';
import {
  decideAdminProposal,
  fetchMarketplaceDocuments,
  fetchMarketplaceProposals,
  getProtectedDocumentDownloadUrl,
  resolveUniversalLinkApi,
  updateStructuredProposal,
  type UniversalLinkResolveResponse,
} from '../../services/firestoreService';
import type { TaskDocumentRecord, TaskProposal, UniversalLinkEntityType } from '../../types/admin';
import { PublicFooter } from '../public/PublicFooter';
import { PublicHeader } from '../public/PublicHeader';
import { TaskWorkspaceView } from '../marketplace/TaskWorkspaceView';
import { UniversalLinkErrorView } from './UniversalLinkErrorView';

interface UniversalDeepLinkPageProps {
  mode: 'short_code' | 'proposal' | 'assignment' | 'document' | 'dispute';
  identifier: string;
  onNavigate: (path: string) => void;
}

export function UniversalDeepLinkPage({
  mode,
  identifier,
  onNavigate,
}: UniversalDeepLinkPageProps) {
  const { firebaseUser, resolvedRole, loading: authLoading, logout } = useAuth();
  const [resolving, setResolving] = useState(true);
  const [linkResult, setLinkResult] = useState<UniversalLinkResolveResponse | null>(null);
  const [resolvedEntity, setResolvedEntity] = useState<{
    entityType: UniversalLinkEntityType;
    entityId: string;
    targetPath: string;
  } | null>(null);

  // Entity-specific payloads (for proposal / document / dispute)
  const [proposal, setProposal] = useState<TaskProposal | null>(null);
  const [proposalDocs, setProposalDocs] = useState<TaskDocumentRecord[]>([]);
  const [docMeta, setDocMeta] = useState<{
    doc: TaskDocumentRecord;
    downloadUrl: string;
  } | null>(null);
  const [entityError, setEntityError] = useState<{
    status: 'not_found' | 'unauthorized' | 'invalid';
    message: string;
  } | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const currentFullPath =
    typeof window !== 'undefined'
      ? `${window.location.pathname}${window.location.search}`
      : '/';

  const loadResolution = useCallback(async () => {
    setResolving(true);
    setEntityError(null);
    setProposal(null);
    setDocMeta(null);

    try {
      const entityTypeForMode: UniversalLinkEntityType | undefined =
        mode === 'proposal'
          ? 'proposal'
          : mode === 'assignment'
          ? 'assignment'
          : mode === 'document'
          ? 'document'
          : mode === 'dispute'
          ? 'dispute'
          : undefined;

      const resolved = await resolveUniversalLinkApi(
        mode === 'short_code'
          ? { code: identifier }
          : { entityType: entityTypeForMode, entityId: identifier }
      );
      setLinkResult(resolved);

      if (!resolved.ok || !resolved.link) {
        return;
      }

      const link = resolved.link;
      if (resolved.requiresSignIn) {
        return;
      }

      // Immediate route handoffs for public task, invitation, password reset, verification, or admin/withdrawal routes
      if (link.entityType === 'task') {
        onNavigate(`/tasks/${encodeURIComponent(link.entityId)}`);
        return;
      }
      if (link.entityType === 'invitation') {
        onNavigate(`/join/${encodeURIComponent(link.entityId)}`);
        return;
      }
      if (link.entityType === 'admin_route' || link.entityType === 'withdrawal') {
        if (resolvedRole === 'super_admin' || resolvedRole === 'staff') {
          onNavigate(link.targetPath || '/control-centre');
        } else {
          setEntityError({
            status: 'unauthorized',
            message: 'Administrator privileges are required to open this Control Centre link.',
          });
        }
        return;
      }

      setResolvedEntity({
        entityType: link.entityType,
        entityId: link.entityId,
        targetPath: link.targetPath,
      });

      if (link.entityType === 'proposal') {
        const [allProps, docs] = await Promise.all([
          fetchMarketplaceProposals(),
          fetchMarketplaceDocuments({ proposalId: link.entityId }).catch(() => []),
        ]);
        const match = allProps.find(
          (p) => p.proposalId === link.entityId || p.bidId === link.entityId
        );
        if (!match) {
          setEntityError({
            status: 'unauthorized',
            message:
              'Proposal not found or you do not have permission to inspect this proposal.',
          });
          return;
        }
        setProposal(match);
        setProposalDocs(docs);
      } else if (link.entityType === 'document') {
        try {
          const data = await getProtectedDocumentDownloadUrl(link.entityId);
          setDocMeta({ doc: data.document, downloadUrl: data.downloadUrl });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Unable to open protected document.';
          setEntityError({
            status: msg.toLowerCase().includes('not found') ? 'not_found' : 'unauthorized',
            message: msg,
          });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to resolve Universal Link.';
      setEntityError({
        status: 'invalid',
        message: msg,
      });
    } finally {
      setResolving(false);
    }
  }, [mode, identifier, onNavigate, resolvedRole]);

  useEffect(() => {
    if (authLoading) return;
    void loadResolution();
  }, [authLoading, firebaseUser?.uid, loadResolution]);

  const handleBackToWorkspace = () => {
    if (resolvedRole === 'super_admin' || resolvedRole === 'staff') {
      onNavigate('/control-centre');
    } else if (resolvedRole === 'client') {
      onNavigate('/client/dashboard');
    } else if (resolvedRole === 'worker') {
      onNavigate('/worker/dashboard');
    } else {
      onNavigate('/');
    }
  };

  if (authLoading || resolving) {
    return (
      <div className="min-h-screen bg-[#f3f6fa] flex flex-col">
        <PublicHeader
          currentRoute="tasks"
          isAuthenticated={Boolean(firebaseUser)}
          onNavigate={onNavigate}
        />
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="text-center space-y-2.5">
            <div className="w-8 h-8 border-2 border-[#1265c8] border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-sm text-[#5b6d85]">Resolving Universal Link across devices...</p>
          </div>
        </main>
        <PublicFooter onNavigate={onNavigate} />
      </div>
    );
  }

  if (linkResult && (!linkResult.ok || !linkResult.link)) {
    const code = linkResult.code || 'not_found';
    const reason =
      code === 'expired'
        ? 'expired'
        : code === 'revoked'
        ? 'revoked'
        : code === 'consumed'
        ? 'consumed'
        : code === 'invalid'
        ? 'invalid'
        : 'not_found';
    return (
      <UniversalLinkErrorView
        code={reason}
        message={linkResult.error}
        nextPath={currentFullPath}
        isAuthenticated={Boolean(firebaseUser)}
        onNavigate={onNavigate}
      />
    );
  }

  if (linkResult?.requiresSignIn && !firebaseUser) {
    return (
      <UniversalLinkErrorView
        code="sign_in_required"
        message="Please sign in to your SWAS TASKS account to open this protected link. Your destination will load automatically."
        nextPath={linkResult.link?.targetPath || currentFullPath}
        isAuthenticated={false}
        onNavigate={onNavigate}
      />
    );
  }

  if (entityError) {
    return (
      <UniversalLinkErrorView
        code={entityError.status}
        message={entityError.message}
        nextPath={currentFullPath}
        isAuthenticated={Boolean(firebaseUser)}
        onSignOutAndSwitch={() => {
          void logout().then(() => {
            onNavigate(`/login?next=${encodeURIComponent(currentFullPath)}`);
          });
        }}
        onNavigate={onNavigate}
      />
    );
  }

  const entityType = resolvedEntity?.entityType;
  const entityId = resolvedEntity?.entityId || identifier;

  return (
    <div className="min-h-screen bg-[#f3f6fa] flex flex-col">
      <PublicHeader
        currentRoute="tasks"
        isAuthenticated={Boolean(firebaseUser)}
        onNavigate={onNavigate}
      />

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleBackToWorkspace}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#d6e0ec] bg-white hover:bg-[#f2f6fb] text-xs font-medium text-[#273852]"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Return to Workspace
          </button>

          {linkResult?.link?.canonicalUrl && (
            <button
              type="button"
              onClick={() => {
                void copyUniversalLinkToClipboard(linkResult.link!.canonicalUrl).then((ok) => {
                  if (ok) {
                    setCopiedUrl(true);
                    setTimeout(() => setCopiedUrl(false), 2000);
                  }
                });
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#d6e0ec] bg-white hover:bg-[#f2f6fb] text-xs font-medium text-[#273852]"
            >
              {copiedUrl ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  Canonical URL Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  Copy Universal URL
                </>
              )}
            </button>
          )}
        </div>

        {actionMsg && (
          <div className="px-4 py-2.5 rounded border border-emerald-200 bg-emerald-50 text-xs text-emerald-800">
            {actionMsg}
          </div>
        )}

        {entityType === 'assignment' && (
          <TaskWorkspaceView
            assignmentId={entityId}
            onBack={handleBackToWorkspace}
            onNavigate={onNavigate}
          />
        )}

        {entityType === 'document' && docMeta && (
          <div className="bg-white border border-[#dce4ef] rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-[#e5ecf5] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-9 h-9 rounded border border-[#dce4ef] bg-[#f4f7fb] flex items-center justify-center shrink-0">
                  <FileText className="w-4 h-4 text-[#1265c8]" />
                </div>
                <div className="min-w-0">
                  <h1 className="text-base font-bold text-[#162538] truncate">
                    {docMeta.doc.fileName}
                  </h1>
                  <p className="text-xs text-[#60728a] mt-0.5 tabular-nums">
                    {(docMeta.doc.extension || 'file').toUpperCase()} · v{docMeta.doc.version} ·
                    Uploaded by {docMeta.doc.uploadedByName || 'Participant'}
                  </p>
                </div>
              </div>
              <a
                href={docMeta.downloadUrl}
                target="_blank"
                rel="noopener noreferrer"
                download={docMeta.doc.fileName}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-[#1265c8] hover:bg-[#0d54aa] text-white text-xs font-semibold whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                Download Protected File
              </a>
            </div>

            <div className="p-4 bg-[#f4f7fb] flex items-center justify-center min-h-[340px]">
              {['png', 'jpg', 'jpeg'].includes(docMeta.doc.extension.toLowerCase()) ? (
                <img
                  src={docMeta.downloadUrl}
                  alt={docMeta.doc.fileName}
                  className="max-w-full max-h-[70vh] object-contain rounded border border-[#dce4ef] bg-white"
                />
              ) : docMeta.doc.extension.toLowerCase() === 'pdf' ? (
                <iframe
                  src={docMeta.downloadUrl}
                  title={docMeta.doc.fileName}
                  className="w-full h-[70vh] rounded border border-[#dce4ef] bg-white"
                />
              ) : (
                <div className="text-center space-y-2">
                  <p className="text-xs text-[#4a5b73]">
                    Preview unavailable for .{docMeta.doc.extension} files. Use Download above.
                  </p>
                  <a
                    href={docMeta.downloadUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1265c8] hover:underline"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open Signed Storage Link
                  </a>
                </div>
              )}
            </div>
          </div>
        )}

        {entityType === 'proposal' && proposal && (
          <div className="bg-white border border-[#dce4ef] rounded-lg p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#edf2f8] pb-3">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#1265c8]">
                  Structured Task Proposal · {proposal.status.replace(/_/g, ' ').toUpperCase()}
                </p>
                <h1 className="text-lg font-bold text-[#142235] mt-0.5">
                  {proposal.taskTitle || `Task ${proposal.taskId}`}
                </h1>
                <p className="text-xs text-[#5d6f87] mt-0.5 tabular-nums">
                  Submitted by {proposal.workerName} · Proposed KES{' '}
                  {Number(proposal.amountKes || 0).toLocaleString()} · ETA{' '}
                  {proposal.estimatedDeliveryTime}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onNavigate(`/tasks/${encodeURIComponent(proposal.taskId)}`)}
                  className="px-3 py-1.5 rounded border border-[#d6e0ec] text-xs font-medium text-[#273852] hover:bg-[#f2f6fb]"
                >
                  Open Task Brief
                </button>
                {proposal.assignmentId && (
                  <button
                    type="button"
                    onClick={() =>
                      onNavigate(`/assignments/${encodeURIComponent(proposal.assignmentId!)}`)
                    }
                    className="px-3 py-1.5 rounded bg-[#1265c8] text-white text-xs font-semibold"
                  >
                    Open Delivery Workspace
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#556780]">
                  Proposed Approach & Execution Plan
                </p>
                <p className="text-xs text-[#1d2d42] mt-1 whitespace-pre-line leading-relaxed">
                  {proposal.proposedApproach}
                </p>
              </div>
              {proposal.relevantExperience && (
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#556780]">
                    Relevant Experience
                  </p>
                  <p className="text-xs text-[#1d2d42] mt-1 whitespace-pre-line">
                    {proposal.relevantExperience}
                  </p>
                </div>
              )}
              {proposal.comments && (
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#556780]">
                    Additional Comments
                  </p>
                  <p className="text-xs text-[#1d2d42] mt-1 whitespace-pre-line">
                    {proposal.comments}
                  </p>
                </div>
              )}
            </div>

            {proposalDocs.length > 0 && (
              <div className="pt-2 border-t border-[#edf2f8]">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#556780] mb-2">
                  Supporting Proposal Attachments ({proposalDocs.length})
                </p>
                <div className="space-y-2">
                  {proposalDocs.map((d) => (
                    <div
                      key={d.docId}
                      className="px-3 py-2 rounded border border-[#dce4ef] bg-[#fafcfe] flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="truncate font-medium text-[#162538]">{d.fileName}</span>
                      <button
                        type="button"
                        onClick={() => onNavigate(`/documents/${encodeURIComponent(d.docId)}`)}
                        className="text-[#1265c8] font-semibold hover:underline shrink-0"
                      >
                        Inspect Document
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(resolvedRole === 'super_admin' || resolvedRole === 'staff') &&
              proposal.status !== 'accepted' &&
              proposal.status !== 'withdrawn' && (
                <div className="pt-3 border-t border-[#edf2f8] flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={async () => {
                      setActionBusy(true);
                      try {
                        await decideAdminProposal(proposal.proposalId, { decision: 'shortlist' });
                        setActionMsg('Proposal shortlisted.');
                        await loadResolution();
                      } finally {
                        setActionBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#d6e0ec] bg-white hover:bg-[#f2f6fb] text-xs font-semibold text-[#162538]"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-[#1265c8]" />
                    Shortlist Proposal
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={async () => {
                      setActionBusy(true);
                      try {
                        const res = await decideAdminProposal(proposal.proposalId, {
                          decision: 'approve_allocate',
                        });
                        if (res.assignment?.assignmentId) {
                          onNavigate(
                            `/assignments/${encodeURIComponent(res.assignment.assignmentId)}`
                          );
                        } else {
                          await loadResolution();
                        }
                      } finally {
                        setActionBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-[#1265c8] hover:bg-[#0d54aa] text-white text-xs font-semibold"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    Approve & Allocate Worker
                  </button>
                </div>
              )}

            {resolvedRole === 'worker' &&
              firebaseUser?.uid === proposal.workerUid &&
              (proposal.status === 'submitted' || proposal.status === 'pending') && (
                <div className="pt-3 border-t border-[#edf2f8] flex justify-end">
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={async () => {
                      setActionBusy(true);
                      try {
                        await updateStructuredProposal(proposal.proposalId, { withdraw: true });
                        setActionMsg('Proposal withdrawn.');
                        await loadResolution();
                      } finally {
                        setActionBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-red-200 bg-red-50 text-xs font-semibold text-red-700"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    Withdraw Proposal
                  </button>
                </div>
              )}
          </div>
        )}

        {entityType === 'dispute' && (
          <div className="bg-white border border-[#dce4ef] rounded-lg p-6 space-y-3">
            <div className="flex items-center gap-2 text-amber-700 font-bold text-sm">
              <AlertTriangle className="w-4 h-4" />
              <span>Dispute Reference {entityId}</span>
            </div>
            <p className="text-xs text-[#43556d]">
              This dispute case is governed inside your workspace under Control Centre supervision.
              Open your dashboard or Assignment Workspace to view full evidence and messages.
            </p>
            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={handleBackToWorkspace}
                className="px-3.5 py-2 rounded bg-[#1265c8] text-white text-xs font-semibold"
              >
                Open Workspace Dashboard
              </button>
              <a
                href={`${OFFICIAL_PLATFORM_URL}/support`}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate('/contact');
                }}
                className="px-3.5 py-2 rounded border border-[#d6e0ec] text-xs font-medium text-[#273852]"
              >
                Contact Support
              </a>
            </div>
          </div>
        )}
      </main>

      <PublicFooter onNavigate={onNavigate} />
    </div>
  );
}
