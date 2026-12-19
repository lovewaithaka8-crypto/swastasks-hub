export type SwasRole = 'super_admin' | 'admin' | 'staff' | 'client' | 'worker';

export interface Env {
  ENVIRONMENT: string;
  ALLOWED_ORIGINS: string;
  FIREBASE_PROJECT_ID: string;
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  R2_BUCKET_NAME: string;
  R2_ACCOUNT_ID: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  OFFICIAL_PLATFORM_EMAIL?: string;
  INVITATION_SIGNING_SECRET?: string;
  PAYOUT_ENCRYPTION_KEY?: string;
  REFERRAL_REWARD_USD?: string;
  REVIEW_SLA_MINUTES?: string;
  // Cloudflare bindings (optional at type-check time for free-tier fallback)
  SWAS_DOCUMENTS?: {
    put(key: string, value: ReadableStream | ArrayBuffer | ArrayBufferView | string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
    get(key: string): Promise<{ body: ReadableStream | null; httpMetadata?: { contentType?: string }; size: number } | null>;
    head(key: string): Promise<{ size: number; httpMetadata?: { contentType?: string } } | null>;
    delete(key: string): Promise<void>;
  };
  SWAS_JOBS_QUEUE?: {
    send(body: SwasQueueJob, options?: { delaySeconds?: number }): Promise<void>;
  };
}

export interface AuthenticatedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  authProvider: 'supabase' | 'firebase';
  role: SwasRole;
  accountStatus: string;
  departments: string[];
  actions: string[];
}

export type SwasQueueJobType =
  | 'send_email'
  | 'process_document'
  | 'check_referral_reward'
  | 'task_notification'
  | 'finance_notification'
  | 'review_deadline_alert';

export interface SwasQueueJob {
  jobId: string;
  idempotencyKey: string;
  type: SwasQueueJobType;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface ApiContext {
  request: Request;
  url: URL;
  env: Env;
  correlationId: string;
  corsOrigin: string | null;
  user?: AuthenticatedUser;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  resetEpochSec: number;
}
