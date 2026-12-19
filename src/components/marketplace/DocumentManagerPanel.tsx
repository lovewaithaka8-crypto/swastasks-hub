import React, { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FileText,
  History,
  Image as ImageIcon,
  Lock,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import { buildDocumentUrl } from '../../config/platformIdentity';
import { copyUniversalLinkToClipboard } from '../../lib/universalLinks';
import {
  ALLOWED_MARKETPLACE_EXTENSIONS,
  getProtectedDocumentDownloadUrl,
  uploadMarketplaceDocumentFile,
} from '../../services/firestoreService';
import type { TaskDocumentCategory, TaskDocumentRecord } from '../../types/admin';

interface ActiveUploadState {
  id: string;
  fileName: string;
  sizeBytes: number;
  progress: number;
  error?: string;
  cancelled?: boolean;
  file?: File;
  replacesDocId?: string;
  cancelFn?: () => void;
}

interface DocumentManagerPanelProps {
  taskId: string;
  category: TaskDocumentCategory;
  proposalId?: string;
  assignmentId?: string;
  submissionId?: string;
  documents: TaskDocumentRecord[];
  canUpload?: boolean;
  canReplace?: boolean;
  title?: string;
  subtitle?: string;
  maxSizeMb?: number;
  emptyLabel?: string;
  onDocumentsChange?: (nextDocs: TaskDocumentRecord[]) => void;
  onDocumentUploaded?: (doc: TaskDocumentRecord) => void;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatShortDate(iso?: string): string {
  if (!iso) return 'Just now';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getFileIcon(ext: string) {
  const lower = ext.toLowerCase();
  if (lower === 'png' || lower === 'jpg' || lower === 'jpeg' || lower === 'webp') {
    return ImageIcon;
  }
  if (lower === 'xls' || lower === 'xlsx' || lower === 'csv') {
    return FileSpreadsheet;
  }
  return FileText;
}

export function DocumentManagerPanel({
  taskId,
  category,
  proposalId,
  assignmentId,
  submissionId,
  documents,
  canUpload = false,
  canReplace = false,
  title = 'Project Documents & Attachments',
  subtitle = 'PDF, Word, Excel, PowerPoint, CSV, TXT, Images or ZIP · Protected Storage',
  maxSizeMb = 25,
  emptyLabel = 'No documents uploaded yet.',
  onDocumentsChange,
  onDocumentUploaded,
}: DocumentManagerPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const [replaceTargetDocId, setReplaceTargetDocId] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploads, setUploads] = useState<ActiveUploadState[]>([]);
  const [showSuperseded, setShowSuperseded] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedDocId, setCopiedDocId] = useState<string | null>(null);

  const [previewDoc, setPreviewDoc] = useState<{
    doc: TaskDocumentRecord;
    url: string;
    textContent?: string;
  } | null>(null);
  const [loadingDocId, setLoadingDocId] = useState<string | null>(null);

  const visibleDocuments = useMemo(() => {
    const filtered = documents.filter((d) =>
      showSuperseded ? true : d.isSuperseded !== true
    );
    return [...filtered].sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
  }, [documents, showSuperseded]);

  const supersededCount = useMemo(
    () => documents.filter((d) => d.isSuperseded === true).length,
    [documents]
  );

  const runSingleUpload = async (
    uploadId: string,
    file: File,
    replacesDocId?: string
  ): Promise<TaskDocumentRecord | null> => {
    const maxBytes = maxSizeMb * 1024 * 1024;
    let cancelHandle: (() => void) | undefined;

    setUploads((prev) => {
      const exists = prev.some((u) => u.id === uploadId);
      const nextItem: ActiveUploadState = {
        id: uploadId,
        fileName: file.name,
        sizeBytes: file.size,
        progress: 2,
        file,
        replacesDocId,
      };
      return exists ? prev.map((u) => (u.id === uploadId ? nextItem : u)) : [...prev, nextItem];
    });

    try {
      const res = await uploadMarketplaceDocumentFile({
        file,
        category,
        taskId,
        proposalId,
        assignmentId,
        submissionId,
        replacesDocId,
        maxSizeBytes: maxBytes,
        onProgress: (percent) => {
          setUploads((prev) =>
            prev.map((u) => (u.id === uploadId ? { ...u, progress: percent } : u))
          );
        },
        onTaskCreated: (cancel) => {
          cancelHandle = cancel;
          setUploads((prev) =>
            prev.map((u) => (u.id === uploadId ? { ...u, cancelFn: cancel } : u))
          );
        },
      });

      const uploaded = res.document;
      setUploads((prev) => prev.map((u) => (u.id === uploadId ? { ...u, progress: 100 } : u)));
      setTimeout(() => {
        setUploads((prev) => prev.filter((u) => u.id !== uploadId));
      }, 700);
      return uploaded;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed.';
      const isCancelled = /cancel/i.test(msg);
      setUploads((prev) =>
        prev.map((u) =>
          u.id === uploadId
            ? {
                ...u,
                error: msg,
                cancelled: isCancelled,
                cancelFn: cancelHandle,
              }
            : u
        )
      );
      if (!isCancelled) setActionError(msg);
      return null;
    }
  };

  const applyUploadedDocument = (
    uploaded: TaskDocumentRecord,
    workingDocs: TaskDocumentRecord[],
    replacesDocId?: string
  ): TaskDocumentRecord[] => {
    let nextDocs = workingDocs;
    if (replacesDocId) {
      nextDocs = nextDocs.map((d) =>
        d.docId === replacesDocId
          ? { ...d, isSuperseded: true, replacedByDocId: uploaded.docId }
          : d
      );
    }
    nextDocs = [uploaded, ...nextDocs.filter((d) => d.docId !== uploaded.docId)];
    onDocumentsChange?.(nextDocs);
    onDocumentUploaded?.(uploaded);
    return nextDocs;
  };

  const processFiles = async (fileList: FileList | File[], replacesDocId?: string) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setActionError(null);

    const maxBytes = maxSizeMb * 1024 * 1024;
    let workingDocs = [...documents];

    for (const file of files) {
      const uploadId = `up_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const ext = file.name.includes('.') ? file.name.split('.').pop()?.toLowerCase() || '' : '';

      if (!ALLOWED_MARKETPLACE_EXTENSIONS.has(ext)) {
        setActionError(
          `"${file.name}" skipped: unsupported file type (.${ext || 'unknown'}). Allowed: PDF, DOC, DOCX, XLS, XLSX, PPT, PPTX, CSV, TXT, JPG, PNG, WEBP, ZIP.`
        );
        continue;
      }
      if (file.size === 0) {
        setActionError(`"${file.name}" skipped: the selected file is empty.`);
        continue;
      }
      if (file.size > maxBytes) {
        setActionError(
          `"${file.name}" (${formatFileSize(file.size)}) exceeds the ${maxSizeMb} MB file size limit.`
        );
        continue;
      }

      const uploaded = await runSingleUpload(uploadId, file, replacesDocId);
      if (uploaded) {
        workingDocs = applyUploadedDocument(uploaded, workingDocs, replacesDocId);
      }
    }
  };

  const handleRetryUpload = async (item: ActiveUploadState) => {
    if (!item.file) return;
    setActionError(null);
    const uploaded = await runSingleUpload(item.id, item.file, item.replacesDocId);
    if (uploaded) {
      applyUploadedDocument(uploaded, [...documents], item.replacesDocId);
    }
  };

  const handleCancelUpload = (item: ActiveUploadState) => {
    if (item.cancelFn) {
      item.cancelFn();
    } else {
      setUploads((prev) => prev.filter((u) => u.id !== item.id));
    }
  };

  const handleDismissUpload = (uploadId: string) => {
    setUploads((prev) => prev.filter((u) => u.id !== uploadId));
  };

  const handleProtectedDownload = async (doc: TaskDocumentRecord) => {
    setActionError(null);
    setLoadingDocId(doc.docId);
    try {
      const { downloadUrl } = await getProtectedDocumentDownloadUrl(doc.docId);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.download = doc.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to download document.');
    } finally {
      setLoadingDocId(null);
    }
  };

  const handlePreview = async (doc: TaskDocumentRecord) => {
    setActionError(null);
    setLoadingDocId(doc.docId);
    try {
      const { downloadUrl } = await getProtectedDocumentDownloadUrl(doc.docId);
      const ext = (doc.extension || '').toLowerCase();
      if (ext === 'txt' || ext === 'csv') {
        try {
          const resp = await fetch(downloadUrl);
          const text = await resp.text();
          setPreviewDoc({
            doc,
            url: downloadUrl,
            textContent: text.slice(0, 60000),
          });
        } catch {
          setPreviewDoc({ doc, url: downloadUrl });
        }
      } else {
        setPreviewDoc({ doc, url: downloadUrl });
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to preview document.');
    } finally {
      setLoadingDocId(null);
    }
  };

  const handleCopyDocLink = async (doc: TaskDocumentRecord) => {
    const url = doc.canonicalUrl || buildDocumentUrl(doc.docId);
    const copied = await copyUniversalLinkToClipboard(url);
    if (copied) {
      setCopiedDocId(doc.docId);
      setTimeout(() => setCopiedDocId((cur) => (cur === doc.docId ? null : cur)), 2000);
    }
  };

  return (
    <div className="border border-[#dce4ef] rounded-lg bg-white overflow-hidden">
      <div className="px-4 py-3 border-b border-[#e5ecf5] flex flex-wrap items-center justify-between gap-3 bg-[#f9fbfd]">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#18263a]">
            <Lock className="w-3.5 h-3.5 text-[#1265c8] shrink-0" />
            <span>{title}</span>
          </div>
          <p className="text-[11px] text-[#61738b] mt-0.5">{subtitle}</p>
        </div>

        <div className="flex items-center gap-2">
          {supersededCount > 0 && (
            <button
              type="button"
              onClick={() => setShowSuperseded((v) => !v)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[#d6e0ec] bg-white text-[11px] font-medium text-[#3c4d66] hover:bg-[#f2f6fb] whitespace-nowrap shrink-0"
            >
              <History className="w-3.5 h-3.5" />
              {showSuperseded ? 'Hide History' : `Version History (${supersededCount})`}
            </button>
          )}
          {canUpload && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#1265c8] hover:bg-[#0d54aa] text-white text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              Upload Files
            </button>
          )}
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.txt,.jpg,.jpeg,.png,.webp,.zip"
        className="hidden"
        onChange={(e) => {
          if (e.target.files) void processFiles(e.target.files);
          e.target.value = '';
        }}
      />

      <input
        ref={replaceInputRef}
        type="file"
        accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.txt,.jpg,.jpeg,.png,.webp,.zip"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files[0] && replaceTargetDocId) {
            void processFiles([e.target.files[0]], replaceTargetDocId);
          }
          setReplaceTargetDocId(null);
          e.target.value = '';
        }}
      />

      {canUpload && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (e.dataTransfer.files?.length) {
              void processFiles(e.dataTransfer.files);
            }
          }}
          onClick={() => fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
          }}
          className={`m-3 px-4 py-4 border border-dashed rounded-md text-center cursor-pointer transition-colors ${
            isDragging
              ? 'border-[#1265c8] bg-[#eef5ff]'
              : 'border-[#cbd8e8] bg-[#fafcfe] hover:border-[#1265c8] hover:bg-[#f4f8fd]'
          }`}
        >
          <p className="text-xs font-medium text-[#273852]">
            Drag and drop files here, or click to select from your device
          </p>
          <p className="text-[11px] text-[#687a93] mt-0.5 tabular-nums">
            Max {maxSizeMb} MB per file · PDF, DOC/DOCX, XLS/XLSX, PPT/PPTX, CSV, TXT, JPG, PNG, WebP, ZIP
          </p>
        </div>
      )}

      {uploads.length > 0 && (
        <div className="px-4 pb-3 space-y-2">
          {uploads.map((u) => (
            <div
              key={u.id}
              className="p-2.5 rounded border border-[#dce4ef] bg-[#f8fbff] space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0 flex items-center gap-2">
                  <span className="font-medium text-[#18263a] truncate">{u.fileName}</span>
                  <span className="text-[10px] text-[#687a93] tabular-nums shrink-0">
                    {formatFileSize(u.sizeBytes)}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`text-[11px] font-semibold tabular-nums ${
                      u.error ? (u.cancelled ? 'text-amber-700' : 'text-red-700') : 'text-[#1265c8]'
                    }`}
                  >
                    {u.error ? (u.cancelled ? 'Cancelled' : 'Failed') : `${u.progress}%`}
                  </span>
                  {!u.error && u.progress < 98 && (
                    <button
                      type="button"
                      onClick={() => handleCancelUpload(u)}
                      className="text-[11px] font-medium text-[#60728a] hover:text-red-700 cursor-pointer"
                    >
                      Cancel
                    </button>
                  )}
                  {u.error && u.file && (
                    <button
                      type="button"
                      onClick={() => void handleRetryUpload(u)}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1265c8] hover:underline cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Retry
                    </button>
                  )}
                  {u.error && (
                    <button
                      type="button"
                      onClick={() => handleDismissUpload(u.id)}
                      className="text-[#60728a] hover:text-[#18263a] cursor-pointer"
                      aria-label="Dismiss upload message"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
              <div className="w-full h-1.5 bg-[#e2e9f3] rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-150 ${
                    u.error ? (u.cancelled ? 'bg-amber-500' : 'bg-red-600') : 'bg-[#1265c8]'
                  }`}
                  style={{ width: `${u.progress}%` }}
                />
              </div>
              {u.error && <p className="text-[11px] text-red-700 break-words">{u.error}</p>}
            </div>
          ))}
        </div>
      )}

      {actionError && (
        <div className="mx-4 mb-3 px-3 py-2 rounded border border-red-200 bg-red-50 text-xs text-red-700 flex items-center justify-between gap-2">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-red-500 hover:text-red-700 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {visibleDocuments.length === 0 ? (
        <div className="px-4 py-6 text-center text-xs text-[#697b93]">{emptyLabel}</div>
      ) : (
        <div className="divide-y divide-[#edf2f8]">
          {visibleDocuments.map((doc) => {
            const Icon = getFileIcon(doc.extension);
            const isPreviewable = ['png', 'jpg', 'jpeg', 'webp', 'pdf', 'txt', 'csv'].includes(
              (doc.extension || '').toLowerCase()
            );
            return (
              <div
                key={doc.docId}
                className={`px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                  doc.isSuperseded ? 'bg-[#f8fafc] opacity-75' : 'bg-white'
                }`}
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div className="w-8 h-8 rounded border border-[#dce5f0] bg-[#f4f7fb] flex items-center justify-center shrink-0">
                    <Icon className="w-4 h-4 text-[#1265c8]" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#162538] truncate">
                      {doc.fileName}
                    </p>
                    <p className="text-[11px] text-[#60728a] mt-0.5 tabular-nums">
                      {(doc.extension || 'file').toUpperCase()} · {formatFileSize(doc.sizeBytes)} · v
                      {doc.version || 1}
                      {doc.isSuperseded ? ' (Replaced)' : ''} ·{' '}
                      {doc.uploadedByName || 'Participant'} · {formatShortDate(doc.createdAt)}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {isPreviewable && (
                    <button
                      type="button"
                      disabled={loadingDocId === doc.docId}
                      onClick={() => void handlePreview(doc)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#d6e0ec] bg-white hover:bg-[#f2f6fb] text-[11px] font-medium text-[#2c3d55] whitespace-nowrap shrink-0"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      Preview
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={loadingDocId === doc.docId}
                    onClick={() => void handleProtectedDownload(doc)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#d6e0ec] bg-white hover:bg-[#f2f6fb] text-[11px] font-medium text-[#2c3d55] whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download
                  </button>
                  {canReplace && !doc.isSuperseded && (
                    <button
                      type="button"
                      onClick={() => {
                        setReplaceTargetDocId(doc.docId);
                        replaceInputRef.current?.click();
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#d6e0ec] bg-white hover:bg-[#f2f6fb] text-[11px] font-medium text-[#2c3d55] whitespace-nowrap shrink-0"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      New Version
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCopyDocLink(doc)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#d6e0ec] bg-white hover:bg-[#f2f6fb] text-[11px] font-medium text-[#2c3d55] whitespace-nowrap shrink-0"
                    title="Copy protected Universal Link"
                  >
                    {copiedDocId === doc.docId ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Link
                      </>
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {previewDoc && (
        <div className="fixed inset-0 z-50 bg-[#0b1524]/70 flex items-center justify-center p-4">
          <div className="bg-white border border-[#d6e0ec] rounded-lg shadow-xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-4 py-3 border-b border-[#e5ecf5] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h4 className="text-sm font-semibold text-[#162538] truncate">
                  {previewDoc.doc.fileName}
                </h4>
                <p className="text-[11px] text-[#60728a] tabular-nums">
                  {previewDoc.doc.extension.toUpperCase()} · {formatFileSize(previewDoc.doc.sizeBytes)} · v
                  {previewDoc.doc.version || 1}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={previewDoc.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#d6e0ec] text-xs font-medium text-[#273852] hover:bg-[#f2f6fb]"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open Raw
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewDoc(null)}
                  className="p-1.5 rounded border border-[#d6e0ec] text-[#556780] hover:bg-[#f2f6fb]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto bg-[#f4f7fb] p-4 flex items-center justify-center min-h-[320px]">
              {['png', 'jpg', 'jpeg'].includes(previewDoc.doc.extension.toLowerCase()) ? (
                <img
                  src={previewDoc.url}
                  alt={previewDoc.doc.fileName}
                  className="max-w-full max-h-[72vh] object-contain rounded border border-[#dce4ef] bg-white"
                />
              ) : previewDoc.doc.extension.toLowerCase() === 'pdf' ? (
                <iframe
                  src={previewDoc.url}
                  title={previewDoc.doc.fileName}
                  className="w-full h-[70vh] rounded border border-[#dce4ef] bg-white"
                />
              ) : previewDoc.textContent !== undefined ? (
                <pre className="w-full max-h-[70vh] overflow-auto p-4 rounded border border-[#dce4ef] bg-white text-xs text-[#1c2b40] whitespace-pre-wrap font-mono">
                  {previewDoc.textContent}
                </pre>
              ) : (
                <div className="text-center space-y-2 py-8">
                  <p className="text-sm text-[#43556d]">
                    Inline preview is not supported for this file format.
                  </p>
                  <a
                    href={previewDoc.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-[#1265c8] text-white text-xs font-semibold"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download Document
                  </a>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
