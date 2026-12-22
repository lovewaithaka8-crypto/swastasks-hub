import {
  deleteObject,
  getDownloadURL,
  ref,
  uploadBytesResumable,
  type UploadTask,
} from 'firebase/storage';
import { auth, firebaseRuntimeConfig, storage } from '../lib/firebase';

export type UploadModuleCategory =
  | 'platform_branding'
  | 'support_branding'
  | 'payout_institution_logo'
  | 'avatar'
  | 'email_attachment'
  | 'support_attachment'
  | 'task_reference'
  | 'proposal_attachment'
  | 'deliverable_submission'
  | 'dispute_evidence'
  | 'connect_attachment'
  | 'verification_document'
  | 'withdrawal_document'
  | 'documentation';

export interface UploadValidationRule {
  maxSizeBytes: number;
  allowedExtensions: readonly string[];
  allowedMimeTypes: readonly string[];
  requireVerifiedEmail?: boolean;
  label: string;
}

const DANGEROUS_EXTENSIONS = new Set([
  'exe',
  'msi',
  'bat',
  'cmd',
  'sh',
  'ps1',
  'js',
  'mjs',
  'cjs',
  'php',
  'py',
  'rb',
  'jar',
  'dll',
  'com',
  'scr',
  'vbs',
  'hta',
  'html',
  'htm',
  'xhtml',
]);

const DOCUMENT_EXTENSIONS = [
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'csv',
  'txt',
  'jpg',
  'jpeg',
  'png',
  'webp',
  'zip',
] as const;

const DOCUMENT_MIME_MAP: Record<string, readonly string[]> = {
  pdf: ['application/pdf'],
  doc: ['application/msword', 'application/octet-stream'],
  docx: [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/zip',
    'application/octet-stream',
  ],
  xls: ['application/vnd.ms-excel', 'application/octet-stream'],
  xlsx: [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/zip',
    'application/octet-stream',
  ],
  ppt: ['application/vnd.ms-powerpoint', 'application/octet-stream'],
  pptx: [
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip',
    'application/octet-stream',
  ],
  csv: ['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel'],
  txt: ['text/plain'],
  jpg: ['image/jpeg'],
  jpeg: ['image/jpeg'],
  png: ['image/png'],
  webp: ['image/webp'],
  svg: ['image/svg+xml'],
  zip: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'],
};

const ALL_DOCUMENT_MIMES = Array.from(
  new Set(Object.values(DOCUMENT_MIME_MAP).flat().filter((m) => m !== 'image/svg+xml'))
);

