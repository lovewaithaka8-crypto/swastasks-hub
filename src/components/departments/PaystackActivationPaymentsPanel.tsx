import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Download,
  RefreshCw,
  Search,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { apiFetch } from '../../services/firestoreService';

interface ActivationPaymentRow {
  reference: string;
  firebaseUid: string;
  fullName: string;
  email: string;
  phone: string;
  accountType: string;
  amountKes: number;
  currency: string;
  status: string;
  verificationStatus: string;
  activationApplied: boolean;
  paystackTransactionId?: string | number | null;
  channel?: string | null;
  gatewayResponse?: string | null;
  paidAt?: string | null;
  verifiedAt?: string | null;
  createdAt: string;
}

interface ActivationAuditRow {
  auditId?: string;
  action?: string;
  targetId?: string;
  actorEmail?: string;
  reason?: string;
  createdAt?: string;
}

interface AdminActivationResponse {
  totals: {
    totalAttempts: number;
    successful: number;
    pending: number;
    failed: number;
    totalRevenueKes: number;
  };
  payments: ActivationPaymentRow[];
  auditLogs: ActivationAuditRow[];
  config: {
    feeKes: number;
    currency: string;
    configured: boolean;
    environment: 'live' | 'test' | 'unconfigured';
    publicKeyConfigured?: boolean;
    webhookSecretConfigured?: boolean;
    callbackUrl?: string;
    webhookUrl?: string;
    callbackConfigured: boolean;
    adminPersistenceConfigured: boolean;
  };
}

interface PaystackBalanceResponse {
  configured: boolean;
  environment: 'live' | 'test' | 'unconfigured';
  balances: Array<{ currency: string; balance: number; balanceMinor: number }>;
  fetchedAt: string;
}

