import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calculator,
  Download,
  Printer,
  RefreshCw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { apiFetch, exportRecordsToCsv } from '../../services/firestoreService';

type FeeType = 'fixed' | 'percentage';
type CollectionMethod = 'add_to_deduction' | 'deduct_from_amount';

interface FeeOverride {
  enabled?: boolean;
  feeType?: FeeType;
  collectionMethod?: CollectionMethod;
  fixedFee?: number;
  percentageFee?: number;
  minFee?: number;
  maxFee?: number;
  currency?: string;
}

interface WithdrawalFeeSettings {
  enabled: boolean;
  feeType: FeeType;
  collectionMethod: CollectionMethod;
  fixedFee: number;
  percentageFee: number;
  minFee: number;
  maxFee: number;
  defaultCurrency: string;
  countryOverrides: Record<string, FeeOverride>;
  institutionOverrides: Record<string, FeeOverride>;
  effectiveDate: string;
  description: string;
  updatedAt?: string;
  updatedByEmail?: string;
  lastReason?: string;
}

interface ActivationFeeSettings {
  enabled: boolean;
  defaultAmount: number;
  defaultCurrency: string;
  paymentGatewayId: string;
  effectiveDate: string;
  description: string;
  exemptExistingActiveUsers: boolean;
  accountTypeFees: {
    worker: { enabled: boolean; amount: number };
    client: { enabled: boolean; amount: number };
    hybrid: { enabled: boolean; amount: number };
  };
  countryOverrides: Record<
    string,
    { enabled?: boolean; amount?: number; currency?: string; workerAmount?: number; clientAmount?: number; hybridAmount?: number }
  >;
  updatedAt?: string;
  updatedByEmail?: string;
  lastReason?: string;
}

interface FeeHistoryRow {
  id: string;
  category: string;
  reference: string;
  userUid: string;
  userEmail: string;
  countryCode: string;
  institutionId: string;
  currency: string;
  requestedAmount: number;
  feeAmount: number;
  netAmount: number;
  collectionMethod?: string;
  status: string;
  sourceCollection: string;
  createdAt: string;
}

interface FeeRevenueReport {
  generatedAt: string;
  currency: string;
  totals: {
    totalFeeRevenue: number;
    withdrawalFees: number;
    activationFees: number;
    otherPlatformFees: number;
    transactionCount: number;
    pendingActivationFees: number;
  };
  byPeriod: { today: number; last7Days: number; last30Days: number };
  daily: Array<{ date: string; total: number; withdrawalFees: number; activationFees: number; count: number }>;
  weekly: Array<{ week: string; total: number; withdrawalFees: number; activationFees: number; count: number }>;
  monthly: Array<{ month: string; total: number; withdrawalFees: number; activationFees: number; count: number }>;
  byCountry: Array<{ countryCode: string; total: number; withdrawalFees: number; activationFees: number; count: number }>;
  byCategory: Array<{ category: string; total: number; count: number }>;
}

const DEFAULT_COUNTRIES = ['KE', 'UG', 'TZ', 'RW', 'NG'];