export const UPLOAD_RULES: Record<UploadModuleCategory, UploadValidationRule> = {
  platform_branding: {
    label: 'Platform branding image',
    maxSizeBytes: 5 * 1024 * 1024,
    allowedExtensions: ['png', 'jpg', 'jpeg', 'webp', 'svg'],
    allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'],
    requireVerifiedEmail: true,
  },
  support_branding: {
    label: 'Support portal image',
    maxSizeBytes: 5 * 1024 * 1024,
    allowedExtensions: ['png', 'jpg', 'jpeg', 'webp', 'svg'],
    allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'],
    requireVerifiedEmail: true,
  },
  payout_institution_logo: {
    label: 'Institution logo',
    maxSizeBytes: 2 * 1024 * 1024,
    allowedExtensions: ['png', 'jpg', 'jpeg', 'webp', 'svg'],
    allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'],
    requireVerifiedEmail: true,
  },
  avatar: {
    label: 'Profile photo',
    maxSizeBytes: 5 * 1024 * 1024,
    allowedExtensions: ['png', 'jpg', 'jpeg', 'webp'],
    allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
    requireVerifiedEmail: true,
  },
  email_attachment: {
    label: 'Email attachment',
    maxSizeBytes: 10 * 1024 * 1024,
    allowedExtensions: DOCUMENT_EXTENSIONS,
    allowedMimeTypes: ALL_DOCUMENT_MIMES,
    requireVerifiedEmail: true,
  },
  support_attachment: {
    label: 'Support attachment',
    maxSizeBytes: 10 * 1024 * 1024,
    allowedExtensions: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'jpg', 'jpeg', 'png', 'webp'],
    allowedMimeTypes: ALL_DOCUMENT_MIMES,
    requireVerifiedEmail: false,
  },
  task_reference: {
    label: 'Task reference attachment',
    maxSizeBytes: 25 * 1024 * 1024,
    allowedExtensions: DOCUMENT_EXTENSIONS,
    allowedMimeTypes: ALL_DOCUMENT_MIMES,
    requireVerifiedEmail: true,
  },
  proposal_attachment: {
    label: 'Proposal document',
    maxSizeBytes: 25 * 1024 * 1024,
    allowedExtensions: DOCUMENT_EXTENSIONS,
    allowedMimeTypes: ALL_DOCUMENT_MIMES,
    requireVerifiedEmail: true,
  },
  deliverable_submission: {
    label: 'Deliverable submission',
    maxSizeBytes: 25 * 1024 * 1024,
    allowedExtensions: DOCUMENT_EXTENSIONS,
    allowedMimeTypes: ALL_DOCUMENT_MIMES,
    requireVerifiedEmail: true,
  },
  dispute_evidence: {
    label: 'Dispute evidence',
    maxSizeBytes: 25 * 1024 * 1024,
    allowedExtensions: DOCUMENT_EXTENSIONS,
    allowedMimeTypes: ALL_DOCUMENT_MIMES,
    requireVerifiedEmail: true,
  },
  connect_attachment: {
    label: 'SWAS CONNECT attachment',
    maxSizeBytes: 15 * 1024 * 1024,
    allowedExtensions: DOCUMENT_EXTENSIONS,
    allowedMimeTypes: ALL_DOCUMENT_MIMES,
    requireVerifiedEmail: true,
  },
  verification_document: {
    label: 'Verification document',
    maxSizeBytes: 15 * 1024 * 1024,
    allowedExtensions: ['pdf', 'doc', 'docx', 'jpg', 'jpeg', 'png', 'webp'],
    allowedMimeTypes: ALL_DOCUMENT_MIMES,
    requireVerifiedEmail: true,
  },
  withdrawal_document: {
    label: 'Withdrawal document',
    maxSizeBytes: 15 * 1024 * 1024,
    allowedExtensions: ['pdf', 'jpg', 'jpeg', 'png', 'webp', 'csv', 'xlsx'],
    allowedMimeTypes: ALL_DOCUMENT_MIMES,
    requireVerifiedEmail: true,
  },
  documentation: {
    label: 'Policy/documentation file',
    maxSizeBytes: 25 * 1024 * 1024,
    allowedExtensions: DOCUMENT_EXTENSIONS,
    allowedMimeTypes: ALL_DOCUMENT_MIMES,
    requireVerifiedEmail: true,
  },
};

export interface StructuredStorageError extends Error {
  code: string;
  httpStatus?: number;
  serverResponse?: string;
  bucket?: string;
  storagePath?: string;
  retryable: boolean;
}

export interface UploadedFileResult {
  fileId: string;
  originalName: string;
  safeName: string;
  extension: string;
  mimeType: string;
  sizeBytes: number;
  storagePath: string;
  downloadUrl: string;
  bucket: string;
  uploadedByUid: string;
  uploadedAt: string;
  sha256?: string;
  magicHeaderHex?: string;
  category: UploadModuleCategory;
}

export interface UploadProgressSnapshot {
  bytesTransferred: number;
  totalBytes: number;
  percent: number;
  state: 'running' | 'paused' | 'success' | 'canceled' | 'error';
}

export interface CentralizedUploadOptions {
  file: File;
  category: UploadModuleCategory;
  storagePath: string;
  fileId?: string;
  maxSizeBytes?: number;
  customMetadata?: Record<string, string>;
  onProgress?: (snapshot: UploadProgressSnapshot) => void;
  onTaskCreated?: (cancel: () => void) => void;
  maxRetries?: number;
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function sanitizeUploadFileName(rawName: string): {
  safeName: string;
  extension: string;
} {
  const base = (rawName || 'file').split(/[\\/]/).pop() || 'file';
  const dotIdx = base.lastIndexOf('.');
  const ext = dotIdx > 0 ? base.slice(dotIdx + 1).toLowerCase().replace(/[^a-z0-9]/g, '') : '';
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const safeStem = stem
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 100);
  const finalStem = safeStem || 'file';
  return {
    safeName: ext ? `${finalStem}.${ext}` : finalStem,
    extension: ext,
  };
}

