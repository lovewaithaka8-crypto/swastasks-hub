import { firebaseConfig } from './config.ts';

type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { nullValue: null }
  | { timestampValue: string }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

interface FirestoreRestDoc {
  name?: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

const DATABASE_ID =
  firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
    ? firebaseConfig.firestoreDatabaseId
    : '(default)';

const BASE_DOC_URL = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${DATABASE_ID}/documents`;

// Strictly non-sensitive public/config collections eligible for short-TTL read-through caching.
// NEVER add wallets, transactions, withdrawals, financial_ledger, users, clients, or admin_users here.
const CACHEABLE_CONFIG_COLLECTIONS = new Set<string>([
  'platform_settings',
  'support_settings',
  'systemSettings',
  'support_faqs',
  'support_announcements',
  'announcements',
]);

const CONFIG_CACHE_TTL_MS = 45_000;
const MAX_CACHE_ENTRIES = 250;

interface CacheEntry {
  value: Record<string, unknown> | null;
  expiresAt: number;
}

const docReadCache = new Map<string, CacheEntry>();
const inFlightGets = new Map<string, Promise<Record<string, unknown> | null>>();

interface CollectionTelemetry {
  reads: number;
  writes: number;
  deletes: number;
  queries: number;
  listCalls: number;
  listDocsReturned: number;
  cacheHits: number;
}

export interface FirestoreUsageSnapshot {
  databaseId: string;
  projectId: string;
  processStartedAt: string;
  uptimeSeconds: number;
  windowStartedAt: string;
  totals: {
    reads: number;
    writes: number;
    deletes: number;
    queries: number;
    listCalls: number;
    listDocsReturned: number;
    estimatedBilledReads: number;
    cacheHits: number;
    dedupedInFlight: number;
    cacheHitRatePercent: number;
  };
  currentHour: {
    reads: number;
    writes: number;
    deletes: number;
    queries: number;
    listDocsReturned: number;
  };
  cache: {
    size: number;
    ttlSeconds: number;
    collections: string[];
  };
  topCollections: Array<{
    collection: string;
    reads: number;
    writes: number;
    deletes: number;
    queries: number;
    listCalls: number;
    listDocsReturned: number;
    cacheHits: number;
    totalOps: number;
  }>;
}

const telemetry = {
  processStartedAt: new Date().toISOString(),
  processStartedMs: Date.now(),
  windowStartedAt: new Date().toISOString(),
  reads: 0,
  writes: 0,
  deletes: 0,
  queries: 0,
  listCalls: 0,
  listDocsReturned: 0,
  cacheHits: 0,
  dedupedInFlight: 0,
  hourKey: new Date().toISOString().slice(0, 13),
  hourReads: 0,
  hourWrites: 0,
  hourDeletes: 0,
  hourQueries: 0,
  hourListDocs: 0,
  byCollection: new Map<string, CollectionTelemetry>(),
};

function rotateHourBucket(): void {
  const key = new Date().toISOString().slice(0, 13);
  if (telemetry.hourKey !== key) {
    telemetry.hourKey = key;
    telemetry.hourReads = 0;
    telemetry.hourWrites = 0;
    telemetry.hourDeletes = 0;
    telemetry.hourQueries = 0;
    telemetry.hourListDocs = 0;
  }
}

function getCollectionBucket(collectionName: string): CollectionTelemetry {
  let bucket = telemetry.byCollection.get(collectionName);
  if (!bucket) {
    bucket = {
      reads: 0,
      writes: 0,
      deletes: 0,
      queries: 0,
      listCalls: 0,
      listDocsReturned: 0,
      cacheHits: 0,
    };
    if (telemetry.byCollection.size < 200) {
      telemetry.byCollection.set(collectionName, bucket);
    }
  }
  return bucket;
}

function recordRead(collectionName: string, count = 1): void {
  rotateHourBucket();
  telemetry.reads += count;
  telemetry.hourReads += count;
  getCollectionBucket(collectionName).reads += count;
}

function recordWrite(collectionName: string, count = 1): void {
  rotateHourBucket();
  telemetry.writes += count;
  telemetry.hourWrites += count;
  getCollectionBucket(collectionName).writes += count;
}

function recordDelete(collectionName: string, count = 1): void {
  rotateHourBucket();
  telemetry.deletes += count;
  telemetry.hourDeletes += count;
  getCollectionBucket(collectionName).deletes += count;
}

function recordQuery(collectionName: string, docsReturned: number): void {
  rotateHourBucket();
  const billed = Math.max(1, docsReturned);
  telemetry.queries += 1;
  telemetry.hourQueries += 1;
  telemetry.listDocsReturned += docsReturned;
  telemetry.hourListDocs += docsReturned;
  const bucket = getCollectionBucket(collectionName);
  bucket.queries += 1;
  bucket.listDocsReturned += docsReturned;
  // Track docs returned in reads counter for conservative quota estimation
  telemetry.hourReads += billed;
  bucket.reads += billed;
}

function recordList(collectionName: string, docsReturned: number): void {
  rotateHourBucket();
  const billed = Math.max(1, docsReturned);
  telemetry.listCalls += 1;
  telemetry.listDocsReturned += docsReturned;
  telemetry.hourListDocs += docsReturned;
  const bucket = getCollectionBucket(collectionName);
  bucket.listCalls += 1;
  bucket.listDocsReturned += docsReturned;
  telemetry.hourReads += billed;
  bucket.reads += billed;
}

function recordCacheHit(collectionName: string): void {
  telemetry.cacheHits += 1;
  getCollectionBucket(collectionName).cacheHits += 1;
}

export function invalidateFirestoreDocCache(collectionName: string, docId?: string): void {
  if (docId) {
    docReadCache.delete(`${collectionName}/${docId}`);
    return;
  }
  const prefix = `${collectionName}/`;
  for (const key of docReadCache.keys()) {
    if (key.startsWith(prefix)) {
      docReadCache.delete(key);
    }
  }
}

export function getFirestoreUsageSnapshot(): FirestoreUsageSnapshot {
  rotateHourBucket();
  const estimatedBilledReads = telemetry.reads + telemetry.listDocsReturned;
  const totalReadAttempts = telemetry.reads + telemetry.cacheHits;
  const cacheHitRatePercent =
    totalReadAttempts > 0 ? Math.round((telemetry.cacheHits / totalReadAttempts) * 1000) / 10 : 0;

  const topCollections = Array.from(telemetry.byCollection.entries())
    .map(([collection, c]) => ({
      collection,
      ...c,
      totalOps: c.reads + c.writes + c.deletes + c.queries + c.listCalls,
    }))
    .sort((a, b) => b.totalOps - a.totalOps)
    .slice(0, 20);

  return {
    databaseId: DATABASE_ID,
    projectId: firebaseConfig.projectId,
    processStartedAt: telemetry.processStartedAt,
    uptimeSeconds: Math.max(0, Math.floor((Date.now() - telemetry.processStartedMs) / 1000)),
    windowStartedAt: telemetry.windowStartedAt,
    totals: {
      reads: telemetry.reads,
      writes: telemetry.writes,
      deletes: telemetry.deletes,
      queries: telemetry.queries,
      listCalls: telemetry.listCalls,
      listDocsReturned: telemetry.listDocsReturned,
      estimatedBilledReads,
      cacheHits: telemetry.cacheHits,
      dedupedInFlight: telemetry.dedupedInFlight,
      cacheHitRatePercent,
    },
    currentHour: {
      reads: telemetry.hourReads,
      writes: telemetry.hourWrites,
      deletes: telemetry.hourDeletes,
      queries: telemetry.hourQueries,
      listDocsReturned: telemetry.hourListDocs,
    },
    cache: {
      size: docReadCache.size,
      ttlSeconds: Math.round(CONFIG_CACHE_TTL_MS / 1000),
      collections: Array.from(CACHEABLE_CONFIG_COLLECTIONS),
    },
    topCollections,
  };
}

export function resetFirestoreUsageSnapshot(): void {
  telemetry.windowStartedAt = new Date().toISOString();
  telemetry.reads = 0;
  telemetry.writes = 0;
  telemetry.deletes = 0;
  telemetry.queries = 0;
  telemetry.listCalls = 0;
  telemetry.listDocsReturned = 0;
  telemetry.cacheHits = 0;
  telemetry.dedupedInFlight = 0;
  telemetry.hourReads = 0;
  telemetry.hourWrites = 0;
  telemetry.hourDeletes = 0;
  telemetry.hourQueries = 0;
  telemetry.hourListDocs = 0;
  telemetry.byCollection.clear();
}

function setCacheEntry(key: string, value: Record<string, unknown> | null): void {
  if (docReadCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = docReadCache.keys().next().value;
    if (oldestKey) docReadCache.delete(oldestKey);
  }
  docReadCache.set(key, {
    value: value ? { ...value } : null,
    expiresAt: Date.now() + CONFIG_CACHE_TTL_MS,
  });
}

function fromFirestoreValue(val: FirestoreValue): unknown {
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return val.booleanValue;
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) {
    return (val.arrayValue.values || []).map(fromFirestoreValue);
  }
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    const fields = val.mapValue.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function toFirestoreValue(val: unknown): FirestoreValue {
  if (val === null || val === undefined) {
    return { nullValue: null };
  }
  if (typeof val === 'string') {
    return { stringValue: val };
  }
  if (typeof val === 'boolean') {
    return { booleanValue: val };
  }
  if (typeof val === 'number') {
    if (Number.isInteger(val)) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreValue) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export class FirestoreRestError extends Error {
  status: number;
  isQuotaExceeded: boolean;
  isTimeout: boolean;
  collectionName: string;
  operation: string;

  constructor(params: {
    message: string;
    status: number;
    collectionName: string;
    operation: string;
    isQuotaExceeded?: boolean;
    isTimeout?: boolean;
  }) {
    super(params.message);
    this.name = 'FirestoreRestError';
    this.status = params.status;
    this.collectionName = params.collectionName;
    this.operation = params.operation;
    this.isQuotaExceeded = Boolean(params.isQuotaExceeded);
    this.isTimeout = Boolean(params.isTimeout);
  }
}

const FIRESTORE_FETCH_TIMEOUT_MS = 10_000;

function isQuotaBody(status: number, body: string): boolean {
  return status === 429 || body.includes('RESOURCE_EXHAUSTED') || body.toLowerCase().includes('quota exceeded');
}

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === 'TimeoutError' || err.name === 'AbortError' || err.message.toLowerCase().includes('timed out');
}

function parseDoc(doc: FirestoreRestDoc): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (doc.name) {
    const segments = doc.name.split('/');
    result.id = segments[segments.length - 1];
  }
  if (doc.fields) {
    for (const [k, v] of Object.entries(doc.fields)) {
      result[k] = fromFirestoreValue(v);
    }
  }
  return result;
}

function buildHeaders(idToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }
  return headers;
}

export async function firestoreGetDoc(
  collectionName: string,
  docId: string,
  idToken?: string
): Promise<Record<string, unknown> | null> {
  const cacheable = CACHEABLE_CONFIG_COLLECTIONS.has(collectionName);
  const cacheKey = `${collectionName}/${docId}`;

  if (cacheable) {
    const cached = docReadCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      recordCacheHit(collectionName);
      return cached.value ? { ...cached.value } : null;
    }
    const existingInFlight = inFlightGets.get(cacheKey);
    if (existingInFlight) {
      telemetry.dedupedInFlight += 1;
      const res = await existingInFlight;
      return res ? { ...res } : null;
    }
  }

  const fetchPromise = (async (): Promise<Record<string, unknown> | null> => {
    recordRead(collectionName, 1);
    const url = `${BASE_DOC_URL}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`;
    let res: Response;
    try {
      res = await fetch(url, {
        headers: buildHeaders(idToken),
        signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = isTimeoutError(err);
      throw new FirestoreRestError({
        message: timedOut
          ? `Firestore GET ${collectionName}/${docId} timed out after ${FIRESTORE_FETCH_TIMEOUT_MS}ms`
          : `Firestore GET ${collectionName}/${docId} network error`,
        status: timedOut ? 504 : 503,
        collectionName,
        operation: 'GET',
        isTimeout: timedOut,
      });
    }
    if (res.status === 404) {
      if (cacheable) setCacheEntry(cacheKey, null);
      return null;
    }
    if (!res.ok) {
      const body = await res.text();
      const quota = isQuotaBody(res.status, body);
      throw new FirestoreRestError({
        message: `Firestore GET ${collectionName}/${docId} failed (${res.status}): ${body.slice(0, 300)}`,
        status: quota ? 429 : res.status,
        collectionName,
        operation: 'GET',
        isQuotaExceeded: quota,
      });
    }
    const data = (await res.json()) as FirestoreRestDoc;
    const parsed = parseDoc(data);
    if (cacheable) setCacheEntry(cacheKey, parsed);
    return parsed;
  })();

  if (cacheable) {
    inFlightGets.set(cacheKey, fetchPromise);
    try {
      const result = await fetchPromise;
      return result ? { ...result } : null;
    } finally {
      inFlightGets.delete(cacheKey);
    }
  }

  return fetchPromise;
}

export async function firestoreListCollection(
  collectionName: string,
  idToken: string,
  pageSize = 200
): Promise<Record<string, unknown>[]> {
  const url = `${BASE_DOC_URL}/${encodeURIComponent(collectionName)}?pageSize=${pageSize}`;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: buildHeaders(idToken),
      signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    recordList(collectionName, 0);
    const timedOut = isTimeoutError(err);
    throw new FirestoreRestError({
      message: timedOut
        ? `Firestore LIST ${collectionName} timed out after ${FIRESTORE_FETCH_TIMEOUT_MS}ms`
        : `Firestore LIST ${collectionName} network error`,
      status: timedOut ? 504 : 503,
      collectionName,
      operation: 'LIST',
      isTimeout: timedOut,
    });
  }
  if (!res.ok) {
    recordList(collectionName, 0);
    const body = await res.text();
    const quota = isQuotaBody(res.status, body);
    throw new FirestoreRestError({
      message: `Firestore LIST ${collectionName} failed (${res.status}): ${body.slice(0, 300)}`,
      status: quota ? 429 : res.status,
      collectionName,
      operation: 'LIST',
      isQuotaExceeded: quota,
    });
  }
  const data = (await res.json()) as { documents?: FirestoreRestDoc[] };
  const docs = (data.documents || []).map(parseDoc);
  recordList(collectionName, docs.length);
  return docs;
}

export async function firestoreSetDoc(
  collectionName: string,
  docId: string,
  payload: Record<string, unknown>,
  idToken: string
): Promise<Record<string, unknown>> {
  recordWrite(collectionName, 1);
  invalidateFirestoreDocCache(collectionName, docId);
  const url = `${BASE_DOC_URL}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`;
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (v !== undefined) {
      fields[k] = toFirestoreValue(v);
    }
  }
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'PATCH',
      headers: buildHeaders(idToken),
      body: JSON.stringify({ fields }),
      signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = isTimeoutError(err);
    throw new FirestoreRestError({
      message: timedOut
        ? `Firestore PATCH ${collectionName}/${docId} timed out after ${FIRESTORE_FETCH_TIMEOUT_MS}ms`
        : `Firestore PATCH ${collectionName}/${docId} network error`,
      status: timedOut ? 504 : 503,
      collectionName,
      operation: 'PATCH',
      isTimeout: timedOut,
    });
  }
  if (!res.ok) {
    const body = await res.text();
    const quota = isQuotaBody(res.status, body);
    throw new FirestoreRestError({
      message: `Firestore PATCH ${collectionName}/${docId} failed (${res.status}): ${body.slice(0, 300)}`,
      status: quota ? 429 : res.status,
      collectionName,
      operation: 'PATCH',
      isQuotaExceeded: quota,
    });
  }
  const data = (await res.json()) as FirestoreRestDoc;
  invalidateFirestoreDocCache(collectionName, docId);
  return parseDoc(data);
}

export async function firestorePatchFields(
  collectionName: string,
  docId: string,
  payload: Record<string, unknown>,
  idToken: string
): Promise<Record<string, unknown>> {
  recordWrite(collectionName, 1);
  invalidateFirestoreDocCache(collectionName, docId);
  const params = new URLSearchParams();
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (v !== undefined) {
      params.append('updateMask.fieldPaths', k);
      fields[k] = toFirestoreValue(v);
    }
  }
  const url = `${BASE_DOC_URL}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}?${params.toString()}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: buildHeaders(idToken),
    body: JSON.stringify({ fields }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Firestore PATCH fields ${collectionName}/${docId} failed (${res.status}): ${body}`);
  }
  const data = (await res.json()) as FirestoreRestDoc;
  invalidateFirestoreDocCache(collectionName, docId);
  return parseDoc(data);
}

export async function firestoreDeleteDoc(
  collectionName: string,
  docId: string,
  idToken: string
): Promise<void> {
  recordDelete(collectionName, 1);
  invalidateFirestoreDocCache(collectionName, docId);
  const url = `${BASE_DOC_URL}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`;
  const res = await fetch(url, {
    method: 'DELETE',
    headers: buildHeaders(idToken),
  });
  if (!res.ok && res.status !== 404) {
    const body = await res.text();
    throw new Error(`Firestore DELETE ${collectionName}/${docId} failed (${res.status}): ${body}`);
  }
}

export async function firestoreQueryByField(
  collectionName: string,
  fieldPath: string,
  op: 'EQUAL' | 'IN',
  value: unknown,
  idToken?: string,
  limit = 200
): Promise<Record<string, unknown>[]> {
  const url = `${BASE_DOC_URL}:runQuery`;
  const structuredQuery = {
    from: [{ collectionId: collectionName }],
    where: {
      fieldFilter: {
        field: { fieldPath },
        op,
        value: toFirestoreValue(value),
      },
    },
    limit,
  };
  const res = await fetch(url, {
    method: 'POST',
    headers: buildHeaders(idToken),
    body: JSON.stringify({ structuredQuery }),
  });
  if (!res.ok) {
    recordQuery(collectionName, 0);
    const body = await res.text();
    throw new Error(`Firestore QUERY ${collectionName} failed (${res.status}): ${body}`);
  }
  const rows = (await res.json()) as Array<{ document?: FirestoreRestDoc }>;
  const docs = rows.filter((r) => Boolean(r.document)).map((r) => parseDoc(r.document!));
  recordQuery(collectionName, docs.length);
  return docs;
}

export function buildDocResourceName(collectionName: string, docId: string): string {
  return `projects/${firebaseConfig.projectId}/databases/${DATABASE_ID}/documents/${collectionName}/${docId}`;
}

export async function firestoreGetDocWithMeta(
  collectionName: string,
  docId: string,
  idToken?: string
): Promise<{ data: Record<string, unknown>; updateTime?: string } | null> {
  recordRead(collectionName, 1);
  const url = `${BASE_DOC_URL}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`;
  const res = await fetch(url, { headers: buildHeaders(idToken) });
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Firestore GET ${collectionName}/${docId} failed (${res.status}): ${body}`);
  }
  const doc = (await res.json()) as FirestoreRestDoc;
  return {
    data: parseDoc(doc),
    updateTime: doc.updateTime,
  };
}