function formatKes(amount: number): string {
  return `KES ${Number(amount || 0).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function PaystackActivationPaymentsPanel() {
  const [data, setData] = useState<AdminActivationResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('all');
  const [roleFilter, setRoleFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [balanceState, setBalanceState] = useState<{
    loading: boolean;
    data: PaystackBalanceResponse | null;
    error: string | null;
  }>({ loading: false, data: null, error: null });

  const loadBalance = useCallback(async () => {
    setBalanceState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const bal = await apiFetch<PaystackBalanceResponse>('/api/v1/admin/paystack/balance');
      setBalanceState({ loading: false, data: bal, error: null });
    } catch (err) {
      setBalanceState({
        loading: false,
        data: null,
        error:
          err instanceof Error
            ? err.message
            : 'Paystack live balance unavailable — configure PAYSTACK_SECRET_KEY.',
      });
    }
  }, []);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        status: statusFilter,
        role: roleFilter,
        ...(search.trim() ? { search: search.trim() } : {}),
      });
      const res = await apiFetch<AdminActivationResponse>(
        `/api/v1/admin/activation-payments?${qs.toString()}`
      );
      setData(res);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load Paystack activation payments.'
      );
    } finally {
      setLoading(false);
    }
  }, [statusFilter, roleFilter, search]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadOverview();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadOverview]);

  useEffect(() => {
    void loadBalance();
  }, [loadBalance]);

  const exportCsv = () => {
    const rows = data?.payments || [];
    if (rows.length === 0) return;
    const header = [
      'reference',
      'fullName',
      'email',
      'phone',
      'accountType',
      'amountKes',
      'currency',
      'status',
      'verificationStatus',
      'paystackTransactionId',
      'channel',
      'verifiedAt',
      'createdAt',
    ];
    const escape = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [
      header.join(','),
      ...rows.map((r) =>
        [
          r.reference,
          r.fullName,
          r.email,
          r.phone,
          r.accountType,
          r.amountKes,
          r.currency,
          r.status,
          r.verificationStatus,
          r.paystackTransactionId || '',
          r.channel || '',
          r.verifiedAt || '',
          r.createdAt,
        ]
          .map(escape)
          .join(',')
      ),
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `swas-paystack-activations-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const totals = data?.totals || {
    totalAttempts: 0,
    successful: 0,
    pending: 0,
    failed: 0,
    totalRevenueKes: 0,
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-[#172B46] flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-[#1265C8]" />
            Paystack Activation Payments
          </h2>
          <p className="text-xs text-[#75869D] mt-0.5">
            One-time KSh {data?.config.feeKes ?? 50} workplace activation records verified strictly against Paystack API &amp; HMAC SHA512 webhooks. Manual overrides are disabled for financial integrity.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={exportCsv}
            disabled={!data || data.payments.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#172B46] bg-white border border-slate-200 hover:bg-slate-50 rounded-md disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => {
              void loadOverview();
              void loadBalance();
            }}
            disabled={loading || balanceState.loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#172B46] bg-white border border-slate-200 hover:bg-slate-50 rounded-md disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {data && (!data.config.configured || !data.config.adminPersistenceConfigured) ? (
        <div className="rounded-lg bg-amber-50 border border-amber-200 p-4 text-xs text-[#8A5A10] space-y-1">
          <p className="font-semibold">Paystack Server Configuration Required</p>
          {!data.config.configured ? (
            <p>• <code>PAYSTACK_SECRET_KEY</code> is not set in server environment variables.</p>
          ) : null}
          {!data.config.adminPersistenceConfigured ? (
            <p>• Firebase Admin Firestore credentials (<code>FIREBASE_PROJECT_ID</code>, <code>FIREBASE_CLIENT_EMAIL</code>, <code>FIREBASE_PRIVATE_KEY</code>) are required for authoritative server-side activation writes.</p>
          ) : null}
        </div>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-[#172B46] flex items-center gap-1.5">
              <Wallet className="w-4 h-4 text-[#1265C8]" />
              Live Paystack Merchant Balance
            </p>
            <span className="text-[11px] font-medium text-[#75869D] uppercase">
              {data?.config.environment || 'unconfigured'}
            </span>
          </div>
          {balanceState.loading ? (
            <p className="mt-2 text-xs text-[#75869D]">Querying Paystack balance API...</p>
          ) : balanceState.data && balanceState.data.balances.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-4">
              {balanceState.data.balances.map((b) => (
                <div key={b.currency}>
                  <p className="text-[11px] text-[#75869D]">{b.currency} Available</p>
                  <p className="text-lg font-semibold tabular-nums text-[#172B46]">
                    {b.currency} {b.balance.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-xs text-[#8A5A10]">
              {balanceState.error || 'Not configured — set PAYSTACK_SECRET_KEY in server environment variables.'}
            </p>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4 text-xs space-y-1.5">
          <p className="font-semibold text-[#172B46]">Paystack API Configuration Endpoints</p>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
            <span className="text-[#75869D]">Callback URL</span>
            <code className="font-mono text-[#172B46] bg-[#F3F6FA] px-2 py-0.5 rounded break-all">
              {data?.config.callbackUrl || 'https://swastasks-hub.vercel.app/payment/callback'}
            </code>
          </div>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
            <span className="text-[#75869D]">Webhook URL</span>
            <code className="font-mono text-[#172B46] bg-[#F3F6FA] px-2 py-0.5 rounded break-all">
              {data?.config.webhookUrl || 'https://swastasks-hub.vercel.app/api/webhooks/paystack'}
            </code>
          </div>
        </div>
      </div>

      {error ? (
        <div className="rounded-lg bg-red-50 border border-red-200 p-3 text-xs text-[#C63D3D]">
          {error}
        </div>
      ) : null}

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs text-[#75869D]">Total Attempts</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-[#172B46]">
            {totals.totalAttempts}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs text-[#75869D]">Successful</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-[#15966B]">
            {totals.successful}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs text-[#75869D]">Pending</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-[#B7791F]">
            {totals.pending}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs text-[#75869D]">Failed / Abandoned</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-[#C63D3D]">
            {totals.failed}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4 col-span-2 lg:col-span-1">
          <p className="text-xs text-[#75869D]">Verified Revenue</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-[#1265C8]">
            {formatKes(totals.totalRevenueKes)}
          </p>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-[#75869D] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, email, phone, UID, or Paystack reference..."
            className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:border-[#1265C8]"
          />
        </div>
        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          className="px-3 py-2 text-sm border border-slate-200 rounded-md bg-white text-[#172B46]"
        >
          <option value="all">All Roles</option>
          <option value="client">Clients</option>
          <option value="worker">Workers</option>
          <option value="hybrid">Hybrid</option>
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 text-sm border border-slate-200 rounded-md bg-white text-[#172B46]"
        >
          <option value="all">All Statuses</option>
          <option value="success">Successful</option>
          <option value="pending">Pending</option>
          <option value="failed">Failed / Abandoned</option>
        </select>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-[#172B46]">
            Activation Transactions ({data?.payments.length ?? 0})
          </h3>
        </div>
        {loading && !data ? (
          <div className="p-8 text-center text-sm text-[#75869D]">Loading activation records...</div>
        ) : !data || data.payments.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#75869D]">
            No real Paystack activation payment records match your filter yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                <tr>
                  <th className="px-4 py-3 font-medium">Student / Client</th>
                  <th className="px-4 py-3 font-medium">Phone</th>
                  <th className="px-4 py-3 font-medium">Paystack Reference / ID</th>
                  <th className="px-4 py-3 font-medium text-right">Amount</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Verification</th>
                  <th className="px-4 py-3 font-medium text-right">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.payments.map((p) => (
                  <tr key={p.reference} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <p className="font-medium text-[#172B46]">{p.fullName}</p>
                      <p className="text-[11px] text-[#75869D]">{p.email}</p>
                    </td>
                    <td className="px-4 py-3 text-[#172B46] whitespace-nowrap">{p.phone || '—'}</td>
                    <td className="px-4 py-3 font-mono text-[#172B46]">
                      <p className="break-all">{p.reference}</p>
                      {p.paystackTransactionId ? (
                        <p className="text-[11px] text-[#75869D]">Tx: {p.paystackTransactionId}</p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums font-medium text-[#172B46]">
                      {p.currency} {Number(p.amountKes || 0).toFixed(2)}
                    </td>
                    <td className="px-4 py-3">
                      {p.status === 'success' ? (
                        <span className="inline-flex items-center gap-1 font-semibold text-[#15966B]">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Success
                        </span>
                      ) : p.status === 'pending' || p.status === 'initialized' ? (
                        <span className="inline-flex items-center gap-1 font-semibold text-[#B7791F]">
                          <Clock className="w-3.5 h-3.5" />
                          Pending
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-semibold text-[#C63D3D]">
                          <AlertCircle className="w-3.5 h-3.5" />
                          {p.status}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-[#42556F] capitalize">
                      {p.verificationStatus}
                    </td>
                    <td className="px-4 py-3 text-right text-[#75869D] whitespace-nowrap">
                      {new Date(p.verifiedAt || p.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-[#172B46]">Activation Audit Trail</h3>
        </div>
        {!data || data.auditLogs.length === 0 ? (
          <div className="p-6 text-center text-xs text-[#75869D]">
            No activation audit events recorded yet.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {data.auditLogs.slice(0, 30).map((log, i) => (
              <div key={log.auditId || i} className="px-5 py-3 text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
                <div>
                  <span className="font-mono font-semibold text-[#172B46]">{log.action}</span>
                  <span className="text-[#75869D] ml-2">{log.reason}</span>
                </div>
                <span className="text-[11px] text-[#75869D] whitespace-nowrap">
                  {log.createdAt ? new Date(log.createdAt).toLocaleString() : '—'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
