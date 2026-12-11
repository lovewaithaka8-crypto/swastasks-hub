import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Gift,
  Mail,
  MessageCircle,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import {
  fetchClientReferralSummary,
  type ClientReferralSummaryResponse,
} from '../../services/firestoreService';

function formatKes(amount: number | undefined | null): string {
  return `KES ${Number(amount || 0).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDate(val?: string): string {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return val;
  return d.toLocaleDateString('en-KE', { year: 'numeric', month: 'short', day: 'numeric' });
}

function statusBadge(status: string): string {
  const s = status.toLowerCase();
  if (s === 'credited' || s === 'qualified') {
    return 'text-[#15966b] bg-[#eaf8f2] border-[#bce8d4]';
  }
  if (s === 'pending_fx' || s === 'pending' || s === 'registered') {
    return 'text-[#9a6700] bg-[#fff8e6] border-[#f0d590]';
  }
  if (s === 'flagged' || s === 'suspended' || s === 'blocked' || s === 'reversed') {
    return 'text-[#d34552] bg-[#fff0f0] border-[#f1c7c7]';
  }
  return 'text-[#42556f] bg-[#f3f6fa] border-[#dce5f0]';
}

function formatStatusLabel(status: string): string {
  if (status === 'pending_fx') return 'Pending FX Rate';
  if (status === 'registered') return 'Registered';
  if (status === 'qualified') return 'Qualified';
  if (status === 'credited') return 'Credited to Wallet';
  if (status === 'flagged') return 'Flagged Review';
  if (status === 'suspended' || status === 'blocked') return 'Blocked';
  return status.replace(/_/g, ' ');
}

export function ClientReferralsView() {
  const [data, setData] = useState<ClientReferralSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<'code' | 'link' | null>(null);

  const loadReferrals = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const summary = await fetchClientReferralSummary();
      setData(summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load referral details.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReferrals();
  }, [loadReferrals]);

  const handleCopy = async (text: string, key: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // ignore clipboard unavailability
    }
  };

  if (loading && !data) {
    return (
      <div className="swas-card rounded-[13px] p-10 text-center space-y-2.5">
        <div className="w-7 h-7 border-2 border-[#1265c8] border-t-transparent rounded-full animate-spin mx-auto" />
        <p className="text-[13px] text-[#5b6d85]">Loading Client Referral Programme...</p>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="swas-card rounded-[13px] p-6 space-y-3 border border-[#f1c7c7] bg-[#fff5f5]">
        <div className="flex items-start gap-2.5 text-[#d34552]">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-[15px] font-bold">Unable to load referrals</h2>
            <p className="text-[13px] mt-1">{error}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadReferrals()}
          className="px-4 py-2 swas-btn-primary swas-btn-text rounded-[9px] inline-flex items-center gap-2 cursor-pointer"
        >
          <RefreshCw className="w-4 h-4" />
          <span>Retry</span>
        </button>
      </div>
    );
  }

  const rewardUsd = data?.referralRewardUsd ?? 5;
  const fxRate = data?.usdToKesRate ?? 0;
  const shareMessage = data
    ? `Join SWAS TASKS as a Client using my referral link and publish tasks with verified Kenyan talent: ${data.referralLink} (Referral Code: ${data.referralCode})`
    : '';

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="swas-card rounded-[13px] p-5 sm:p-6 bg-gradient-to-br from-[#0f294d] to-[#134280] text-white">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5 max-w-2xl">
            <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#7ee8c0]">
              <Gift className="w-4 h-4" />
              <span>SWAS TASKS Client Referral Programme</span>
            </div>
            <h2 className="font-display text-[20px] sm:text-[22px] font-bold text-white">
              Invite Clients &amp; Earn ${rewardUsd.toFixed(2)} USD per First Completed Task
            </h2>
            <p className="text-[13px] text-blue-100 leading-relaxed">
              Share your personal referral link below. When a referred new Client completes and
              approves their first qualifying task on SWAS TASKS, your ${rewardUsd.toFixed(2)} USD
              bonus is automatically converted into KES and credited directly to your wallet.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadReferrals()}
            disabled={loading}
            className="min-h-[38px] px-3.5 py-2 rounded-[9px] bg-white/10 hover:bg-white/20 text-white text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {data?.referralProgramEnabled === false ? (
          <div className="mt-4 p-3 rounded-[9px] bg-amber-500/20 border border-amber-300/40 text-[12px] text-amber-100">
            Note: The referral programme is currently paused by platform administration. Existing
            qualified rewards remain recorded.
          </div>
        ) : null}

        {data ? (
          <div className="mt-5 grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
            <div className="lg:col-span-4 rounded-[10px] bg-white/10 border border-white/15 p-4 flex flex-col justify-between">
              <div>
                <p className="text-[11px] uppercase tracking-wider text-blue-200 font-semibold">
                  Your Unique Referral Code
                </p>
                <p className="mt-1.5 font-mono text-[20px] font-bold text-white tracking-wider">
                  {data.referralCode}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleCopy(data.referralCode, 'code')}
                className="mt-3 min-h-[38px] px-3 py-2 rounded-[8px] bg-white text-[#102b50] text-[12px] font-bold inline-flex items-center justify-center gap-1.5 hover:bg-blue-50 cursor-pointer"
              >
                {copiedKey === 'code' ? (
                  <Check className="w-3.5 h-3.5 text-[#15966b]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === 'code' ? 'Code Copied' : 'Copy Code'}</span>
              </button>
            </div>

            <div className="lg:col-span-8 rounded-[10px] bg-white/10 border border-white/15 p-4 flex flex-col justify-between">
              <div>
                <p className="text-[11px] uppercase tracking-wider text-blue-200 font-semibold">
                  Your Shareable Registration Link
                </p>
                <p className="mt-1.5 font-mono text-[12px] sm:text-[13px] text-white break-all bg-[#091c36]/60 px-3 py-2 rounded-[7px] border border-white/10">
                  {data.referralLink}
                </p>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopy(data.referralLink, 'link')}
                  className="min-h-[38px] px-3.5 py-2 rounded-[8px] bg-[#00d98b] hover:bg-[#00c07b] text-[#051b14] text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedKey === 'link' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedKey === 'link' ? 'Link Copied' : 'Copy Referral Link'}</span>
                </button>
                <a
                  href={`https://wa.me/?text=${encodeURIComponent(shareMessage)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[38px] px-3.5 py-2 rounded-[8px] bg-[#15966b] hover:opacity-95 text-white text-[12px] font-semibold inline-flex items-center gap-1.5"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>Share via WhatsApp</span>
                </a>
                <a
                  href={`mailto:?subject=${encodeURIComponent('Join SWAS TASKS – Client Invitation')}&body=${encodeURIComponent(shareMessage)}`}
                  className="min-h-[38px] px-3.5 py-2 rounded-[8px] bg-white/15 hover:bg-white/25 text-white text-[12px] font-semibold inline-flex items-center gap-1.5"
                >
                  <Mail className="w-3.5 h-3.5" />
                  <span>Share via Email</span>
                </a>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* Live Metrics */}
      {data ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="swas-card rounded-[13px] p-4">
            <p className="swas-meta">Referred Clients</p>
            <p className="mt-1 text-[22px] font-bold text-[#172b46] tabular-nums">
              {data.totals.totalReferred}
            </p>
            <p className="text-[11px] text-[#5b6d85] mt-0.5">
              {data.totals.pendingCount} awaiting 1st task
            </p>
          </div>
          <div className="swas-card rounded-[13px] p-4">
            <p className="swas-meta">Qualified Rewards</p>
            <p className="mt-1 text-[22px] font-bold text-[#1265c8] tabular-nums">
              {data.totals.qualifiedCount}
            </p>
            <p className="text-[11px] text-[#5b6d85] mt-0.5">
              {data.totals.creditedCount} credited · {data.totals.pendingFxCount} awaiting FX
            </p>
          </div>
          <div className="swas-card rounded-[13px] p-4">
            <p className="swas-meta">Total Earned (USD)</p>
            <p className="mt-1 text-[22px] font-bold text-[#15966b] tabular-nums">
              ${data.totals.totalEarnedUsd.toFixed(2)}
            </p>
            <p className="text-[11px] text-[#5b6d85] mt-0.5">
              ${rewardUsd.toFixed(2)} per first completed task
            </p>
          </div>
          <div className="swas-card rounded-[13px] p-4">
            <p className="swas-meta">Wallet Credited (KES)</p>
            <p className="mt-1 text-[22px] font-bold text-[#15966b] tabular-nums">
              {formatKes(data.totals.totalEarnedKes)}
            </p>
            <p className="text-[11px] text-[#5b6d85] mt-0.5">
              {fxRate > 0 ? `Verified rate: 1 USD = KES ${fxRate}` : 'FX rate pending configuration'}
            </p>
          </div>
        </div>
      ) : null}

      {/* Governance & Eligibility Rules */}
      <div className="swas-card rounded-[13px] p-5 bg-[#f8fbff] border border-[#dce5f0] space-y-2.5">
        <div className="flex items-center gap-2 text-[#102b50] font-semibold text-[14px]">
          <ShieldCheck className="w-4 h-4 text-[#1265c8]" />
          <span>Referral Qualification &amp; Anti-Abuse Policy</span>
        </div>
        <ul className="grid sm:grid-cols-2 gap-2 text-[12px] text-[#42556f] list-disc pl-5">
          <li>Only genuine new Client accounts registered using your code/link qualify.</li>
          <li>Self-referrals sharing your UID, email, or phone number are blocked automatically.</li>
          <li>Your referral reward triggers once the referred client approves &amp; completes their first task.</li>
          <li>Payouts settle in KES using the platform&apos;s verified USD/KES conversion rate.</li>
        </ul>
      </div>

      {/* Referred Clients Table */}
      <div className="swas-card rounded-[13px] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#e1e8f2]">
          <h3 className="swas-heading-section">Referred Clients</h3>
          <p className="swas-desc">Live attribution status and first-task qualification progress.</p>
        </div>
        {!data || data.referrals.length === 0 ? (
          <div className="p-8 text-center text-[13px] text-[#5b6d85]">
            No clients have registered with your referral code yet. Share your link above to start earning.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="bg-[#f3f6fa] text-[#5b6d85] text-[12px]">
                <tr>
                  <th className="px-4 py-3 font-medium">Referred Client</th>
                  <th className="px-4 py-3 font-medium">Qualifying Task</th>
                  <th className="px-4 py-3 font-medium">Reward Status</th>
                  <th className="px-4 py-3 font-medium">USD / KES Credit</th>
                  <th className="px-4 py-3 font-medium">Registered</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eef3f8]">
                {data.referrals.map((r) => (
                  <tr key={r.referredClientUid} className="hover:bg-[#f9fbfe]">
                    <td className="px-4 py-3">
                      <p className="font-semibold text-[#172b46]">{r.referredClientName}</p>
                      <p className="text-[11px] text-[#5b6d85] font-mono">
                        {r.referredClientEmail || r.referredClientUid}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-[#42556f]">
                      {r.qualifyingTaskTitle ? (
                        <div>
                          <p className="font-medium text-[#172b46]">{r.qualifyingTaskTitle}</p>
                          <p className="text-[11px] text-[#5b6d85]">
                            Qualified {formatDate(r.qualifiedAt)}
                          </p>
                        </div>
                      ) : (
                        <span className="text-[12px] text-[#75869d]">Awaiting first approved task</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md border text-[11px] font-semibold ${statusBadge(
                          r.status
                        )}`}
                      >
                        {r.status === 'credited' ? <CheckCircle2 className="w-3 h-3" /> : null}
                        <span>{formatStatusLabel(r.status)}</span>
                      </span>
                    </td>
                    <td className="px-4 py-3 tabular-nums">
                      <p className="font-semibold text-[#172b46]">${Number(r.rewardUsd || 0).toFixed(2)} USD</p>
                      <p className="text-[11px] text-[#5b6d85]">
                        {r.rewardKes > 0
                          ? formatKes(r.rewardKes)
                          : r.rewardStatus === 'pending_fx'
                          ? 'Awaiting verified KES rate'
                          : '—'}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-[12px] text-[#5b6d85] tabular-nums">
                      {formatDate(r.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Reward Transactions */}
      {data && data.transactions.length > 0 ? (
        <div className="swas-card rounded-[13px] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#e1e8f2] flex items-center gap-2">
            <Wallet className="w-4 h-4 text-[#15966b]" />
            <div>
              <h3 className="swas-heading-section">Referral Reward Ledger</h3>
              <p className="swas-desc">Immutable wallet credits and FX conversion history.</p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="bg-[#f3f6fa] text-[#5b6d85] text-[12px]">
                <tr>
                  <th className="px-4 py-3 font-medium">Reference</th>
                  <th className="px-4 py-3 font-medium">Referred Client</th>
                  <th className="px-4 py-3 font-medium">Amount</th>
                  <th className="px-4 py-3 font-medium">FX Rate</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eef3f8]">
                {data.transactions.map((tx) => (
                  <tr key={tx.transactionId} className="hover:bg-[#f9fbfe]">
                    <td className="px-4 py-3 font-mono text-[12px] text-[#172b46]">
                      {tx.transactionId}
                    </td>
                    <td className="px-4 py-3 text-[#42556f]">
                      <p className="font-medium text-[#172b46]">{tx.referredClientName || tx.referredClientUid}</p>
                      <p className="text-[11px] text-[#5b6d85]">{tx.taskTitle || tx.taskId}</p>
                    </td>
                    <td className="px-4 py-3 tabular-nums">
                      <p className="font-semibold text-[#15966b]">
                        {tx.amountKes > 0 ? formatKes(tx.amountKes) : `$${tx.amountUsd.toFixed(2)} USD`}
                      </p>
                      <p className="text-[11px] text-[#5b6d85]">${tx.amountUsd.toFixed(2)} USD bonus</p>
                    </td>
                    <td className="px-4 py-3 text-[12px] text-[#5b6d85] tabular-nums">
                      {tx.usdToKesRate && tx.usdToKesRate > 0 ? `KES ${tx.usdToKesRate}/USD` : 'Pending FX'}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex px-2.5 py-0.5 rounded-md border text-[11px] font-semibold ${statusBadge(
                          tx.status
                        )}`}
                      >
                        {formatStatusLabel(tx.status)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-[12px] text-[#5b6d85] tabular-nums">
                      {formatDate(tx.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}