export async function inspectFileFingerprint(
  file: File
): Promise<{ sha256?: string; magicHeaderHex?: string }> {
  try {
    const headerBuf = await file.slice(0, 16).arrayBuffer();
    const headerBytes = new Uint8Array(headerBuf);
    const magicHeaderHex = Array.from(headerBytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    let sha256: string | undefined;
    if (file.size <= 32 * 1024 * 1024 && typeof crypto !== 'undefined' && crypto.subtle) {
      const fullBuf = await file.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', fullBuf);
      sha256 = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
    return { sha256, magicHeaderHex };
  } catch {
    return {};
  }
}

function validateMagicBytes(extension: string, headerHex?: string): boolean {
  if (!headerHex) return true;
  const norm = headerHex.toLowerCase();
  if (extension === 'pdf') return norm.startsWith('25504446');
  if (extension === 'png') return norm.startsWith('89504e47');
  if (extension === 'jpg' || extension === 'jpeg') return norm.startsWith('ffd8ff');
  if (extension === 'webp') return norm.startsWith('52494646');
  if (extension === 'zip' || extension === 'docx' || extension === 'xlsx' || extension === 'pptx') {
    return norm.startsWith('504b0304') || norm.startsWith('504b0506');
  }
  if (extension === 'doc' || extension === 'xls' || extension === 'ppt') {
    return norm.startsWith('d0cf11e0') || norm.startsWith('504b0304');
  }
  if (extension === 'txt' || extension === 'csv') {
    return !norm.startsWith('4d5a') && !norm.startsWith('7f454c46');
  }
  if (extension === 'svg') {
    return !norm.startsWith('4d5a') && !norm.startsWith('7f454c46');
  }
  return true;
}

function resolveEffectiveMimeType(file: File, extension: string): string {
  const reported = (file.type || '').toLowerCase().split(';')[0].trim();
  if (reported) return reported;
  const fallback = DOCUMENT_MIME_MAP[extension]?.[0];
  return fallback || 'application/octet-stream';
}

export function decodeFirebaseStorageError(
  err: unknown,
  context?: { bucket?: string; storagePath?: string }
): StructuredStorageError {
  const obj = (err && typeof err === 'object' ? err : {}) as {
    code?: string;
    message?: string;
    serverResponse?: string;
    status?: number;
    customData?: { serverResponse?: string; httpResponseCode?: number };
  };
  const code = String(obj.code || 'storage/unknown');
  const rawMessage = String(obj.message || (err instanceof Error ? err.message : 'Upload failed.'));
  const serverResponse = String(obj.serverResponse || obj.customData?.serverResponse || '').trim();
  const bucket = context?.bucket || firebaseRuntimeConfig.storageBucket || '(unconfigured)';

  let httpStatus: number | undefined =
    typeof obj.status === 'number'
      ? obj.status
      : typeof obj.customData?.httpResponseCode === 'number'
      ? obj.customData.httpResponseCode
      : undefined;

  if (!httpStatus && serverResponse) {
    try {
      const parsed = JSON.parse(serverResponse) as { error?: { code?: number } };
      if (typeof parsed?.error?.code === 'number') {
        httpStatus = parsed.error.code;
      }
    } catch {
      const m = serverResponse.match(/\b(400|401|402|403|404|412|413|429|500|502|503|504)\b/);
      if (m) httpStatus = Number(m[1]);
    }
  }

  const combinedText = `${rawMessage} ${serverResponse}`.toLowerCase();
  const isOffline =
    typeof navigator !== 'undefined' && navigator.onLine === false;

  let userMessage: string;
  let retryable = false;

  if (code === 'storage/bucket-not-found' || httpStatus === 404 || /"code"\s*:\s*404|Not Found/i.test(serverResponse)) {
    userMessage = `Storage configuration error: Firebase Storage bucket "${bucket}" was not found (HTTP 404). Enable Storage at https://console.firebase.google.com/project/${firebaseRuntimeConfig.projectId}/storage and deploy storage.rules.`;
  } else if (httpStatus === 402 || /billing|payment required|delinquent|upgrade.*blaze/i.test(combinedText)) {
    userMessage = `Storage billing error: Firebase project "${firebaseRuntimeConfig.projectId}" requires active Blaze billing for Firebase Storage. Check Billing in Firebase Console and retry.`;
  } else if (code === 'storage/unauthorized' || httpStatus === 403) {
    userMessage = 'Permission denied: Your account does not have permission to upload to this location. Verify your account is approved and signed in with the right role.';
  } else if (code === 'storage/unauthenticated' || httpStatus === 401) {
    userMessage = 'User session expired: Please sign in again before uploading files.';
  } else if (httpStatus === 413 || code === 'storage/file-too-large') {
    userMessage = 'File too large: The file exceeds the maximum allowed upload size.';
  } else if (code === 'storage/quota-exceeded') {
    userMessage = 'Storage quota exceeded: The Firebase Storage quota has been reached. Contact an administrator to upgrade or free space.';
  } else if (code === 'storage/canceled') {
    userMessage = 'Upload canceled.';
  } else if (code === 'storage/retry-limit-exceeded') {
    userMessage = 'Upload timed out after multiple retries due to a slow connection or temporary storage interruption. Please click Retry.';
    retryable = true;
  } else if (code === 'storage/invalid-checksum') {
    userMessage = 'Upload integrity check failed due to a network interruption. Please retry the upload.';
    retryable = true;
  } else if (code === 'storage/project-not-found') {
    userMessage = `Storage configuration error: Firebase project "${firebaseRuntimeConfig.projectId}" could not be found.`;
  } else if (isOffline || /failed to fetch|err_internet_disconnected|network error|network request failed/i.test(combinedText)) {
    userMessage = 'Network error: Unable to reach Firebase Storage. Check your internet connection and click Retry.';
    retryable = true;
  } else if (code === 'storage/unknown') {
    const serverDetail = serverResponse
      ? ` Server response: ${serverResponse.slice(0, 220)}`
      : '';
    userMessage = `Upload failed (${code}${httpStatus ? ` · HTTP ${httpStatus}` : ''}) on bucket "${bucket}".${serverDetail || ' Confirm Firebase Storage is enabled, billing/quota is active, and storage.rules are deployed.'}`;
    retryable = true;
  } else {
    userMessage = rawMessage || `Upload failed (${code}).`;
    retryable = /network|timeout|503|502|500|429/i.test(combinedText);
  }

  const structured = new Error(userMessage) as StructuredStorageError;
  structured.name = 'StructuredStorageError';
  structured.code = code;
  structured.httpStatus = httpStatus;
  structured.serverResponse = serverResponse || undefined;
  structured.bucket = bucket;
  structured.storagePath = context?.storagePath;
  structured.retryable = retryable;
  return structured;
}

export async function validateUploadFile(
  file: File,
  category: UploadModuleCategory,
  maxSizeOverride?: number
): Promise<{
  safeName: string;
  extension: string;
  mimeType: string;
  sha256?: string;
  magicHeaderHex?: string;
}> {
  const rule = UPLOAD_RULES[category];
  if (!file || file.size <= 0) {
    throw new Error('Selected file is empty (0 bytes). Please choose a valid file.');
  }
  const maxBytes = maxSizeOverride ?? rule.maxSizeBytes;
  if (file.size > maxBytes) {
    throw new Error(
      `File too large: "${file.name}" (${formatBytesCompact(file.size)}) exceeds the maximum limit of ${formatBytesCompact(maxBytes)}.`
    );
  }

  const { safeName, extension } = sanitizeUploadFileName(file.name);
  if (extension && DANGEROUS_EXTENSIONS.has(extension)) {
    throw new Error(
      `Unsafe file type ".${extension}" is blocked for security reasons.`
    );
  }
  if (!extension || !rule.allowedExtensions.includes(extension)) {
    throw new Error(
      `Unsupported file format ".${extension || 'unknown'}" for ${rule.label}. Allowed: ${rule.allowedExtensions.map((e) => e.toUpperCase()).join(', ')}.`
    );
  }

  const mimeType = resolveEffectiveMimeType(file, extension);
  const expectedMimes = DOCUMENT_MIME_MAP[extension] || [];
  const mimeAllowed =
    rule.allowedMimeTypes.includes(mimeType) &&
    (expectedMimes.length === 0 || expectedMimes.includes(mimeType));
  if (!mimeAllowed) {
    throw new Error(
      `Unsupported or mismatched file MIME type "${mimeType}" for ".${extension}" files.`
    );
  }

  const { sha256, magicHeaderHex } = await inspectFileFingerprint(file);
  if (!validateMagicBytes(extension, magicHeaderHex)) {
    throw new Error(
      `File integrity check failed: "${file.name}" content does not match its ".${extension}" format.`
    );
  }

  return { safeName, extension, mimeType, sha256, magicHeaderHex };
}

function runSingleResumableUpload(
  storagePath: string,
  file: File,
  mimeType: string,
  extraMetadata?: Record<string, string>,
  onProgress?: (snapshot: UploadProgressSnapshot) => void,
  onTaskCreated?: (cancel: () => void) => void
): Promise<{ downloadUrl: string; fullPath: string }> {
  const storageRef = ref(storage, storagePath);
  return new Promise((resolve, reject) => {
    const safeExtra: Record<string, string> = {};
    if (extraMetadata) {
      for (const [k, v] of Object.entries(extraMetadata)) {
        if (k !== 'uploadedBy' && k !== 'originalName' && typeof v === 'string' && v.trim()) {
          safeExtra[k] = v.trim().slice(0, 160);
        }
      }
    }
    const task: UploadTask = uploadBytesResumable(storageRef, file, {
      contentType: mimeType,
      customMetadata: {
        ...safeExtra,
        originalName: file.name.slice(0, 120),
        uploadedBy: auth.currentUser?.uid || 'unknown',
      },
    });
    if (onTaskCreated) {
      onTaskCreated(() => {
        try {
          task.cancel();
        } catch {
          // ignore if already finished
        }
      });
    }
    task.on(
      'state_changed',
      (snap) => {
        const total = snap.totalBytes || file.size || 1;
        const pct = Math.min(96, Math.round((snap.bytesTransferred / total) * 96));
        onProgress?.({
          bytesTransferred: snap.bytesTransferred,
          totalBytes: snap.totalBytes,
          percent: pct,
          state:
            snap.state === 'paused'
              ? 'paused'
              : snap.state === 'canceled'
              ? 'canceled'
              : 'running',
        });
      },
      (err) => {
        const decoded = decodeFirebaseStorageError(err, {
          bucket: firebaseRuntimeConfig.storageBucket,
          storagePath,
        });
        console.error('[SWAS Storage Upload Error]', {
          code: decoded.code,
          httpStatus: decoded.httpStatus,
          bucket: decoded.bucket,
          storagePath: decoded.storagePath,
          serverResponse: decoded.serverResponse,
          message: decoded.message,
        });
        reject(decoded);
      },
      async () => {
        try {
          const downloadUrl = await getDownloadURL(task.snapshot.ref);
          onProgress?.({
            bytesTransferred: file.size,
            totalBytes: file.size,
            percent: 100,
            state: 'success',
          });
          resolve({ downloadUrl, fullPath: task.snapshot.ref.fullPath });
        } catch (urlErr) {
          reject(
            decodeFirebaseStorageError(urlErr, {
              bucket: firebaseRuntimeConfig.storageBucket,
              storagePath,
            })
          );
        }
      }
    );
  });
}

/**
 * Centralized, secure Firebase Storage upload service for the entire SWAS TASKS platform.
 * Handles authentication check, MIME/extension/magic-byte validation, resumable uploads,
 * progress tracking, cancellation, retry on transient failures, and rich error decoding.
 */
export async function uploadPlatformFile(
  options: CentralizedUploadOptions
): Promise<UploadedFileResult> {
  const { file, category, storagePath, onProgress, onTaskCreated } = options;
  const rule = UPLOAD_RULES[category];

  const user = auth.currentUser;
  if (!user) {
    throw new Error('User session expired: You must be signed in to upload files.');
  }
  if (rule.requireVerifiedEmail && !user.emailVerified) {
    throw new Error('Email verification required: Verify your email address before uploading files.');
  }
  // Ensure fresh auth token is available to Firebase Storage rules
  await user.getIdToken().catch(() => {
    throw new Error('User session expired: Unable to refresh your sign-in token. Please sign in again.');
  });

  if (!firebaseRuntimeConfig.storageBucket) {
    throw new Error(
      `Storage configuration error: Missing storageBucket for project ${firebaseRuntimeConfig.projectId}.`
    );
  }

  const validated = await validateUploadFile(file, category, options.maxSizeBytes);
  const safePath = storagePath.replace(/\.\.+/g, '').replace(/^\/+/, '');
  const maxRetries = options.maxRetries ?? 1;

  let lastError: StructuredStorageError | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const { downloadUrl, fullPath } = await runSingleResumableUpload(
        safePath,
        file,
        validated.mimeType,
        options.customMetadata,
        onProgress,
        onTaskCreated
      );
      return {
        fileId: options.fileId || `file_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        originalName: file.name.slice(0, 160),
        safeName: validated.safeName,
        extension: validated.extension,
        mimeType: validated.mimeType,
        sizeBytes: file.size,
        storagePath: fullPath || safePath,
        downloadUrl,
        bucket: firebaseRuntimeConfig.storageBucket,
        uploadedByUid: user.uid,
        uploadedAt: new Date().toISOString(),
        sha256: validated.sha256,
        magicHeaderHex: validated.magicHeaderHex,
        category,
      };
    } catch (err) {
      const decoded =
        err && typeof err === 'object' && 'retryable' in err
          ? (err as StructuredStorageError)
          : decodeFirebaseStorageError(err, {
              bucket: firebaseRuntimeConfig.storageBucket,
              storagePath: safePath,
            });
      lastError = decoded;
      // Do not retry non-retryable errors (404 bucket missing, 403 unauthorized, cancel, etc.)
      if (!decoded.retryable || decoded.code === 'storage/canceled' || decoded.httpStatus === 404 || attempt >= maxRetries) {
        onProgress?.({
          bytesTransferred: 0,
          totalBytes: file.size,
          percent: 0,
          state: decoded.code === 'storage/canceled' ? 'canceled' : 'error',
        });
        throw decoded;
      }
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }

  throw lastError || new Error('Upload failed.');
}

export async function uploadMultiplePlatformFiles(
  items: Omit<CentralizedUploadOptions, 'onProgress' | 'onTaskCreated'>[],
  callbacks?: {
    onItemProgress?: (index: number, snapshot: UploadProgressSnapshot) => void;
    onItemComplete?: (index: number, result: UploadedFileResult) => void;
    onItemError?: (index: number, error: StructuredStorageError) => void;
  }
): Promise<{
  succeeded: UploadedFileResult[];
  failed: Array<{ fileName: string; error: string }>;
}> {
  const succeeded: UploadedFileResult[] = [];
  const failed: Array<{ fileName: string; error: string }> = [];

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    try {
      const result = await uploadPlatformFile({
        ...item,
        onProgress: (snap) => callbacks?.onItemProgress?.(i, snap),
      });
      succeeded.push(result);
      callbacks?.onItemComplete?.(i, result);
    } catch (err) {
      const decoded =
        err && typeof err === 'object' && 'code' in err
          ? (err as StructuredStorageError)
          : decodeFirebaseStorageError(err, { storagePath: item.storagePath });
      failed.push({ fileName: item.file.name, error: decoded.message });
      callbacks?.onItemError?.(i, decoded);
    }
  }

  return { succeeded, failed };
}

export async function deletePlatformStorageFile(storagePath: string): Promise<void> {
  const safePath = storagePath.replace(/\.\.+/g, '').replace(/^\/+/, '');
  if (!safePath) throw new Error('Invalid storage path.');
  try {
    await deleteObject(ref(storage, safePath));
  } catch (err) {
    throw decodeFirebaseStorageError(err, {
      bucket: firebaseRuntimeConfig.storageBucket,
      storagePath: safePath,
    });
  }
}