function money(val: number, cur = 'KES') {
  return `${cur} ${Number(val || 0).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function FeesChargesManagerPanel() {
  const [tab, setTab] = useState<'withdrawal' | 'activation' | 'history' | 'reports'>('withdrawal');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [withdrawalCfg, setWithdrawalCfg] = useState<WithdrawalFeeSettings | null>(null);
  const [activationCfg, setActivationCfg] = useState<ActivationFeeSettings | null>(null);
  const [history, setHistory] = useState<FeeHistoryRow[]>([]);
  const [report, setReport] = useState<FeeRevenueReport | null>(null);
  const [reason, setReason] = useState('');
  const [historyFilter, setHistoryFilter] = useState<'all' | 'withdrawal_fee' | 'activation_fee' | 'platform_fee'>('all');
  const [exampleAmount, setExampleAmount] = useState(1000);
  const [newCountryCode, setNewCountryCode] = useState('UG');
  const [newActCountryCode, setNewActCountryCode] = useState('UG');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        withdrawalFeeSettings: WithdrawalFeeSettings;
        activationFeeSettings: ActivationFeeSettings;
        history: FeeHistoryRow[];
        report: FeeRevenueReport;
      }>('/api/v1/admin/finance/fees');
      setWithdrawalCfg(res.withdrawalFeeSettings);
      setActivationCfg(res.activationFeeSettings);
      setHistory(res.history || []);
      setReport(res.report || null);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to load fees & charges.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const liveExample = useMemo(() => {
    if (!withdrawalCfg) return null;
    const req = Math.max(0, Number(exampleAmount || 0));
    if (!withdrawalCfg.enabled) {
      return { fee: 0, totalDeducted: req, netPayout: req };
    }
    let raw =
      withdrawalCfg.feeType === 'percentage'
        ? (req * Math.max(0, withdrawalCfg.percentageFee)) / 100
        : Math.max(0, withdrawalCfg.fixedFee);
    if (withdrawalCfg.minFee > 0 && raw < withdrawalCfg.minFee) raw = withdrawalCfg.minFee;
    if (withdrawalCfg.maxFee > 0 && raw > withdrawalCfg.maxFee) raw = withdrawalCfg.maxFee;
    const fee = Math.round(raw * 100) / 100;
    return withdrawalCfg.collectionMethod === 'add_to_deduction'
      ? { fee, totalDeducted: Math.round((req + fee) * 100) / 100, netPayout: req }
      : { fee, totalDeducted: req, netPayout: Math.round((req - fee) * 100) / 100 };
  }, [withdrawalCfg, exampleAmount]);

  const handleSaveWithdrawal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!withdrawalCfg) return;
    if (reason.trim().length < 3) {
      setFeedback({ type: 'err', text: 'Enter an administrative change reason (at least 3 characters).' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ withdrawalFeeSettings: WithdrawalFeeSettings }>(
        '/api/v1/admin/finance/fees/withdrawal',
        {
          method: 'PATCH',
          body: JSON.stringify({ ...withdrawalCfg, reason: reason.trim() }),
        }
      );
      setWithdrawalCfg(res.withdrawalFeeSettings);
      setReason('');
      setFeedback({ type: 'ok', text: 'Withdrawal fee configuration saved and recorded in financial audit logs.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to save withdrawal fee settings.' });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveActivation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activationCfg) return;
    if (reason.trim().length < 3) {
      setFeedback({ type: 'err', text: 'Enter an administrative change reason (at least 3 characters).' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ activationFeeSettings: ActivationFeeSettings }>(
        '/api/v1/admin/finance/fees/activation',
        {
          method: 'PATCH',
          body: JSON.stringify({ ...activationCfg, reason: reason.trim() }),
        }
      );
      setActivationCfg(res.activationFeeSettings);
      setReason('');
      setFeedback({ type: 'ok', text: 'Independent account activation fee configuration saved and audited.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to save activation fee settings.' });
    } finally {
      setSaving(false);
    }
  };

  const filteredHistory = useMemo(
    () => (historyFilter === 'all' ? history : history.filter((h) => h.category === historyFilter)),
    [history, historyFilter]
  );

  const exportHistoryCsv = () => {
    exportRecordsToCsv(
      `swas-tasks-fee-history-${new Date().toISOString().slice(0, 10)}.csv`,
      ['ID', 'Category', 'Reference', 'UserEmail', 'Country', 'Currency', 'Requested', 'Fee', 'Net', 'Method', 'Status', 'CreatedAt'],
      filteredHistory.map((h) => [
        h.id,
        h.category,
        h.reference,
        h.userEmail,
        h.countryCode,
        h.currency,
        h.requestedAmount,
        h.feeAmount,
        h.netAmount,
        h.collectionMethod || '',
        h.status,
        h.createdAt,
      ])
    );
  };

  if (loading && !withdrawalCfg) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-[#75869D]">
        Loading centralized Fees &amp; Charges controls...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="typo-card-heading text-[#172B46] flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-[#1265C8]" />
            Fees &amp; Charges Management
          </h2>
          <p className="mt-1 typo-meta text-[#75869D]">
            Configure Withdrawal Fees (Method A / Method B) and independent Account Activation Fees backed by live Firestore rules and audit logs.
          </p>
        </div>
        <div className="flex items-center gap-2 no-print">
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-[#172B46] rounded-md"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 no-print">
        {[
          { id: 'withdrawal', label: 'Withdrawal Fee Settings' },
          { id: 'activation', label: 'Account Activation Fee Settings' },
          { id: 'history', label: `Fee Collection History (${history.length})` },
          { id: 'reports', label: 'Fee Revenue Reports' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id as typeof tab)}
            className={`px-3.5 py-2 text-xs font-semibold rounded-md border ${
              tab === t.id
                ? 'bg-[#102B50] text-white border-[#102B50]'
                : 'bg-white text-[#172B46] border-slate-200 hover:bg-slate-50'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {feedback ? (
        <div
          className={`p-3 rounded-md border text-xs ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-[#15966B]'
              : 'bg-red-50 border-red-200 text-[#D34552]'
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      {tab === 'withdrawal' && withdrawalCfg ? (
        <form onSubmit={handleSaveWithdrawal} className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h3 className="text-sm font-semibold text-[#172B46]">Withdrawal Fee Controls</h3>
              <p className="text-xs text-[#75869D]">
                When OFF, zero withdrawal fee is charged across all channels.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={withdrawalCfg.enabled}
                onChange={(e) => setWithdrawalCfg({ ...withdrawalCfg, enabled: e.target.checked })}
                className="rounded border-slate-300 text-[#1265C8]"
              />
              <span className={withdrawalCfg.enabled ? 'text-[#15966B]' : 'text-[#75869D]'}>
                {withdrawalCfg.enabled ? 'WITHDRAWAL FEES ENABLED' : 'WITHDRAWAL FEES DISABLED'}
              </span>
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div>
              <label className="block font-medium text-[#172B46] mb-1">Fee Calculation Type</label>
              <select
                value={withdrawalCfg.feeType}
                onChange={(e) => setWithdrawalCfg({ ...withdrawalCfg, feeType: e.target.value as FeeType })}
                className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
              >
                <option value="fixed">Fixed Amount</option>
                <option value="percentage">Percentage (%)</option>
              </select>
            </div>
            <div>
              <label className="block font-medium text-[#172B46] mb-1">Collection Method</label>
              <select
                value={withdrawalCfg.collectionMethod}
                onChange={(e) =>
                  setWithdrawalCfg({ ...withdrawalCfg, collectionMethod: e.target.value as CollectionMethod })
                }
                className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
              >
                <option value="add_to_deduction">Method A: Charge in addition (1,000 + 30 → 1,030 deducted)</option>
                <option value="deduct_from_amount">Method B: Deduct from payout (1,000 → 30 fee, 970 paid)</option>
              </select>
            </div>
            <div>
              <label className="block font-medium text-[#172B46] mb-1">Default Currency</label>
              <input
                type="text"
                value={withdrawalCfg.defaultCurrency}
                onChange={(e) => setWithdrawalCfg({ ...withdrawalCfg, defaultCurrency: e.target.value.toUpperCase() })}
                className="w-full px-3 py-2 border border-slate-200 rounded-md"
              />
            </div>
            <div>
              <label className="block font-medium text-[#172B46] mb-1">
                {withdrawalCfg.feeType === 'fixed' ? 'Fixed Fee Amount' : 'Percentage Rate (%)'}
              </label>
              <input
                type="number"
                step="0.01"
                min={0}
                value={withdrawalCfg.feeType === 'fixed' ? withdrawalCfg.fixedFee : withdrawalCfg.percentageFee}
                onChange={(e) =>
                  withdrawalCfg.feeType === 'fixed'
                    ? setWithdrawalCfg({ ...withdrawalCfg, fixedFee: Number(e.target.value) })
                    : setWithdrawalCfg({ ...withdrawalCfg, percentageFee: Number(e.target.value) })
                }
                className="w-full px-3 py-2 border border-slate-200 rounded-md tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium text-[#172B46] mb-1">Minimum Fee Cap (0 = none)</label>
              <input
                type="number"
                step="0.01"
                min={0}
                value={withdrawalCfg.minFee}
                onChange={(e) => setWithdrawalCfg({ ...withdrawalCfg, minFee: Number(e.target.value) })}
                className="w-full px-3 py-2 border border-slate-200 rounded-md tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium text-[#172B46] mb-1">Maximum Fee Cap (0 = none)</label>
              <input
                type="number"
                step="0.01"
                min={0}
                value={withdrawalCfg.maxFee}
                onChange={(e) => setWithdrawalCfg({ ...withdrawalCfg, maxFee: Number(e.target.value) })}
                className="w-full px-3 py-2 border border-slate-200 rounded-md tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium text-[#172B46] mb-1">Effective Date (optional)</label>
              <input
                type="date"
                value={withdrawalCfg.effectiveDate ? withdrawalCfg.effectiveDate.slice(0, 10) : ''}
                onChange={(e) => setWithdrawalCfg({ ...withdrawalCfg, effectiveDate: e.target.value })}
                className="w-full px-3 py-2 border border-slate-200 rounded-md"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block font-medium text-[#172B46] mb-1">Customer-Facing Fee Description</label>
              <input
                type="text"
                value={withdrawalCfg.description}
                onChange={(e) => setWithdrawalCfg({ ...withdrawalCfg, description: e.target.value })}
                className="w-full px-3 py-2 border border-slate-200 rounded-md"
              />
            </div>
          </div>

          {/* Live Method A / Method B Example Calculator */}
          {liveExample ? (
            <div className="rounded-lg bg-[#F3F6FA] border border-slate-200 p-4 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[#102B50] flex items-center gap-1.5">
                  <Calculator className="w-3.5 h-3.5 text-[#1265C8]" />
                  Live Server-Formula Preview ({withdrawalCfg.collectionMethod === 'add_to_deduction' ? 'Method A' : 'Method B'})
                </span>
                <label className="inline-flex items-center gap-1.5">
                  <span className="text-[#75869D]">Test Amount:</span>
                  <input
                    type="number"
                    min={1}
                    value={exampleAmount}
                    onChange={(e) => setExampleAmount(Number(e.target.value))}
                    className="w-24 px-2 py-1 border border-slate-300 rounded bg-white tabular-nums"
                  />
                </label>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                <div>
                  <p className="text-[#75869D]">Requested</p>
                  <p className="font-mono font-semibold text-[#172B46]">{money(exampleAmount, withdrawalCfg.defaultCurrency)}</p>
                </div>
                <div>
                  <p className="text-[#75869D]">Fee</p>
                  <p className="font-mono font-semibold text-[#D34552]">{money(liveExample.fee, withdrawalCfg.defaultCurrency)}</p>
                </div>
                <div>
                  <p className="text-[#75869D]">Wallet Deduction</p>
                  <p className="font-mono font-semibold text-[#102B50]">{money(liveExample.totalDeducted, withdrawalCfg.defaultCurrency)}</p>
                </div>
                <div>
                  <p className="text-[#75869D]">Net Payout</p>
                  <p className="font-mono font-semibold text-[#15966B]">{money(liveExample.netPayout, withdrawalCfg.defaultCurrency)}</p>
                </div>
              </div>
            </div>
          ) : null}

          {/* Country Overrides */}
          <div className="border-t border-slate-100 pt-4 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <h4 className="font-semibold text-[#172B46]">Country-Specific Overrides</h4>
              <div className="flex items-center gap-2">
                <select
                  value={newCountryCode}
                  onChange={(e) => setNewCountryCode(e.target.value)}
                  className="px-2 py-1 border border-slate-200 rounded bg-white"
                >
                  {DEFAULT_COUNTRIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() =>
                    setWithdrawalCfg({
                      ...withdrawalCfg,
                      countryOverrides: {
                        ...withdrawalCfg.countryOverrides,
                        [newCountryCode]: withdrawalCfg.countryOverrides[newCountryCode] || {
                          enabled: true,
                          feeType: withdrawalCfg.feeType,
                          fixedFee: withdrawalCfg.fixedFee,
                          percentageFee: withdrawalCfg.percentageFee,
                          currency: withdrawalCfg.defaultCurrency,
                        },
                      },
                    })
                  }
                  className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 rounded font-medium text-[#172B46]"
                >
                  + Add Country
                </button>
              </div>
            </div>
            {Object.entries(withdrawalCfg.countryOverrides).length === 0 ? (
              <p className="text-[#75869D]">No country overrides configured. Global rule applies to all countries.</p>
            ) : (
              <div className="space-y-2">
                {Object.entries(withdrawalCfg.countryOverrides).map(([code, ov]) => (
                  <div key={code} className="flex flex-wrap items-center gap-2 p-2.5 rounded border border-slate-200 bg-slate-50">
                    <span className="font-mono font-semibold w-10">{code}</span>
                    <input
                      type="number"
                      step="0.01"
                      value={ov.fixedFee ?? 0}
                      onChange={(e) =>
                        setWithdrawalCfg({
                          ...withdrawalCfg,
                          countryOverrides: {
                            ...withdrawalCfg.countryOverrides,
                            [code]: { ...ov, fixedFee: Number(e.target.value) },
                          },
                        })
                      }
                      className="w-24 px-2 py-1 border border-slate-200 rounded bg-white"
                      placeholder="Fixed"
                    />
                    <input
                      type="number"
                      step="0.01"
                      value={ov.percentageFee ?? 0}
                      onChange={(e) =>
                        setWithdrawalCfg({
                          ...withdrawalCfg,
                          countryOverrides: {
                            ...withdrawalCfg.countryOverrides,
                            [code]: { ...ov, percentageFee: Number(e.target.value) },
                          },
                        })
                      }
                      className="w-20 px-2 py-1 border border-slate-200 rounded bg-white"
                      placeholder="%"
                    />
                    <input
                      type="text"
                      value={ov.currency || 'KES'}
                      onChange={(e) =>
                        setWithdrawalCfg({
                          ...withdrawalCfg,
                          countryOverrides: {
                            ...withdrawalCfg.countryOverrides,
                            [code]: { ...ov, currency: e.target.value.toUpperCase() },
                          },
                        })
                      }
                      className="w-16 px-2 py-1 border border-slate-200 rounded bg-white"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const next = { ...withdrawalCfg.countryOverrides };
                        delete next[code];
                        setWithdrawalCfg({ ...withdrawalCfg, countryOverrides: next });
                      }}
                      className="ml-auto text-[#D34552] hover:underline"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-col sm:flex-row gap-3 pt-3 border-t border-slate-100">
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Required audit reason for this fee change..."
              className="flex-1 px-3 py-2 text-xs border border-slate-200 rounded-md"
            />
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-60"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? 'Saving...' : 'Save Withdrawal Fee Settings'}
            </button>
          </div>
        </form>
      ) : null}

      {tab === 'activation' && activationCfg ? (
        <form onSubmit={handleSaveActivation} className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h3 className="text-sm font-semibold text-[#172B46]">Independent Account Activation Fee</h3>
              <p className="text-xs text-[#75869D]">
                Completely separate from withdrawal fees. Existing active accounts are exempt and payment never bypasses admin approval.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={activationCfg.enabled}
                onChange={(e) => setActivationCfg({ ...activationCfg, enabled: e.target.checked })}
                className="rounded border-slate-300 text-[#1265C8]"
              />
              <span className={activationCfg.enabled ? 'text-[#15966B]' : 'text-[#75869D]'}>
                {activationCfg.enabled ? 'ACTIVATION FEE ENABLED' : 'ACTIVATION FEE DISABLED'}
              </span>
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div>
              <label className="block font-medium text-[#172B46] mb-1">Default Fee Amount</label>
              <input
                type="number"
                step="0.01"
                min={0}
                value={activationCfg.defaultAmount}
                onChange={(e) => setActivationCfg({ ...activationCfg, defaultAmount: Number(e.target.value) })}
                className="w-full px-3 py-2 border border-slate-200 rounded-md tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium text-[#172B46] mb-1">Default Currency</label>
              <input
                type="text"
                value={activationCfg.defaultCurrency}
                onChange={(e) => setActivationCfg({ ...activationCfg, defaultCurrency: e.target.value.toUpperCase() })}
                className="w-full px-3 py-2 border border-slate-200 rounded-md"
              />
            </div>
            <div>
              <label className="block font-medium text-[#172B46] mb-1">Preferred Payment Gateway ID</label>
              <input
                type="text"
                value={activationCfg.paymentGatewayId}
                onChange={(e) => setActivationCfg({ ...activationCfg, paymentGatewayId: e.target.value })}
                placeholder="e.g. daraja_stk, paystack"
                className="w-full px-3 py-2 border border-slate-200 rounded-md"
              />
            </div>
            <div>
              <label className="block font-medium text-[#172B46] mb-1">Effective Date (optional)</label>
              <input
                type="date"
                value={activationCfg.effectiveDate ? activationCfg.effectiveDate.slice(0, 10) : ''}
                onChange={(e) => setActivationCfg({ ...activationCfg, effectiveDate: e.target.value })}
                className="w-full px-3 py-2 border border-slate-200 rounded-md"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block font-medium text-[#172B46] mb-1">Description</label>
              <input
                type="text"
                value={activationCfg.description}
                onChange={(e) => setActivationCfg({ ...activationCfg, description: e.target.value })}
                className="w-full px-3 py-2 border border-slate-200 rounded-md"
              />
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-[#172B46] cursor-pointer">
            <input
              type="checkbox"
              checked={activationCfg.exemptExistingActiveUsers}
              onChange={(e) => setActivationCfg({ ...activationCfg, exemptExistingActiveUsers: e.target.checked })}
              className="rounded border-slate-300 text-[#1265C8]"
            />
            <ShieldCheck className="w-4 h-4 text-[#15966B]" />
            <span>Exempt all existing active accounts from retroactive activation fees</span>
          </label>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs border-t border-slate-100 pt-4">
            {(['worker', 'client', 'hybrid'] as const).map((acct) => (
              <div key={acct} className="p-3 rounded-md border border-slate-200 bg-slate-50 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold capitalize text-[#172B46]">{acct} Accounts</span>
                  <input
                    type="checkbox"
                    checked={activationCfg.accountTypeFees[acct].enabled}
                    onChange={(e) =>
                      setActivationCfg({
                        ...activationCfg,
                        accountTypeFees: {
                          ...activationCfg.accountTypeFees,
                          [acct]: { ...activationCfg.accountTypeFees[acct], enabled: e.target.checked },
                        },
                      })
                    }
                  />
                </div>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={activationCfg.accountTypeFees[acct].amount}
                  onChange={(e) =>
                    setActivationCfg({
                      ...activationCfg,
                      accountTypeFees: {
                        ...activationCfg.accountTypeFees,
                        [acct]: { ...activationCfg.accountTypeFees[acct], amount: Number(e.target.value) },
                      },
                    })
                  }
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded bg-white tabular-nums"
                  placeholder="Amount"
                />
              </div>
            ))}
          </div>

          <div className="border-t border-slate-100 pt-4 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <h4 className="font-semibold text-[#172B46]">Country-Specific Activation Overrides</h4>
              <div className="flex items-center gap-2">
                <select
                  value={newActCountryCode}
                  onChange={(e) => setNewActCountryCode(e.target.value)}
                  className="px-2 py-1 border border-slate-200 rounded bg-white"
                >
                  {DEFAULT_COUNTRIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() =>
                    setActivationCfg({
                      ...activationCfg,
                      countryOverrides: {
                        ...activationCfg.countryOverrides,
                        [newActCountryCode]: activationCfg.countryOverrides[newActCountryCode] || {
                          enabled: true,
                          amount: activationCfg.defaultAmount,
                          currency: activationCfg.defaultCurrency,
                        },
                      },
                    })
                  }
                  className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 rounded font-medium text-[#172B46]"
                >
                  + Add Country
                </button>
              </div>
            </div>
            {Object.entries(activationCfg.countryOverrides).map(([code, ov]) => (
              <div key={code} className="flex flex-wrap items-center gap-2 p-2.5 rounded border border-slate-200 bg-slate-50">
                <span className="font-mono font-semibold w-10">{code}</span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={ov.amount ?? 0}
                  onChange={(e) =>
                    setActivationCfg({
                      ...activationCfg,
                      countryOverrides: {
                        ...activationCfg.countryOverrides,
                        [code]: { ...ov, amount: Number(e.target.value) },
                      },
                    })
                  }
                  className="w-24 px-2 py-1 border border-slate-200 rounded bg-white"
                />
                <input
                  type="text"
                  value={ov.currency || 'KES'}
                  onChange={(e) =>
                    setActivationCfg({
                      ...activationCfg,
                      countryOverrides: {
                        ...activationCfg.countryOverrides,
                        [code]: { ...ov, currency: e.target.value.toUpperCase() },
                      },
                    })
                  }
                  className="w-16 px-2 py-1 border border-slate-200 rounded bg-white"
                />
                <button
                  type="button"
                  onClick={() => {
                    const next = { ...activationCfg.countryOverrides };
                    delete next[code];
                    setActivationCfg({ ...activationCfg, countryOverrides: next });
                  }}
                  className="ml-auto text-[#D34552] hover:underline"
                >
                  Remove
                </button>
              </div>
            ))}
          </div>

          <div className="flex flex-col sm:flex-row gap-3 pt-3 border-t border-slate-100">
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Required audit reason for this activation fee change..."
              className="flex-1 px-3 py-2 text-xs border border-slate-200 rounded-md"
            />
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-60"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? 'Saving...' : 'Save Activation Fee Settings'}
            </button>
          </div>
        </form>
      ) : null}

      {tab === 'history' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="p-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs">
              {(['all', 'withdrawal_fee', 'activation_fee', 'platform_fee'] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setHistoryFilter(cat)}
                  className={`px-2.5 py-1 rounded border ${
                    historyFilter === cat ? 'bg-[#E9F2FF] border-[#1265C8] text-[#1265C8] font-medium' : 'border-slate-200 text-[#546881]'
                  }`}
                >
                  {cat.replace(/_/g, ' ')}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={exportHistoryCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 rounded hover:bg-slate-50"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>
          {filteredHistory.length === 0 ? (
            <p className="p-6 text-xs text-[#75869D]">
              No real fee collection records match this filter yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Reference</th>
                    <th className="px-4 py-2.5 font-medium">Category</th>
                    <th className="px-4 py-2.5 font-medium">Account</th>
                    <th className="px-4 py-2.5 font-medium">Country</th>
                    <th className="px-4 py-2.5 font-medium text-right">Fee</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredHistory.map((h) => (
                    <tr key={h.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono text-[#172B46]">{h.reference}</td>
                      <td className="px-4 py-2.5 capitalize">{h.category.replace(/_/g, ' ')}</td>
                      <td className="px-4 py-2.5 text-[#546881]">{h.userEmail || h.userUid}</td>
                      <td className="px-4 py-2.5 font-mono">{h.countryCode}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold text-[#15966B]">
                        {money(h.feeAmount, h.currency)}
                      </td>
                      <td className="px-4 py-2.5 capitalize">{h.status}</td>
                      <td className="px-4 py-2.5 text-[#75869D] tabular-nums">
                        {h.createdAt ? new Date(h.createdAt).toLocaleString() : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {tab === 'reports' && report ? (
        <div className="space-y-4">
          <div className="flex justify-end gap-2 no-print">
            <button
              type="button"
              onClick={exportHistoryCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-md"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#102B50] rounded-md"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Report
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-[#75869D]">Total Collected Fees</p>
              <p className="mt-1 text-lg font-semibold font-mono text-[#172B46]">{money(report.totals.totalFeeRevenue, report.currency)}</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-[#75869D]">Withdrawal Fees</p>
              <p className="mt-1 text-lg font-semibold font-mono text-[#1265C8]">{money(report.totals.withdrawalFees, report.currency)}</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-[#75869D]">Activation Fees</p>
              <p className="mt-1 text-lg font-semibold font-mono text-[#15966B]">{money(report.totals.activationFees, report.currency)}</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-[#75869D]">Last 30 Days</p>
              <p className="mt-1 text-lg font-semibold font-mono text-[#172B46]">{money(report.byPeriod.last30Days, report.currency)}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2">
              <h4 className="text-xs font-semibold text-[#172B46]">Revenue by Country</h4>
              {report.byCountry.length === 0 ? (
                <p className="text-xs text-[#75869D]">No country revenue records yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs">
                  {report.byCountry.map((c) => (
                    <div key={c.countryCode} className="py-2 flex justify-between">
                      <span className="font-mono">{c.countryCode} ({c.count})</span>
                      <span className="font-mono font-semibold text-[#15966B]">{money(c.total, report.currency)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2">
              <h4 className="text-xs font-semibold text-[#172B46]">Monthly Fee Revenue</h4>
              {report.monthly.length === 0 ? (
                <p className="text-xs text-[#75869D]">No monthly fee revenue records yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs">
                  {report.monthly.map((m) => (
                    <div key={m.month} className="py-2 flex justify-between">
                      <span className="font-mono">{m.month} ({m.count})</span>
                      <span className="font-mono font-semibold text-[#172B46]">{money(m.total, report.currency)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