export interface AtomicWriteOperation {
  collection: string;
  docId: string;
  payload: Record<string, unknown>;
  updateMaskFields?: string[];
  currentDocument?: { exists?: boolean; updateTime?: string };
}

export async function firestoreCommitWrites(
  writes: AtomicWriteOperation[],
  idToken: string
): Promise<void> {
  if (!writes.length) return;
  for (const w of writes) {
    recordWrite(w.collection, 1);
    invalidateFirestoreDocCache(w.collection, w.docId);
  }
  const url = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${DATABASE_ID}/documents:commit`;
  const formattedWrites = writes.map((w) => {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(w.payload)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    const writeObj: Record<string, unknown> = {
      update: {
        name: buildDocResourceName(w.collection, w.docId),
        fields,
      },
    };
    if (w.updateMaskFields && w.updateMaskFields.length > 0) {
      writeObj.updateMask = { fieldPaths: w.updateMaskFields };
    }
    if (w.currentDocument) {
      writeObj.currentDocument = w.currentDocument;
    }
    return writeObj;
  });

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: buildHeaders(idToken),
      body: JSON.stringify({ writes: formattedWrites }),
      signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = isTimeoutError(err);
    throw new FirestoreRestError({
      message: timedOut
        ? `Firestore COMMIT timed out after ${FIRESTORE_FETCH_TIMEOUT_MS}ms`
        : 'Firestore COMMIT network error',
      status: timedOut ? 504 : 503,
      collectionName: writes[0]?.collection || 'unknown',
      operation: 'COMMIT',
      isTimeout: timedOut,
    });
  }
  if (!res.ok) {
    const body = await res.text();
    const quota = isQuotaBody(res.status, body);
    throw new FirestoreRestError({
      message: `Firestore COMMIT failed (${res.status}): ${body.slice(0, 600)}`,
      status: quota ? 429 : res.status,
      collectionName: writes[0]?.collection || 'unknown',
      operation: 'COMMIT',
      isQuotaExceeded: quota,
    });
  }
  for (const w of writes) {
    invalidateFirestoreDocCache(w.collection, w.docId);
  }
}
