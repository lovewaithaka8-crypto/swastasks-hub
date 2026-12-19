import type { Env } from './types.ts';

export const ALLOWED_MIME_TYPES: ReadonlySet<string> = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'text/csv',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/zip',
]);

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB default limit

export function sanitizeObjectFileName(name: string): string {
  const base = name.split(/[/\\]/).pop() || 'file';
  return base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.{2,}/g, '.').slice(0, 120) || 'file';
}

export function buildPrivateObjectKey(params: {
  category: string;
  ownerUid: string;
  docId: string;
  fileName: string;
}): string {
  const safeCategory = params.category.replace(/[^a-z_]/g, '') || 'other';
  const safeOwner = params.ownerUid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  const safeName = sanitizeObjectFileName(params.fileName);
  return `private/${safeCategory}/${safeOwner}/${params.docId}_${safeName}`;
}

export function validateUploadMetadata(params: {
  fileName: string;
  contentType: string;
  sizeBytes: number;
}): { ok: true } | { ok: false; error: string } {
  if (!params.fileName || params.fileName.length > 200) {
    return { ok: false, error: 'Invalid file name.' };
  }
  if (!ALLOWED_MIME_TYPES.has(params.contentType)) {
    return { ok: false, error: `Unsupported file type: ${params.contentType}` };
  }
  if (!Number.isFinite(params.sizeBytes) || params.sizeBytes <= 0 || params.sizeBytes > MAX_UPLOAD_BYTES) {
    return { ok: false, error: `File size must be between 1 byte and ${MAX_UPLOAD_BYTES} bytes.` };
  }
  return { ok: true };
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256Hex(data: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
  return toHex(digest);
}

async function hmacSha256(key: ArrayBuffer | Uint8Array<ArrayBuffer>, data: string): Promise<ArrayBuffer> {
  const keyBytes =
    key instanceof Uint8Array
      ? key
      : new Uint8Array(key);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(data));
}

function awsEncodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

/**
 * Generates an AWS Signature Version 4 presigned URL for a private Cloudflare R2 object.
 * Works purely with Web Crypto (zero @aws-sdk runtime overhead).
 * Confidential documents are NEVER exposed via public bucket URLs.
 */
export async function createR2SignedUrl(
  env: Env,
  params: {
    method: 'GET' | 'PUT';
    objectKey: string;
    expiresInSeconds?: number;
    contentType?: string;
  }
): Promise<string> {
  const accountId = env.R2_ACCOUNT_ID || '';
  const accessKeyId = env.R2_ACCESS_KEY_ID || '';
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY || '';
  const bucket = env.R2_BUCKET_NAME || 'swas-private-documents';

  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error(
      'R2 signed URL credentials (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY) are not configured.'
    );
  }
  if (params.objectKey.includes('..') || params.objectKey.startsWith('/')) {
    throw new Error('Invalid object key.');
  }

  const expires = Math.min(3600, Math.max(60, Math.floor(params.expiresInSeconds ?? 300)));
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = 'auto';
  const service = 's3';
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const host = `${accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${awsEncodeRfc3986(bucket)}/${params.objectKey
    .split('/')
    .map(awsEncodeRfc3986)
    .join('/')}`;

  const queryParams: [string, string][] = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expires)],
    ['X-Amz-SignedHeaders', 'host'],
  ];
  queryParams.sort((a, b) => a[0].localeCompare(b[0]));
  const canonicalQuery = queryParams
    .map(([k, v]) => `${awsEncodeRfc3986(k)}=${awsEncodeRfc3986(v)}`)
    .join('&');

  const canonicalHeaders = `host:${host}\n`;
  const canonicalRequest = [
    params.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = await hmacSha256(new TextEncoder().encode(`AWS4${secretAccessKey}`), dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  return `https://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}
