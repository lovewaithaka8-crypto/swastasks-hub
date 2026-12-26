import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  Building2,
  CheckCircle2,
  Clock,
  CreditCard,
  Globe2,
  Landmark,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  ShieldCheck,
  Star,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  addClientPayoutMethod,
  apiFetch,
  cancelClientWithdrawalRequest,
  createClientWithdrawalRequest,
  deleteClientPayoutMethodApi,
  fetchClientFinanceOverview,
  previewClientWithdrawalFee,
  subscribeFilteredCollection,
  updateClientPayoutMethodApi,
  verifyClientPayoutMethodApi,
  type ClientFinanceOverviewResponse,
} from '../../services/firestoreService';
import { getSuggestedCountryBanks } from '../../config/payoutInstitutions';
import type {
  ClientPayoutMethodRecord,
  ClientWithdrawalRequest,
  InstitutionAvailabilityStatus,
  PayoutInstitutionRecord,
  WalletRecord,
} from '../../types/admin';
import { InstitutionLogo } from './InstitutionLogo';

export type ClientFinanceViewMode =
  | 'finance_overview'
  | 'wallet'
  | 'payout_methods'
  | 'withdraw'
  | 'withdrawal_history'
  | 'receipts';

interface ClientPayoutHubProps {
  mode: ClientFinanceViewMode;
  onNavigateTab: (tab: string) => void;
  platformFeePercent?: number;
}

function formatMoney(amount: number | undefined | null, currency = 'KES'): string {
  return `${currency} ${Number(amount || 0).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDateTime(val?: string): string {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return val;
  return d.toLocaleString('en-KE', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function availabilityLabel(status: InstitutionAvailabilityStatus): {
  text: string;
  className: string;
} {
  switch (status) {
    case 'available':
      return { text: 'Available', className: 'text-[#00875A] bg-emerald-50 border-emerald-200' };
    case 'not_connected':
      return { text: 'Not Connected', className: 'text-slate-600 bg-slate-100 border-slate-200' };
    case 'temporarily_unavailable':
      return { text: 'Temporarily Unavailable', className: 'text-amber-700 bg-amber-50 border-amber-200' };
    case 'verification_required':
      return { text: 'Verification Required', className: 'text-blue-700 bg-blue-50 border-blue-200' };
    case 'unsupported_in_country':
      return { text: 'Unsupported in Country', className: 'text-red-700 bg-red-50 border-red-200' };
  }
}

function withdrawalStatusStyle(status: string): { text: string; className: string } {
  switch (status) {
    case 'paid':
      return { text: 'Paid', className: 'text-[#00875A] bg-emerald-50 border-emerald-200' };
    case 'approved':
      return { text: 'Approved – Payment Processing', className: 'text-[#1265C8] bg-blue-50 border-blue-200' };
    case 'processing':
      return { text: 'Processing', className: 'text-indigo-700 bg-indigo-50 border-indigo-200' };
    case 'under_review':
      return { text: 'Under Verification', className: 'text-amber-700 bg-amber-50 border-amber-200' };
    case 'pending_verification':
    case 'pending':
      return { text: 'Pending verification', className: 'text-amber-700 bg-amber-50 border-amber-200' };
    case 'rejected':
    case 'failed':
      return {
        text: status === 'rejected' ? 'Rejected' : 'Failed',
        className: 'text-red-700 bg-red-50 border-red-200',
      };
    case 'cancelled':
      return { text: 'Cancelled', className: 'text-slate-600 bg-slate-100 border-slate-200' };
    default:
      return { text: status, className: 'text-slate-700 bg-slate-100 border-slate-200' };
  }
}

export const ClientPayoutHub: React.FC<ClientPayoutHubProps> = ({
  mode,
  onNavigateTab,
  platformFeePercent = 10,
}) => {
  const { firebaseUser } = useAuth();
  const uid = firebaseUser?.uid || '';
  const [countryCode, setCountryCode] = useState<string>('KE');
  const [hasInitializedCountry, setHasInitializedCountry] = useState(false);
  const [data, setData] = useState<ClientFinanceOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Add Payout Method modal form (used in Payout Methods tab)
  const [selectedInstitution, setSelectedInstitution] = useState<PayoutInstitutionRecord | null>(null);
  const [identifier, setIdentifier] = useState('');
  const [accountHolderName, setAccountHolderName] = useState('');
  const [bankName, setBankName] = useState('');
  const [bankCode, setBankCode] = useState('');
  const [branchCode, setBranchCode] = useState('');
  const [setAsDefault, setSetAsDefault] = useState(true);
  const [savingMethod, setSavingMethod] = useState(false);

  // Edit / Re-verification modal
  const [editingMethod, setEditingMethod] = useState<ClientPayoutMethodRecord | null>(null);
  const [editHolder, setEditHolder] = useState('');
  const [editIdentifier, setEditIdentifier] = useState('');
  const [editBankName, setEditBankName] = useState('');
  const [editBankCode, setEditBankCode] = useState('');
  const [editBranchCode, setEditBranchCode] = useState('');
  const [reverifyChecked, setReverifyChecked] = useState(false);

  // Withdraw Funds: Dynamic Institution Selection + Saved or New Destination + Review Step
  const [institutionFilter, setInstitutionFilter] = useState<'all' | 'mobile_money' | 'bank'>('all');
  const [withdrawInstitutionId, setWithdrawInstitutionId] = useState<string>('');
  const [destinationMode, setDestinationMode] = useState<'saved' | 'new'>('saved');
  const [selectedMethodId, setSelectedMethodId] = useState('');
  const [newDestHolder, setNewDestHolder] = useState('');
  const [newDestIdentifier, setNewDestIdentifier] = useState('');
  const [newDestBankName, setNewDestBankName] = useState('');
  const [newDestBankCode, setNewDestBankCode] = useState('');
  const [livePaystackBanks, setLivePaystackBanks] = useState<Array<{ name: string; code: string }>>([]);
  const [newDestBranchCode, setNewDestBranchCode] = useState('');
  const [saveNewDestAsDefault, setSaveNewDestAsDefault] = useState(true);
  const [grossAmountInput, setGrossAmountInput] = useState('');
  const [reviewStepOpen, setReviewStepOpen] = useState(false);
  const [feePreview, setFeePreview] = useState<{
    grossAmountKes: number;
    feeAmountKes: number;
    netAmountKes: number;
    totalWalletDeductionKes?: number;
    feeCollectionMethod?: 'add_to_deduction' | 'deduct_from_amount';
    feeEnabled?: boolean;
    minAmountKes: number;
    maxAmountKes: number;
    canSelectForWithdrawal: boolean;
    availabilityReason: string;
  } | null>(null);
  const [submittingWithdrawal, setSubmittingWithdrawal] = useState(false);
  const [submittedConfirmation, setSubmittedConfirmation] = useState<ClientWithdrawalRequest | null>(null);

  // Withdrawal detail timeline modal & receipt print modal
  const [activeWithdrawal, setActiveWithdrawal] = useState<ClientWithdrawalRequest | null>(null);
  const [activeReceipt, setActiveReceipt] = useState<ClientFinanceOverviewResponse['receipts'][number] | null>(null);
  const [historyFilter, setHistoryFilter] = useState('all');

  const loadData = useCallback(async (country?: string) => {
    setLoading(true);
    try {
      const res = await fetchClientFinanceOverview(country);
      setData(res);
      if (!hasInitializedCountry && res.countryCode) {
        setCountryCode(res.countryCode);
        setHasInitializedCountry(true);
      }
      if (res.payoutMethods.length > 0) {
        setSelectedMethodId((prev) => {
          if (prev && res.payoutMethods.some((m) => m.methodId === prev)) return prev;
          const def = res.payoutMethods.find((m) => m.isDefault) || res.payoutMethods[0];
          return def.methodId;
        });
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load financial workspace.',
      });
    } finally {
      setLoading(false);
    }
  }, [hasInitializedCountry]);

  useEffect(() => {
    void loadData(countryCode);
  }, [countryCode, loadData]);

  // Real-time Firestore synchronization for wallet balance, withdrawal status updates, and payout methods
  useEffect(() => {
    if (!uid) return;
    const unsubs = [
      subscribeFilteredCollection<WalletRecord>(
        'wallets',
        [{ field: 'ownerUid', op: '==', value: uid }],
        (rows) => {
          const w = rows[0];
          if (!w) return;
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  wallet: {
                    ...prev.wallet,
                    ...w,
                    availableBalanceKes: Number(w.availableBalanceKes ?? prev.wallet?.availableBalanceKes ?? 0),
                    reservedBalanceKes: Number(w.reservedBalanceKes ?? prev.wallet?.reservedBalanceKes ?? 0),
                    totalWithdrawnKes: Number(w.totalWithdrawnKes ?? prev.wallet?.totalWithdrawnKes ?? 0),
                    totalEarnedKes: Number(w.totalEarnedKes ?? prev.wallet?.totalEarnedKes ?? 0),
                  },
                }
              : prev
          );
        },
        () => undefined
      ),
      subscribeFilteredCollection<ClientWithdrawalRequest>(
        'client_withdrawal_requests',
        [{ field: 'clientUid', op: '==', value: uid }],
        (rows) => {
          const sorted = [...rows].sort((a, b) =>
            String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
          );
          setData((prev) => (prev ? { ...prev, withdrawals: sorted } : prev));
        },
        () => undefined
      ),
      subscribeFilteredCollection<ClientPayoutMethodRecord>(
        'client_payout_methods',
        [{ field: 'clientUid', op: '==', value: uid }],
        (rows) => {
          const sorted = [...rows].sort((a, b) =>
            String(b.updatedAt || b.createdAt || '').localeCompare(
              String(a.updatedAt || a.createdAt || '')
            )
          );
          setData((prev) => (prev ? { ...prev, payoutMethods: sorted } : prev));
        },
        () => undefined
      ),
    ];
    return () => {
      for (const u of unsubs) u();
    };
  }, [uid]);

  useEffect(() => {
    if (!selectedInstitution && !editingMethod && !activeWithdrawal && !activeReceipt) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedInstitution(null);
        setEditingMethod(null);
        setActiveWithdrawal(null);
        setActiveReceipt(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedInstitution, editingMethod, activeWithdrawal, activeReceipt]);

  const institutionMap = useMemo(() => {
    const map = new Map<string, PayoutInstitutionRecord>();
    for (const inst of data?.institutions || []) {
      map.set(inst.institutionId, inst);
    }
    return map;
  }, [data?.institutions]);

  const countryInstitutions = useMemo(() => {
    return (data?.institutions || []).filter(
      (i) => i.supportedCountries.includes(countryCode) && i.institutionId !== 'binance_payout'
    );
  }, [data?.institutions, countryCode]);

  const filteredCountryInstitutions = useMemo(() => {
    return countryInstitutions.filter((inst) => {
      if (institutionFilter === 'all') return true;
      if (institutionFilter === 'bank') return inst.category === 'bank' || inst.category === 'aggregator';
      return inst.category === institutionFilter;
    });
  }, [countryInstitutions, institutionFilter]);

  // Keep a valid active institution selected for the current country
  useEffect(() => {
    const activeOnes = countryInstitutions.filter((i) => i.canSelectForWithdrawal);
    if (
      withdrawInstitutionId &&
      countryInstitutions.some((i) => i.institutionId === withdrawInstitutionId && i.canSelectForWithdrawal)
    ) {
      return;
    }
    const defaultSavedMethod =
      (data?.payoutMethods || []).find(
        (m) =>
          m.countryCode === countryCode &&
          activeOnes.some((i) => i.institutionId === m.institutionId)
      ) || null;
    if (defaultSavedMethod) {
      setWithdrawInstitutionId(defaultSavedMethod.institutionId);
      setSelectedMethodId(defaultSavedMethod.methodId);
    } else if (activeOnes[0]) {
      setWithdrawInstitutionId(activeOnes[0].institutionId);
    } else {
      setWithdrawInstitutionId('');
    }
    setReviewStepOpen(false);
  }, [countryInstitutions, countryCode, data?.payoutMethods, withdrawInstitutionId]);

  const activeWithdrawInstitution = useMemo(
    () =>
      countryInstitutions.find((i) => i.institutionId === withdrawInstitutionId) || null,
    [countryInstitutions, withdrawInstitutionId]
  );

  const savedMethodsForInstitution = useMemo(
    () =>
      (data?.payoutMethods || []).filter(
        (m) =>
          m.institutionId === withdrawInstitutionId &&
          m.countryCode === countryCode &&
          m.status === 'active'
      ),
    [data?.payoutMethods, withdrawInstitutionId, countryCode]
  );

  useEffect(() => {
    if (savedMethodsForInstitution.length > 0) {
      setDestinationMode('saved');
      setSelectedMethodId((prev) =>
        savedMethodsForInstitution.some((m) => m.methodId === prev)
          ? prev
          : (savedMethodsForInstitution.find((m) => m.isDefault) || savedMethodsForInstitution[0])
              .methodId
      );
    } else {
      setDestinationMode('new');
      setSelectedMethodId('');
    }
    if (activeWithdrawInstitution?.requiresBankName) {
      setNewDestBankName(activeWithdrawInstitution.name);
    } else {
      setNewDestBankName('');
    }
    setReviewStepOpen(false);
  }, [withdrawInstitutionId, savedMethodsForInstitution, activeWithdrawInstitution]);

  const selectedMethod = useMemo(
    () => data?.payoutMethods.find((m) => m.methodId === selectedMethodId) || null,
    [data, selectedMethodId]
  );

  const channelUnavailableReason = useMemo(() => {
    if (feePreview && !feePreview.canSelectForWithdrawal) {
      return feePreview.availabilityReason || 'This payout channel is currently unavailable.';
    }
    if (activeWithdrawInstitution && !activeWithdrawInstitution.canSelectForWithdrawal) {
      return activeWithdrawInstitution.availabilityReason;
    }
    return null;
  }, [feePreview, activeWithdrawInstitution]);

  useEffect(() => {
    const gross = Number(grossAmountInput);
    const targetInstId = activeWithdrawInstitution?.institutionId || selectedMethod?.institutionId;
    if (!targetInstId || !Number.isFinite(gross) || gross <= 0) {
      setFeePreview(null);
      return;
    }
    const timer = setTimeout(() => {
      void previewClientWithdrawalFee({
        institutionId: targetInstId,
        countryCode,
        grossAmountKes: gross,
      })
        .then(setFeePreview)
        .catch(() => setFeePreview(null));
    }, 200);
    return () => clearTimeout(timer);
  }, [activeWithdrawInstitution?.institutionId, selectedMethod?.institutionId, countryCode, grossAmountInput]);

  const handleSaveNewMethod = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedInstitution) return;
    setSavingMethod(true);
    setFeedback(null);
    try {
      const res = await addClientPayoutMethod({
        countryCode,
        institutionId: selectedInstitution.institutionId,
        identifier: identifier.trim(),
        accountHolderName: accountHolderName.trim(),
        bankName: bankName.trim() || undefined,
        bankCode: bankCode.trim() || undefined,
        branchCode: branchCode.trim() || undefined,
        setAsDefault,
      });
      setFeedback({
        type: 'ok',
        text: `${res.payoutMethod.institutionName} (${res.payoutMethod.maskedIdentifier}) saved.`,
      });
      setSelectedInstitution(null);
      setIdentifier('');
      setAccountHolderName('');
      setBankName('');
      setBankCode('');
      setBranchCode('');
      await loadData(countryCode);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save payout method.',
      });
    } finally {
      setSavingMethod(false);
    }
  };

  const handleSubmitEditMethod = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingMethod) return;
    setSavingMethod(true);
    setFeedback(null);
    try {
      await updateClientPayoutMethodApi(editingMethod.methodId, {
        accountHolderName: editHolder.trim(),
        identifier: editIdentifier.trim() || undefined,
        bankName: editBankName.trim() || undefined,
        bankCode: editBankCode.trim() || undefined,
        branchCode: editBranchCode.trim() || undefined,
        reverificationConfirmed: reverifyChecked,
      });
      setFeedback({
        type: 'ok',
        text: `Updated ${editingMethod.institutionName} payout destination.`,
      });
      setEditingMethod(null);
      setReverifyChecked(false);
      await loadData(countryCode);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update payout method.',
      });
    } finally {
      setSavingMethod(false);
    }
  };

  const handleProceedToReview = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!activeWithdrawInstitution || !activeWithdrawInstitution.canSelectForWithdrawal) {
      setFeedback({ type: 'err', text: 'Select an enabled financial institution for your country.' });
      return;
    }
    if (destinationMode === 'saved') {
      if (!selectedMethod) {
        setFeedback({ type: 'err', text: 'Select a saved payout destination or enter new account details.' });
        return;
      }
    } else {
      if (!newDestHolder.trim() || newDestHolder.trim().length < 2) {
        setFeedback({ type: 'err', text: 'Enter the official account holder full name.' });
        return;
      }
      const cleanId = newDestIdentifier.replace(/\s+/g, '').trim();
      if (!cleanId) {
        setFeedback({
          type: 'err',
          text: activeWithdrawInstitution.requiresPhone
            ? 'Enter your mobile money phone number.'
            : 'Enter your bank account number.',
        });
        return;
      }
      if (activeWithdrawInstitution.identifierPattern) {
        try {
          const rx = new RegExp(activeWithdrawInstitution.identifierPattern);
          if (!rx.test(cleanId)) {
            setFeedback({
              type: 'err',
              text: `Invalid format for ${activeWithdrawInstitution.name}. Example: ${activeWithdrawInstitution.identifierExample}`,
            });
            return;
          }
        } catch {
          // fallback validated server-side
        }
      }
      if (activeWithdrawInstitution.requiresBankName && !newDestBankName.trim()) {
        setFeedback({ type: 'err', text: 'Enter the bank name.' });
        return;
      }
      if (activeWithdrawInstitution.requiresBankCode && !newDestBankCode.trim()) {
        setFeedback({ type: 'err', text: 'Enter the bank code / BIC.' });
        return;
      }
    }

    const gross = Number(grossAmountInput);
    const minLimit = Math.max(settings?.minWithdrawalKes || 100, activeWithdrawInstitution.minAmountKes);
    const maxLimit = Math.min(settings?.maxWithdrawalKes || 500000, activeWithdrawInstitution.maxAmountKes);
    const availBal = Number(wallet?.availableBalanceKes || 0);
    if (!Number.isFinite(gross) || gross <= 0) {
      setFeedback({ type: 'err', text: 'Enter a valid withdrawal amount.' });
      return;
    }
    if (gross < minLimit) {
      setFeedback({
        type: 'err',
        text: `Minimum withdrawal for ${activeWithdrawInstitution.name} is ${formatMoney(minLimit)}.`,
      });
      return;
    }
    if (gross > maxLimit) {
      setFeedback({
        type: 'err',
        text: `Maximum single withdrawal for ${activeWithdrawInstitution.name} is ${formatMoney(maxLimit)}.`,
      });
      return;
    }
    if (gross > availBal) {
      setFeedback({
        type: 'err',
        text: `Insufficient available balance (${formatMoney(availBal)}).`,
      });
      return;
    }
    setReviewStepOpen(true);
  };

  const handleConfirmSubmitWithdrawal = async () => {
    if (!activeWithdrawInstitution) return;
    const gross = Number(grossAmountInput);
    if (!Number.isFinite(gross) || gross <= 0) return;
    setSubmittingWithdrawal(true);
    setFeedback(null);
    try {
      let payoutMethodId = selectedMethodId;
      if (destinationMode === 'new' || !payoutMethodId) {
        const created = await addClientPayoutMethod({
          countryCode,
          institutionId: activeWithdrawInstitution.institutionId,
          identifier: newDestIdentifier.trim(),
          accountHolderName: newDestHolder.trim(),
          bankName: newDestBankName.trim() || activeWithdrawInstitution.name,
          bankCode: newDestBankCode.trim() || undefined,
          branchCode: newDestBranchCode.trim() || undefined,
          setAsDefault: saveNewDestAsDefault,
        });
        payoutMethodId = created.payoutMethod.methodId;
      }

      const idempotencyKey = `cwd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const res = await createClientWithdrawalRequest({
        payoutMethodId,
        grossAmountKes: gross,
        idempotencyKey,
      });
      const refLabel = res.withdrawal.withdrawalReference || res.withdrawal.withdrawalId;
      setSubmittedConfirmation(res.withdrawal);
      setFeedback({
        type: 'ok',
        text: `Withdrawal request ${refLabel} submitted (${formatMoney(res.withdrawal.grossAmountKes)} reserved; net payout ${formatMoney(res.withdrawal.netAmountKes)}). Administrative verification within 2 hours.`,
      });
      setGrossAmountInput('');
      setNewDestIdentifier('');
      setNewDestHolder('');
      setNewDestBankCode('');
      setNewDestBranchCode('');
      setFeePreview(null);
      setReviewStepOpen(false);
      await loadData(countryCode);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to submit withdrawal request.',
      });
    } finally {
      setSubmittingWithdrawal(false);
    }
  };

  const handleCancelWithdrawal = async (withdrawalId: string) => {
    setFeedback(null);
    try {
      const res = await cancelClientWithdrawalRequest(withdrawalId);
      const refLabel = res.withdrawal.withdrawalReference || withdrawalId;
      setFeedback({
        type: 'ok',
        text: `Withdrawal ${refLabel} cancelled and reserved funds restored to your available wallet.`,
      });
      setSubmittedConfirmation((prev) => (prev?.withdrawalId === withdrawalId ? null : prev));
      setActiveWithdrawal(null);
      await loadData(countryCode);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to cancel withdrawal.',
      });
    }
  };

  const wallet = data?.wallet;
  const settings = data?.settings;
  const institutions = data?.institutions || [];
  const payoutMethods = data?.payoutMethods || [];
  const withdrawals = data?.withdrawals || [];
  const ledger = data?.ledger || [];
  const receipts = data?.receipts || [];
  useEffect(() => {
    if (countryCode !== 'KE') {
      setLivePaystackBanks([]);
      return;
    }
    let cancelled = false;
    apiFetch<{ institutions?: Array<{ name: string; code: string }> }>(
      '/api/v1/payments/paystack/banks?country=kenya&type=bank'
    )
      .then((res) => {
        if (!cancelled && Array.isArray(res.institutions) && res.institutions.length > 0) {
          setLivePaystackBanks(
            res.institutions.map((i) => ({ name: i.name, code: i.code }))
          );
        }
      })
      .catch(() => {
        if (!cancelled) setLivePaystackBanks([]);
      });
    return () => {
      cancelled = true;
    };
  }, [countryCode]);

  const suggestedBanks =
    countryCode === 'KE' && livePaystackBanks.length > 0
      ? livePaystackBanks
      : getSuggestedCountryBanks(countryCode);

  const countryOptions = useMemo(() => {
    const base = data?.countries || [
      { code: 'KE', name: 'Kenya', currency: 'KES' },
      { code: 'UG', name: 'Uganda', currency: 'UGX' },
      { code: 'TZ', name: 'Tanzania', currency: 'TZS' },
      { code: 'RW', name: 'Rwanda', currency: 'RWF' },
      { code: 'NG', name: 'Nigeria', currency: 'NGN' },
    ];
    const seen = new Set<string>(base.map((c) => c.code));
    const extras: Array<{ code: string; name: string; currency: string }> = [];
    for (const inst of institutions) {
      for (const c of inst.supportedCountries) {
        if (!seen.has(c) && c !== 'GLOBAL') {
          seen.add(c);
          extras.push({ code: c, name: c, currency: inst.defaultCurrency || 'KES' });
        }
      }
    }
    return [...base, ...extras];
  }, [data?.countries, institutions]);

  const withdrawalStats = useMemo(() => {
    const pendingItems = withdrawals.filter((w) =>
      ['pending', 'pending_verification', 'under_review', 'approved', 'processing'].includes(w.status)
    );
    const completedItems = withdrawals.filter((w) => w.status === 'paid');
    const rejectedItems = withdrawals.filter((w) => w.status === 'rejected' || w.status === 'failed');
    return {
      pendingCount: pendingItems.length,
      pendingTotalKes: pendingItems.reduce((s, w) => s + Number(w.grossAmountKes || 0), 0),
      completedCount: completedItems.length,
      completedTotalKes: completedItems.reduce((s, w) => s + Number(w.netAmountKes || 0), 0),
      rejectedCount: rejectedItems.length,
      rejectedTotalKes: rejectedItems.reduce((s, w) => s + Number(w.grossAmountKes || 0), 0),
    };
  }, [withdrawals]);

  const filteredWithdrawals = useMemo(() => {
    if (historyFilter === 'all') return withdrawals;
    if (historyFilter === 'pending_verification') {
      return withdrawals.filter((w) => w.status === 'pending_verification' || w.status === 'pending');
    }
    return withdrawals.filter((w) => w.status === historyFilter);
  }, [withdrawals, historyFilter]);

  return (
    <div className="space-y-6">
      {/* Sub-navigation Bar + Global Country Selector */}
      <div className="bg-white border border-[#e1e8f2] rounded-[13px] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'finance_overview', label: 'Financial Overview' },
              { id: 'wallet', label: 'My Wallet' },
              { id: 'payout_methods', label: 'Payout Methods' },
              { id: 'withdraw', label: 'Withdraw Funds' },
              { id: 'withdrawal_history', label: 'Withdrawal History' },
              { id: 'payments', label: 'Transactions' },
              { id: 'receipts', label: 'Payment Receipts' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigateTab(item.id)}
              className={`px-3 py-1.5 rounded-lg text-[12.5px] font-semibold transition-colors cursor-pointer ${
                mode === item.id
                  ? 'bg-[#1265C8] text-white'
                  : 'bg-[#f3f6fa] text-[#172B46] hover:bg-[#e9f2ff]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <Globe2 className="w-4 h-4 text-[#5b6d85]" />
          <select
            aria-label="Select Country"
            value={countryCode}
            onChange={(e) => setCountryCode(e.target.value)}
            className="px-3 py-1.5 text-[12.5px] font-semibold border border-[#d6e0ee] rounded-lg bg-white text-[#172B46]"
          >
            {countryOptions.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name} ({c.currency})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void loadData(countryCode)}
            className="p-2 rounded-lg border border-[#d6e0ee] text-[#42556f] hover:bg-[#f3f6fa] cursor-pointer"
            title="Refresh Finance Data"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {settings?.withdrawalsPaused ? (
        <div className="bg-amber-50 border border-amber-300 text-amber-900 rounded-[12px] p-4 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-amber-700" />
          <div>
            <p className="text-[13.5px] font-semibold">Client Withdrawals Temporarily Paused</p>
            <p className="text-[12.5px] mt-0.5">
              {settings.emergencyPauseReason ||
                'Finance Administration has temporarily paused outbound client withdrawals. Your available and reserved balances remain fully intact.'}
            </p>
          </div>
        </div>
      ) : null}

      {feedback ? (
        <div
          className={`p-3.5 rounded-[10px] border text-[13px] flex items-center justify-between gap-2 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-[#00875A]'
              : 'bg-red-50 border-red-200 text-[#D34552]'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      ) : null}

      {/* WALLET SUMMARY METRICS (Shown in overview and wallet) */}
      {(mode === 'finance_overview' || mode === 'wallet') ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-[#e1e8f2] rounded-[13px] p-5">
            <p className="text-[12px] font-medium text-[#5b6d85]">Available Balance</p>
            <p className="mt-1.5 text-[22px] font-bold text-[#00875A] tabular-nums">
              {formatMoney(wallet?.availableBalanceKes)}
            </p>
            <p className="mt-1 text-[11.5px] text-[#75869D]">Ready for project funding or withdrawal</p>
          </div>
          <div className="bg-white border border-[#e1e8f2] rounded-[13px] p-5">
            <p className="text-[12px] font-medium text-[#5b6d85]">Reserved for Withdrawals</p>
            <p className="mt-1.5 text-[22px] font-bold text-[#1265C8] tabular-nums">
              {formatMoney(wallet?.reservedBalanceKes)}
            </p>
            <p className="mt-1 text-[11.5px] text-[#75869D]">Locked during review &amp; payout execution</p>
          </div>
          <div className="bg-white border border-[#e1e8f2] rounded-[13px] p-5">
            <p className="text-[12px] font-medium text-[#5b6d85]">Pending Project Escrow</p>
            <p className="mt-1.5 text-[22px] font-bold text-[#d99527] tabular-nums">
              {formatMoney(wallet?.pendingEscrowKes)}
            </p>
            <p className="mt-1 text-[11.5px] text-[#75869D]">Held against active contracts</p>
          </div>
          <div className="bg-white border border-[#e1e8f2] rounded-[13px] p-5">
            <p className="text-[12px] font-medium text-[#5b6d85]">Total Paid Out</p>
            <p className="mt-1.5 text-[22px] font-bold text-[#102b50] tabular-nums">
              {formatMoney(wallet?.totalWithdrawnKes)}
            </p>
            <p className="mt-1 text-[11.5px] text-[#75869D]">Platform fee: {platformFeePercent}%</p>
          </div>
        </div>
      ) : null}

      {/* WITHDRAW FUNDS DEDICATED METRICS */}
      {mode === 'withdraw' ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-[#e1e8f2] rounded-[13px] p-5">
            <p className="text-[12px] font-medium text-[#5b6d85]">Available Withdrawal Balance</p>
            <p className="mt-1.5 text-[22px] font-bold text-[#00875A] tabular-nums">
              {formatMoney(wallet?.availableBalanceKes)}
            </p>
            <p className="mt-1 text-[11.5px] text-[#75869D]">
              Reserved: {formatMoney(wallet?.reservedBalanceKes)}
            </p>
          </div>
          <div className="bg-white border border-[#e1e8f2] rounded-[13px] p-5">
            <p className="text-[12px] font-medium text-[#5b6d85]">Pending Withdrawal Requests</p>
            <p className="mt-1.5 text-[22px] font-bold text-[#d99527] tabular-nums">
              {withdrawalStats.pendingCount} · {formatMoney(withdrawalStats.pendingTotalKes)}
            </p>
            <p className="mt-1 text-[11.5px] text-[#75869D]">Pending, under review, or processing</p>
          </div>
          <div className="bg-white border border-[#e1e8f2] rounded-[13px] p-5">
            <p className="text-[12px] font-medium text-[#5b6d85]">Completed Withdrawals</p>
            <p className="mt-1.5 text-[22px] font-bold text-[#1265C8] tabular-nums">
              {withdrawalStats.completedCount} · {formatMoney(withdrawalStats.completedTotalKes)}
            </p>
            <p className="mt-1 text-[11.5px] text-[#75869D]">Confirmed &amp; settled payouts</p>
          </div>
          <div className="bg-white border border-[#e1e8f2] rounded-[13px] p-5">
            <p className="text-[12px] font-medium text-[#5b6d85]">Rejected / Failed Requests</p>
            <p className="mt-1.5 text-[22px] font-bold text-[#D34552] tabular-nums">
              {withdrawalStats.rejectedCount} · {formatMoney(withdrawalStats.rejectedTotalKes)}
            </p>
            <p className="mt-1 text-[11.5px] text-[#75869D]">Rejected funds return to available balance</p>
          </div>
        </div>
      ) : null}

      {/* MODE: FINANCIAL OVERVIEW */}
      {mode === 'finance_overview' ? (
        <div className="grid lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-white border border-[#e1e8f2] rounded-[13px] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-[15px] font-bold text-[#102b50]">Recent Client Withdrawals</h3>
                <p className="text-[12.5px] text-[#5b6d85]">Real-time payout queue &amp; lifecycle status.</p>
              </div>
              <button
                type="button"
                onClick={() => onNavigateTab('withdraw')}
                className="px-4 py-2 bg-[#1265C8] text-white rounded-lg text-[12.5px] font-semibold hover:bg-[#0e52a5] cursor-pointer"
              >
                Withdraw Funds
              </button>
            </div>
            {withdrawals.length === 0 ? (
              <div className="py-10 text-center text-[13px] text-[#5b6d85] border border-dashed border-[#d6e0ee] rounded-xl">
                No client withdrawal requests yet. Add a payout method to get started.
              </div>
            ) : (
              <div className="divide-y divide-[#e1e8f2]">
                {withdrawals.slice(0, 5).map((w) => {
                  const st = withdrawalStatusStyle(w.status);
                  const instMeta = institutionMap.get(w.institutionId);
                  return (
                    <div key={w.withdrawalId} className="py-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <InstitutionLogo
                          institutionId={w.institutionId}
                          logoUrl={instMeta?.logoUrl}
                          name={w.institutionName}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <p className="text-[13px] font-semibold text-[#172B46] truncate">
                            {w.withdrawalReference || w.withdrawalId} · {w.institutionName} · {w.destinationMasked}
                          </p>
                          <p className="text-[11.5px] text-[#75869D]">{formatDateTime(w.createdAt)}</p>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-[13px] font-bold text-[#102b50] tabular-nums">
                          {formatMoney(w.grossAmountKes)}
                        </p>
                        <span className={`inline-block mt-0.5 px-2 py-0.5 text-[11px] font-semibold border rounded ${st.className}`}>
                          {st.text}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="bg-white border border-[#e1e8f2] rounded-[13px] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-bold text-[#102b50]">Saved Payout Methods</h3>
              <button
                type="button"
                onClick={() => onNavigateTab('payout_methods')}
                className="text-[12px] font-semibold text-[#1265C8] hover:underline cursor-pointer"
              >
                Manage
              </button>
            </div>
            {payoutMethods.length === 0 ? (
              <div className="p-4 rounded-xl bg-[#f9fbfe] border border-[#e1e8f2] text-[12.5px] text-[#5b6d85]">
                No saved payout methods. Click Manage to link M-Pesa, Airtel Money, MTN MoMo, or your bank account.
              </div>
            ) : (
              <div className="space-y-2.5">
                {payoutMethods.slice(0, 4).map((m) => (
                  <div
                    key={m.methodId}
                    className="p-3 rounded-xl border border-[#e1e8f2] flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <InstitutionLogo
                        institutionId={m.institutionId}
                        logoUrl={institutionMap.get(m.institutionId)?.logoUrl}
                        name={m.institutionName}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <p className="text-[12.5px] font-semibold text-[#172B46] truncate">{m.institutionName}</p>
                        <p className="text-[11.5px] font-mono text-[#5b6d85]">{m.maskedIdentifier}</p>
                      </div>
                    </div>
                    {m.isDefault ? (
                      <span className="text-[10.5px] font-semibold text-[#1265C8] bg-blue-50 px-2 py-0.5 rounded border border-blue-200">
                        Default
                      </span>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
            <div className="pt-2 border-t border-[#e1e8f2] text-[12px] text-[#5b6d85] space-y-1">
              <p>Min Withdrawal: <strong className="text-[#172B46]">{formatMoney(settings?.minWithdrawalKes || 500)}</strong></p>
              <p>Max Single Payout: <strong className="text-[#172B46]">{formatMoney(settings?.maxWithdrawalKes || 500000)}</strong></p>
            </div>
          </div>
        </div>
      ) : null}

      {/* MODE: MY WALLET */}
      {mode === 'wallet' ? (
        <div className="bg-white border border-[#e1e8f2] rounded-[13px] overflow-hidden">
          <div className="p-5 border-b border-[#e1e8f2] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-[15px] font-bold text-[#102b50] flex items-center gap-2">
                <Wallet className="w-4 h-4 text-[#1265C8]" />
                <span>Client Wallet Ledger</span>
              </h3>
              <p className="text-[12.5px] text-[#5b6d85]">
                Every balance reservation, release, and settled payout is immutably recorded.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('withdraw')}
              className="px-4 py-2 bg-[#1265C8] text-white rounded-lg text-[12.5px] font-semibold hover:bg-[#0e52a5] cursor-pointer"
            >
              Request Withdrawal
            </button>
          </div>
          {ledger.length === 0 ? (
            <p className="p-10 text-center text-[13px] text-[#5b6d85]">
              No wallet ledger entries recorded yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[12.5px]">
                <thead className="bg-[#f9fbfe] border-b border-[#e1e8f2] text-[#5b6d85]">
                  <tr>
                    <th className="px-4 py-3 font-medium">Date</th>
                    <th className="px-4 py-3 font-medium">Entry Type</th>
                    <th className="px-4 py-3 font-medium">Description</th>
                    <th className="px-4 py-3 font-medium text-right">Amount</th>
                    <th className="px-4 py-3 font-medium text-right">Avail. After</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e1e8f2]">
                  {ledger.map((item) => (
                    <tr key={item.entryId} className="hover:bg-[#f9fbfe]">
                      <td className="px-4 py-3 text-[#42556f] whitespace-nowrap">{formatDateTime(item.createdAt)}</td>
                      <td className="px-4 py-3 font-semibold text-[#172B46] capitalize">
                        {item.entryType.replace(/_/g, ' ')}
                      </td>
                      <td className="px-4 py-3 text-[#42556f]">{item.description}</td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-[#102b50] tabular-nums">
                        {formatMoney(item.grossAmountKes, item.currency)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-[#00875A] tabular-nums">
                        {formatMoney(item.balanceAfterKes, item.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {/* MODE: PAYOUT METHODS */}
      {mode === 'payout_methods' ? (
        <div className="space-y-6">
          {/* Saved Payout Methods */}
          <div className="bg-white border border-[#e1e8f2] rounded-[13px] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-[15px] font-bold text-[#102b50]">Saved Payout Destinations</h3>
                <p className="text-[12.5px] text-[#5b6d85]">
                  Sensitive account identifiers are encrypted on the server and masked in all displays.
                </p>
              </div>
            </div>

            {payoutMethods.length === 0 ? (
              <div className="p-6 text-center border border-dashed border-[#d6e0ee] rounded-xl text-[13px] text-[#5b6d85]">
                No payout methods saved yet. Choose an institution from the country catalog below to add one.
              </div>
            ) : (
              <div className="grid md:grid-cols-2 gap-4">
                {payoutMethods.map((m) => (
                  <div
                    key={m.methodId}
                    className="border border-[#e1e8f2] rounded-xl p-4 flex flex-col justify-between gap-3 bg-[#fcfdff]"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <InstitutionLogo
                          institutionId={m.institutionId}
                          logoUrl={institutionMap.get(m.institutionId)?.logoUrl}
                          name={m.institutionName}
                          size="md"
                        />
                        <div>
                          <p className="text-[13.5px] font-bold text-[#102b50]">{m.institutionName}</p>
                          <p className="text-[12px] text-[#5b6d85]">
                            {m.accountHolderName} · <span className="font-mono font-semibold text-[#172B46]">{m.maskedIdentifier}</span>
                          </p>
                          <p className="text-[11px] text-[#75869D] mt-0.5">
                            Country: {m.countryCode} · Currency: {m.currency}
                            {m.bankCode ? ` · Code: ${m.bankCode}` : ''}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        {m.isDefault ? (
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-blue-50 text-[#1265C8] border border-blue-200">
                            Default
                          </span>
                        ) : null}
                        <span
                          className={`text-[11px] font-semibold px-2 py-0.5 rounded border capitalize ${
                            m.verificationStatus === 'verified'
                              ? 'text-[#00875A] bg-emerald-50 border-emerald-200'
                              : m.verificationStatus === 'failed'
                              ? 'text-red-700 bg-red-50 border-red-200'
                              : 'text-amber-700 bg-amber-50 border-amber-200'
                          }`}
                        >
                          {m.verificationStatus}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#e1e8f2]">
                      <div className="flex flex-wrap items-center gap-2">
                        {!m.isDefault ? (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await updateClientPayoutMethodApi(m.methodId, { setAsDefault: true });
                                await loadData(countryCode);
                              } catch (err) {
                                setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to set default.' });
                              }
                            }}
                            className="px-2.5 py-1 text-[11.5px] font-semibold rounded border border-[#d6e0ee] text-[#172B46] hover:bg-[#f3f6fa] flex items-center gap-1 cursor-pointer"
                          >
                            <Star className="w-3 h-3" /> Set Default
                          </button>
                        ) : null}
                        {m.verificationStatus !== 'verified' ? (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const res = await verifyClientPayoutMethodApi(m.methodId);
                                setFeedback({
                                  type: res.payoutMethod.verificationStatus === 'verified' ? 'ok' : 'err',
                                  text: res.payoutMethod.verificationNote || 'Verification completed.',
                                });
                                await loadData(countryCode);
                              } catch (err) {
                                setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Verification error.' });
                              }
                            }}
                            className="px-2.5 py-1 text-[11.5px] font-semibold rounded border border-blue-200 bg-blue-50 text-[#1265C8] hover:bg-blue-100 flex items-center gap-1 cursor-pointer"
                          >
                            <ShieldCheck className="w-3 h-3" /> Verify Destination
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => {
                            setEditingMethod(m);
                            setEditHolder(m.accountHolderName);
                            setEditIdentifier('');
                            setEditBankName(m.bankName || '');
                            setEditBankCode(m.bankCode || '');
                            setEditBranchCode(m.branchCode || '');
                            setReverifyChecked(false);
                          }}
                          className="px-2.5 py-1 text-[11.5px] font-semibold rounded border border-[#d6e0ee] text-[#42556f] hover:bg-[#f3f6fa] cursor-pointer"
                        >
                          Edit
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await deleteClientPayoutMethodApi(m.methodId);
                            setFeedback({ type: 'ok', text: `Removed ${m.institutionName} (${m.maskedIdentifier}).` });
                            await loadData(countryCode);
                          } catch (err) {
                            setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Cannot delete method.' });
                          }
                        }}
                        className="p-1.5 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                        title="Remove payout method"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Country Institution Catalog */}
          <div className="bg-white border border-[#e1e8f2] rounded-[13px] p-5 space-y-4">
            <div>
              <h3 className="text-[15px] font-bold text-[#102b50]">
                Supported Payout Institutions ({countryCode})
              </h3>
              <p className="text-[12.5px] text-[#5b6d85]">
                Only connected and verified payment rails are selectable for real withdrawals.
              </p>
            </div>
            <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
              {institutions.map((inst) => {
                const badge = availabilityLabel(inst.availabilityStatus);
                return (
                  <div
                    key={inst.institutionId}
                    className={`border rounded-xl p-4 flex flex-col justify-between gap-3 ${
                      inst.availabilityStatus === 'available'
                        ? 'border-[#d6e0ee] bg-white'
                        : 'border-[#e1e8f2] bg-[#f9fbfe] opacity-85'
                    }`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <InstitutionLogo
                            institutionId={inst.institutionId}
                            logoUrl={inst.logoUrl}
                            name={inst.name}
                            size="md"
                          />
                          <div>
                            <p className="text-[13.5px] font-bold text-[#102b50]">{inst.name}</p>
                            <p className="text-[11px] text-[#75869D]">
                              {inst.defaultCurrency} · {inst.category.replace('_', ' ')}
                            </p>
                          </div>
                        </div>
                        <span className={`px-2 py-0.5 text-[10.5px] font-semibold rounded border shrink-0 ${badge.className}`}>
                          {badge.text}
                        </span>
                      </div>
                      <p className="text-[12px] text-[#42556f]">{inst.description}</p>
                      <p className="text-[11.5px] text-[#5b6d85]">
                        Fee: <strong>{inst.feePercent}% + KES {inst.fixedFeeKes}</strong> · Min KES {inst.minAmountKes.toLocaleString()}
                      </p>
                      {inst.availabilityStatus !== 'available' ? (
                        <p className="text-[11.5px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
                          {inst.availabilityReason}
                        </p>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      disabled={!inst.canSaveMethod}
                      onClick={() => {
                        setSelectedInstitution(inst);
                        setBankName(inst.requiresBankName ? inst.name : '');
                      }}
                      className={`w-full py-2 rounded-lg text-[12.5px] font-semibold flex items-center justify-center gap-1.5 ${
                        inst.canSaveMethod
                          ? 'bg-[#102b50] text-white hover:bg-[#163a6b] cursor-pointer'
                          : 'bg-slate-200 text-slate-500 cursor-not-allowed'
                      }`}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {inst.canSaveMethod ? 'Add Payout Method' : badge.text}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}

      {/* MODE: WITHDRAW FUNDS */}
      {mode === 'withdraw' ? (
        <div className="space-y-6">
          {/* Dynamic Country Financial Institution Selection Grid */}
          <div className="bg-white border border-[#e1e8f2] rounded-[13px] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-[15.5px] font-bold text-[#102b50] flex items-center gap-2">
                  <Landmark className="w-4 h-4 text-[#1265C8]" />
                  <span>Select Financial Institution ({countryCode})</span>
                </h3>
                <p className="text-[12.5px] text-[#5b6d85]">
                  Choose any enabled mobile money or bank partner in your country. Disabled channels cannot be selected for new withdrawals.
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                {(['all', 'mobile_money', 'bank'] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setInstitutionFilter(cat)}
                    className={`px-3 py-1 rounded-lg text-[12px] font-semibold cursor-pointer ${
                      institutionFilter === cat
                        ? 'bg-[#102b50] text-white'
                        : 'bg-[#f3f6fa] text-[#42556f] hover:bg-[#e1e8f2]'
                    }`}
                  >
                    {cat === 'all' ? 'All Institutions' : cat === 'mobile_money' ? 'Mobile Money' : 'Bank Transfers'}
                  </button>
                ))}
              </div>
            </div>

            {filteredCountryInstitutions.length === 0 ? (
              <div className="p-6 text-center border border-dashed border-[#d6e0ee] rounded-xl text-[13px] text-[#5b6d85]">
                No financial institutions configured for {countryCode} in this category.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {filteredCountryInstitutions.map((inst) => {
                  const isSelected = withdrawInstitutionId === inst.institutionId;
                  const selectable = inst.canSelectForWithdrawal;
                  const badge = availabilityLabel(inst.availabilityStatus);
                  return (
                    <button
                      key={inst.institutionId}
                      type="button"
                      disabled={!selectable}
                      onClick={() => setWithdrawInstitutionId(inst.institutionId)}
                      className={`text-left rounded-xl border p-4 transition-all flex flex-col justify-between gap-3 ${
                        !selectable
                          ? 'bg-slate-50 border-slate-200 opacity-60 cursor-not-allowed'
                          : isSelected
                            ? 'bg-[#f0f7ff] border-[#1265C8] ring-2 ring-[#1265C8]/25 cursor-pointer'
                            : 'bg-white border-[#dce5f2] hover:border-[#1265C8]/60 hover:bg-[#fcfdff] cursor-pointer'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="flex items-center gap-3 min-w-0">
                          <InstitutionLogo
                            institutionId={inst.institutionId}
                            logoUrl={inst.logoUrl}
                            name={inst.name}
                            size="lg"
                          />
                          <div className="min-w-0">
                            <p className="text-[13.5px] font-bold text-[#102b50] truncate">{inst.name}</p>
                            <p className="text-[11px] text-[#5b6d85]">
                              {inst.category === 'mobile_money' ? 'Mobile Money' : 'Commercial Bank'} · {inst.defaultCurrency}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`px-2 py-0.5 text-[10.5px] font-semibold border rounded shrink-0 ${badge.className}`}
                        >
                          {selectable ? (isSelected ? 'Selected' : 'Available') : 'Disabled'}
                        </span>
                      </div>

                      <div className="space-y-1 text-[11.5px] text-[#42556f]">
                        <p>
                          Limits: <strong>{formatMoney(inst.minAmountKes)}</strong> –{' '}
                          <strong>{formatMoney(inst.maxAmountKes)}</strong>
                        </p>
                        <p>
                          Fee: <strong>{inst.feePercent}% + KES {inst.fixedFeeKes}</strong> · {inst.processingEta}
                        </p>
                        {inst.supportedPaymentMethods && inst.supportedPaymentMethods.length > 0 ? (
                          <p className="text-[11px] text-[#5b6d85] truncate">
                            Methods: {inst.supportedPaymentMethods.join(', ')}
                          </p>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* SUBMISSION CONFIRMATION SCREEN */}
          {submittedConfirmation ? (
            <div className="bg-white border-2 border-[#00875A] rounded-[13px] p-5 sm:p-6 space-y-5 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#e1e8f2] pb-4">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-full bg-emerald-100 text-[#00875A] flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                  <div>
                    <span className="inline-block px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider rounded bg-emerald-50 text-[#00875A] border border-emerald-200">
                      Received
                    </span>
                    <h3 className="mt-1 text-[18px] font-bold text-[#102b50]">
                      Withdrawal request submitted
                    </h3>
                    <p className="text-[12.5px] text-[#5b6d85] mt-0.5">
                      Your requested amount has been safely reserved while Finance Control completes administrative verification.
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-[11px] uppercase tracking-wider text-[#5b6d85]">Amount</p>
                  <p className="text-[20px] font-bold text-[#102b50] font-mono tabular-nums">
                    {formatMoney(submittedConfirmation.grossAmountKes, submittedConfirmation.currency)}
                  </p>
                  <p className="text-[11.5px] text-[#00875A] font-medium">
                    Net payout: {formatMoney(submittedConfirmation.netAmountKes, submittedConfirmation.currency)}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 bg-[#f9fbfe] border border-[#e1e8f2] rounded-xl p-4 text-[13px]">
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-[#5b6d85]">Reference</p>
                  <p className="font-mono font-bold text-[#102b50]">
                    {submittedConfirmation.withdrawalReference || submittedConfirmation.withdrawalId}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-[#5b6d85]">Institution</p>
                  <p className="font-semibold text-[#172B46]">{submittedConfirmation.institutionName}</p>
                </div>
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-[#5b6d85]">Account holder</p>
                  <p className="font-semibold text-[#172B46]">{submittedConfirmation.accountHolderName}</p>
                </div>
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-[#5b6d85]">Destination</p>
                  <p className="font-mono font-semibold text-[#172B46]">{submittedConfirmation.destinationMasked}</p>
                </div>
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-[#5b6d85]">Status</p>
                  <p className="font-semibold text-amber-700">Pending verification</p>
                </div>
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-[#5b6d85]">Review period</p>
                  <p className="font-semibold text-[#1265C8]">Within 2 hours</p>
                </div>
              </div>

              <div className="bg-blue-50/60 border border-blue-200 rounded-xl p-4 space-y-2 text-[12.5px] text-[#172B46]">
                <p className="font-bold text-[#102b50] flex items-center gap-1.5">
                  <Clock className="w-4 h-4 text-[#1265C8]" />
                  <span>What happens next?</span>
                </p>
                <ol className="list-decimal list-inside space-y-1 text-[#42556f]">
                  <li>
                    A confirmation email with your reference (
                    <span className="font-mono font-semibold">
                      {submittedConfirmation.withdrawalReference || submittedConfirmation.withdrawalId}
                    </span>
                    ) has been sent to your registered email address.
                  </li>
                  <li>
                    Our Finance Team verifies your account details and eligibility within <strong>2 hours</strong>. Money is never released before administrative approval.
                  </li>
                  <li>
                    Once approved, you will receive an email letting you know payment processing has begun, followed by a final confirmation and receipt once funds are paid.
                  </li>
                </ol>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setSubmittedConfirmation(null)}
                  className="px-4 py-2 border border-[#d6e0ee] rounded-lg text-[13px] font-semibold text-[#172B46] hover:bg-[#f3f6fa] cursor-pointer"
                >
                  New Withdrawal Request
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSubmittedConfirmation(null);
                    onNavigateTab('withdrawal_history');
                  }}
                  className="px-4 py-2 bg-[#1265C8] text-white rounded-lg text-[13px] font-semibold hover:bg-[#0e52a5] cursor-pointer"
                >
                  View Withdrawal History
                </button>
              </div>
            </div>
          ) : null}

          <div className="grid lg:grid-cols-3 gap-6">
            {!reviewStepOpen ? (
              <form
                onSubmit={handleProceedToReview}
                className="lg:col-span-2 bg-white border border-[#e1e8f2] rounded-[13px] p-5 sm:p-6 space-y-5"
              >
                <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#e1e8f2]">
                  <div className="flex items-center gap-3 min-w-0">
                    {activeWithdrawInstitution ? (
                      <InstitutionLogo
                        institutionId={activeWithdrawInstitution.institutionId}
                        logoUrl={activeWithdrawInstitution.logoUrl}
                        name={activeWithdrawInstitution.name}
                        size="md"
                      />
                    ) : (
                      <ArrowDownToLine className="w-5 h-5 text-[#1265C8]" />
                    )}
                    <div className="min-w-0">
                      <h3 className="text-[15.5px] font-bold text-[#102b50] truncate">
                        {activeWithdrawInstitution
                          ? `Withdraw via ${activeWithdrawInstitution.name}`
                          : 'Select an Available Institution Above'}
                      </h3>
                      <p className="text-[12px] text-[#5b6d85]">
                        {activeWithdrawInstitution?.description ||
                          'Select a country financial institution to enter your payout destination and amount.'}
                      </p>
                    </div>
                  </div>
                </div>

                {!activeWithdrawInstitution ? (
                  <div className="p-5 bg-amber-50 border border-amber-200 rounded-xl text-[13px] text-amber-900">
                    No active withdrawal institution selected for {countryCode}. Pick an enabled institution above or switch countries.
                  </div>
                ) : (
                  <>
                    {/* Destination Mode Selector (Saved vs New) */}
                    {savedMethodsForInstitution.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => setDestinationMode('saved')}
                          className={`px-3.5 py-2 rounded-lg text-[12.5px] font-semibold border cursor-pointer ${
                            destinationMode === 'saved'
                              ? 'bg-[#1265C8] text-white border-[#1265C8]'
                              : 'bg-white text-[#172B46] border-[#d6e0ee] hover:bg-[#f3f6fa]'
                          }`}
                        >
                          Use Saved Destination ({savedMethodsForInstitution.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setDestinationMode('new')}
                          className={`px-3.5 py-2 rounded-lg text-[12.5px] font-semibold border cursor-pointer ${
                            destinationMode === 'new'
                              ? 'bg-[#1265C8] text-white border-[#1265C8]'
                              : 'bg-white text-[#172B46] border-[#d6e0ee] hover:bg-[#f3f6fa]'
                          }`}
                        >
                          Enter New Account / Mobile Number
                        </button>
                      </div>
                    ) : null}

                    {destinationMode === 'saved' && savedMethodsForInstitution.length > 0 ? (
                      <div>
                        <label className="block text-[12.5px] font-semibold text-[#172B46] mb-1.5">
                          Saved {activeWithdrawInstitution.shortName} Destination
                        </label>
                        <select
                          value={selectedMethodId}
                          onChange={(e) => setSelectedMethodId(e.target.value)}
                          className="w-full px-3.5 py-2.5 border border-[#d6e0ee] rounded-lg text-[13px] text-[#172B46] bg-white"
                        >
                          {savedMethodsForInstitution.map((m) => (
                            <option key={m.methodId} value={m.methodId}>
                              {m.accountHolderName} — {m.maskedIdentifier}{' '}
                              {m.bankCode ? `(Code: ${m.bankCode})` : ''}{' '}
                              {m.isDefault ? '· Default' : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <div className="space-y-4 bg-[#f9fbfe] border border-[#e1e8f2] rounded-xl p-4">
                        <p className="text-[12px] font-bold uppercase tracking-wider text-[#102b50]">
                          {activeWithdrawInstitution.requiresPhone
                            ? 'Mobile Money Recipient Details'
                            : 'Bank Account Recipient Details'}
                        </p>

                        <div>
                          <label className="block text-[12px] font-semibold text-[#172B46] mb-1">
                            Account Holder Full Name *
                          </label>
                          <input
                            type="text"
                            value={newDestHolder}
                            onChange={(e) => setNewDestHolder(e.target.value)}
                            placeholder="Official registered name on account"
                            className="w-full px-3.5 py-2 border border-[#d6e0ee] rounded-lg text-[13px] bg-white"
                            required
                          />
                        </div>

                        {activeWithdrawInstitution.requiresBankName ? (
                          <div className="grid sm:grid-cols-2 gap-3">
                            <div>
                              <label className="block text-[12px] font-semibold text-[#172B46] mb-1">
                                Bank Name *
                              </label>
                              <input
                                type="text"
                                value={newDestBankName}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setNewDestBankName(val);
                                  const matched = suggestedBanks.find(
                                    (b) => b.name.toLowerCase() === val.toLowerCase()
                                  );
                                  if (matched) setNewDestBankCode(matched.code);
                                }}
                                list="withdraw-bank-suggestions"
                                placeholder="Select or enter bank name"
                                className="w-full px-3.5 py-2 border border-[#d6e0ee] rounded-lg text-[13px] bg-white"
                                required
                              />
                              <datalist id="withdraw-bank-suggestions">
                                {suggestedBanks.map((b) => (
                                  <option key={b.code} value={b.name} />
                                ))}
                              </datalist>
                            </div>
                            <div>
                              <label className="block text-[12px] font-semibold text-[#172B46] mb-1">
                                Bank Code / SWIFT {activeWithdrawInstitution.requiresBankCode ? '*' : ''}
                              </label>
                              <input
                                type="text"
                                value={newDestBankCode}
                                onChange={(e) => setNewDestBankCode(e.target.value)}
                                placeholder="e.g. 068 or 001"
                                className="w-full px-3.5 py-2 border border-[#d6e0ee] rounded-lg text-[13px] bg-white"
                                required={activeWithdrawInstitution.requiresBankCode}
                              />
                            </div>
                          </div>
                        ) : null}

                        {activeWithdrawInstitution.requiresBranchCode ? (
                          <div>
                            <label className="block text-[12px] font-semibold text-[#172B46] mb-1">
                              Branch Code (Optional / Recommended)
                            </label>
                            <input
                              type="text"
                              value={newDestBranchCode}
                              onChange={(e) => setNewDestBranchCode(e.target.value)}
                              placeholder="Branch code (e.g. 001)"
                              className="w-full px-3.5 py-2 border border-[#d6e0ee] rounded-lg text-[13px] bg-white"
                            />
                          </div>
                        ) : null}

                        <div>
                          <label className="block text-[12px] font-semibold text-[#172B46] mb-1">
                            {activeWithdrawInstitution.requiresPhone
                              ? `${activeWithdrawInstitution.shortName} Mobile Number *`
                              : 'Bank Account Number *'}
                          </label>
                          <input
                            type="text"
                            value={newDestIdentifier}
                            onChange={(e) => setNewDestIdentifier(e.target.value)}
                            placeholder={activeWithdrawInstitution.identifierExample}
                            className="w-full px-3.5 py-2 border border-[#d6e0ee] rounded-lg text-[13px] font-mono bg-white"
                            required
                          />
                          <p className="mt-1 text-[11.5px] text-[#5b6d85]">
                            {activeWithdrawInstitution.accountHint}
                          </p>
                        </div>

                        <label className="flex items-center gap-2 text-[12px] text-[#172B46]">
                          <input
                            type="checkbox"
                            checked={saveNewDestAsDefault}
                            onChange={(e) => setSaveNewDestAsDefault(e.target.checked)}
                          />
                          <span>Save this encrypted destination as my default for future payouts</span>
                        </label>
                      </div>
                    )}

                    {/* Withdrawal Amount */}
                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label className="block text-[12.5px] font-semibold text-[#172B46]">
                          Withdrawal Amount (KES)
                        </label>
                        <div className="flex items-center gap-1.5">
                          {[0.25, 0.5, 1].map((ratio) => (
                            <button
                              key={ratio}
                              type="button"
                              onClick={() => {
                                const avail = Number(wallet?.availableBalanceKes || 0);
                                const maxCap = Math.min(
                                  avail,
                                  settings?.maxWithdrawalKes || 500000,
                                  activeWithdrawInstitution.maxAmountKes
                                );
                                const target = Math.floor(maxCap * ratio * 100) / 100;
                                if (target > 0) setGrossAmountInput(String(target));
                              }}
                              className="px-2 py-0.5 text-[11px] font-semibold rounded border border-[#d6e0ee] text-[#1265C8] hover:bg-[#e9f2ff] cursor-pointer"
                            >
                              {ratio === 1 ? 'Max' : `${ratio * 100}%`}
                            </button>
                          ))}
                        </div>
                      </div>
                      <input
                        type="number"
                        min={Math.max(settings?.minWithdrawalKes || 100, activeWithdrawInstitution.minAmountKes)}
                        max={wallet?.availableBalanceKes || 10000000}
                        step="0.01"
                        value={grossAmountInput}
                        onChange={(e) => setGrossAmountInput(e.target.value)}
                        placeholder={`Available: ${formatMoney(wallet?.availableBalanceKes)}`}
                        className="w-full px-3.5 py-2.5 border border-[#d6e0ee] rounded-lg text-[14px] font-mono text-[#102b50]"
                        required
                      />
                      <div className="mt-1.5 flex flex-wrap justify-between text-[11.5px] text-[#5b6d85]">
                        <span>
                          Min: {formatMoney(feePreview?.minAmountKes || Math.max(settings?.minWithdrawalKes || 100, activeWithdrawInstitution.minAmountKes))}
                        </span>
                        <span>
                          Max: {formatMoney(Math.min(settings?.maxWithdrawalKes || 500000, activeWithdrawInstitution.maxAmountKes))}
                        </span>
                      </div>
                    </div>

                    {feePreview ? (
                      <div className="bg-[#f9fbfe] border border-[#d6e0ee] rounded-xl p-4 space-y-2 text-[13px]">
                        <div className="flex justify-between">
                          <span className="text-[#5b6d85]">Requested Withdrawal Amount</span>
                          <span className="font-mono font-semibold text-[#102b50] tabular-nums">
                            {formatMoney(feePreview.grossAmountKes)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#5b6d85]">
                            Withdrawal Fee{' '}
                            {feePreview.feeAmountKes > 0 && feePreview.feeCollectionMethod === 'add_to_deduction'
                              ? '(Added on top)'
                              : feePreview.feeAmountKes > 0
                              ? '(Deducted from amount)'
                              : '(Disabled)'}
                          </span>
                          <span className="font-mono text-[#D34552] tabular-nums">
                            {feePreview.feeAmountKes > 0
                              ? feePreview.feeCollectionMethod === 'add_to_deduction'
                                ? `+ ${formatMoney(feePreview.feeAmountKes)}`
                                : `- ${formatMoney(feePreview.feeAmountKes)}`
                              : formatMoney(0)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#5b6d85]">Total Deducted from Wallet</span>
                          <span className="font-mono font-semibold text-[#102b50] tabular-nums">
                            {formatMoney(feePreview.totalWalletDeductionKes ?? feePreview.grossAmountKes)}
                          </span>
                        </div>
                        <div className="pt-2 border-t border-[#e1e8f2] flex justify-between text-[14px]">
                          <span className="font-bold text-[#102b50]">Estimated Net Payout</span>
                          <span className="font-mono font-bold text-[#00875A] tabular-nums">
                            {formatMoney(feePreview.netAmountKes)}
                          </span>
                        </div>
                      </div>
                    ) : null}

                    {channelUnavailableReason ? (
                      <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-[12px] text-amber-900">
                        <strong>Channel Notice:</strong> {channelUnavailableReason}
                      </div>
                    ) : null}

                    <button
                      type="submit"
                      disabled={
                        Boolean(settings?.withdrawalsPaused) ||
                        Boolean(channelUnavailableReason)
                      }
                      className="w-full py-2.5 bg-[#1265C8] text-white rounded-lg text-[13.5px] font-semibold hover:bg-[#0e52a5] disabled:bg-slate-300 disabled:text-slate-600 disabled:cursor-not-allowed cursor-pointer"
                    >
                      Review Withdrawal Details
                    </button>
                  </>
                )}
              </form>
            ) : (
              <div className="lg:col-span-2 bg-white border-2 border-[#1265C8] rounded-[13px] p-5 sm:p-6 space-y-5 shadow-sm">
                <div className="flex items-center justify-between border-b border-[#e1e8f2] pb-3">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#1265C8]">
                      Final Confirmation
                    </p>
                    <h3 className="text-[16px] font-bold text-[#102b50]">
                      Review Your Withdrawal Request
                    </h3>
                  </div>
                  {activeWithdrawInstitution ? (
                    <InstitutionLogo
                      institutionId={activeWithdrawInstitution.institutionId}
                      logoUrl={activeWithdrawInstitution.logoUrl}
                      name={activeWithdrawInstitution.name}
                      size="md"
                    />
                  ) : null}
                </div>

                <div className="grid sm:grid-cols-2 gap-3 text-[13px] bg-[#f9fbfe] border border-[#e1e8f2] rounded-xl p-4">
                  <div>
                    <p className="text-[11px] uppercase tracking-wider text-[#5b6d85]">Institution</p>
                    <p className="font-bold text-[#102b50]">{activeWithdrawInstitution?.name}</p>
                  </div>
                  <div>
                    <p className="text-[11px] uppercase tracking-wider text-[#5b6d85]">Country &amp; Currency</p>
                    <p className="font-semibold text-[#172B46]">
                      {countryCode} ({activeWithdrawInstitution?.defaultCurrency})
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] uppercase tracking-wider text-[#5b6d85]">Account Holder</p>
                    <p className="font-semibold text-[#172B46]">
                      {destinationMode === 'saved' ? selectedMethod?.accountHolderName : newDestHolder}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] uppercase tracking-wider text-[#5b6d85]">
                      {activeWithdrawInstitution?.requiresPhone ? 'Mobile Number' : 'Account Number'}
                    </p>
                    <p className="font-mono font-semibold text-[#172B46]">
                      {destinationMode === 'saved' ? selectedMethod?.maskedIdentifier : newDestIdentifier}
                    </p>
                  </div>
                  {activeWithdrawInstitution?.requiresBankName ? (
                    <div>
                      <p className="text-[11px] uppercase tracking-wider text-[#5b6d85]">Bank / Code</p>
                      <p className="font-semibold text-[#172B46]">
                        {destinationMode === 'saved'
                          ? `${selectedMethod?.bankName || ''} ${selectedMethod?.bankCode || ''}`
                          : `${newDestBankName} (${newDestBankCode}${newDestBranchCode ? ` / ${newDestBranchCode}` : ''})`}
                      </p>
                    </div>
                  ) : null}
                  <div>
                    <p className="text-[11px] uppercase tracking-wider text-[#5b6d85]">Processing ETA</p>
                    <p className="text-[#42556f]">{activeWithdrawInstitution?.processingEta}</p>
                  </div>
                </div>

                <div className="bg-emerald-50/60 border border-emerald-200 rounded-xl p-4 space-y-2 text-[13px]">
                  <div className="flex justify-between">
                    <span className="text-[#42556f]">Requested Amount</span>
                    <span className="font-mono font-semibold text-[#102b50]">
                      {formatMoney(feePreview?.grossAmountKes ?? Number(grossAmountInput))}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#42556f]">
                      Withdrawal Fee{' '}
                      {(feePreview?.feeAmountKes ?? 0) > 0 && feePreview?.feeCollectionMethod === 'add_to_deduction'
                        ? '(Charged in addition)'
                        : (feePreview?.feeAmountKes ?? 0) > 0
                        ? '(Deducted from payout)'
                        : '(None)'}
                    </span>
                    <span className="font-mono text-[#D34552]">
                      {(feePreview?.feeAmountKes ?? 0) > 0
                        ? feePreview?.feeCollectionMethod === 'add_to_deduction'
                          ? `+ ${formatMoney(feePreview?.feeAmountKes ?? 0)}`
                          : `- ${formatMoney(feePreview?.feeAmountKes ?? 0)}`
                        : formatMoney(0)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#42556f]">Total Wallet Deduction</span>
                    <span className="font-mono font-semibold text-[#102b50]">
                      {formatMoney(feePreview?.totalWalletDeductionKes ?? feePreview?.grossAmountKes ?? Number(grossAmountInput))}
                    </span>
                  </div>
                  <div className="flex justify-between text-[15px] font-bold text-[#00875A] pt-2 border-t border-emerald-200">
                    <span>Estimated Net Payout</span>
                    <span className="font-mono">
                      {formatMoney(feePreview?.netAmountKes ?? Number(grossAmountInput))}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    disabled={submittingWithdrawal}
                    onClick={() => setReviewStepOpen(false)}
                    className="px-4 py-2.5 rounded-lg border border-[#d6e0ee] text-[13px] font-semibold text-[#42556f] hover:bg-[#f3f6fa] cursor-pointer"
                  >
                    Back to Edit
                  </button>
                  <button
                    type="button"
                    disabled={submittingWithdrawal}
                    onClick={() => void handleConfirmSubmitWithdrawal()}
                    className="flex-1 py-2.5 bg-[#00875A] text-white rounded-lg text-[13.5px] font-semibold hover:bg-[#006c48] disabled:bg-slate-300 cursor-pointer"
                  >
                    {submittingWithdrawal
                      ? 'Encrypting & Submitting Request...'
                      : 'Confirm & Submit Withdrawal'}
                  </button>
                </div>
              </div>
            )}

            <div className="bg-white border border-[#e1e8f2] rounded-[13px] p-5 space-y-4">
              <h4 className="text-[14px] font-bold text-[#102b50]">Payout Security &amp; Governance</h4>
              <ul className="space-y-2.5 text-[12.5px] text-[#42556f]">
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-[#00875A] shrink-0 mt-0.5" />
                  <span>Requested gross amount is immediately reserved so wallet funds cannot be double-spent.</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-[#00875A] shrink-0 mt-0.5" />
                  <span>All payout destination numbers are encrypted server-side and masked across reports.</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-[#00875A] shrink-0 mt-0.5" />
                  <span>All withdrawal requests undergo mandatory 2-hour administrative verification before any payout is authorized.</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-[#00875A] shrink-0 mt-0.5" />
                  <span>If Finance declines or you cancel while Pending verification, reserved funds immediately return to Available Balance.</span>
                </li>
                <li className="flex items-start gap-2">
                  <Lock className="w-4 h-4 text-[#1265C8] shrink-0 mt-0.5" />
                  <span>Requests mark Paid only after confirmed gateway or Finance settlement verification.</span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      ) : null}

      {/* MODE: WITHDRAWAL HISTORY (Shown on both 'withdraw' and 'withdrawal_history') */}
      {(mode === 'withdrawal_history' || mode === 'withdraw') ? (
        <div className="bg-white border border-[#e1e8f2] rounded-[13px] overflow-hidden">
          <div className="p-5 border-b border-[#e1e8f2] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-[15px] font-bold text-[#102b50]">Client Withdrawal History</h3>
              <p className="text-[12.5px] text-[#5b6d85]">Track 2-hour verification, approval, gateway execution, and settlement timelines.</p>
            </div>
            <select
              value={historyFilter}
              onChange={(e) => setHistoryFilter(e.target.value)}
              className="px-3 py-1.5 text-[12.5px] border border-[#d6e0ee] rounded-lg bg-white text-[#172B46]"
            >
              <option value="all">All Statuses</option>
              <option value="pending_verification">Pending verification</option>
              <option value="under_review">Under verification</option>
              <option value="approved">Approved – Payment Processing</option>
              <option value="processing">Processing</option>
              <option value="paid">Paid</option>
              <option value="rejected">Rejected</option>
              <option value="failed">Failed</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>
          {filteredWithdrawals.length === 0 ? (
            <p className="p-10 text-center text-[13px] text-[#5b6d85]">No matching client withdrawals found.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[12.5px]">
                <thead className="bg-[#f9fbfe] border-b border-[#e1e8f2] text-[#5b6d85]">
                  <tr>
                    <th className="px-4 py-3 font-medium">Reference / Date</th>
                    <th className="px-4 py-3 font-medium">Institution</th>
                    <th className="px-4 py-3 font-medium">Destination</th>
                    <th className="px-4 py-3 font-medium text-right">Gross</th>
                    <th className="px-4 py-3 font-medium text-right">Fee</th>
                    <th className="px-4 py-3 font-medium text-right">Net Payout</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e1e8f2]">
                  {filteredWithdrawals.map((w) => {
                    const st = withdrawalStatusStyle(w.status);
                    const instMeta = institutionMap.get(w.institutionId);
                    return (
                      <tr key={w.withdrawalId} className="hover:bg-[#f9fbfe]">
                        <td className="px-4 py-3 whitespace-nowrap">
                          <p className="font-mono font-semibold text-[#102b50]">
                            {w.withdrawalReference || w.withdrawalId}
                          </p>
                          <p className="text-[11px] text-[#75869D]">{formatDateTime(w.createdAt)}</p>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <InstitutionLogo
                              institutionId={w.institutionId}
                              logoUrl={instMeta?.logoUrl}
                              name={w.institutionName}
                              size="sm"
                            />
                            <span className="font-semibold text-[#172B46]">{w.institutionName}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono text-[#42556f]">{w.destinationMasked}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-[#102b50]">
                          {formatMoney(w.grossAmountKes)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-[#75869D]">
                          {formatMoney(w.feeAmountKes)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-[#00875A]">
                          {formatMoney(w.netAmountKes)}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`px-2 py-0.5 text-[11px] font-semibold border rounded ${st.className}`}>
                            {st.text}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right space-x-2">
                          <button
                            type="button"
                            onClick={() => setActiveWithdrawal(w)}
                            className="text-[#1265C8] font-semibold hover:underline cursor-pointer"
                          >
                            Timeline
                          </button>
                          {['pending', 'pending_verification'].includes(w.status) ? (
                            <button
                              type="button"
                              onClick={() => void handleCancelWithdrawal(w.withdrawalId)}
                              className="text-red-600 font-semibold hover:underline cursor-pointer"
                            >
                              Cancel
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {/* MODE: PAYMENT RECEIPTS */}
      {mode === 'receipts' ? (
        <div className="bg-white border border-[#e1e8f2] rounded-[13px] overflow-hidden">
          <div className="p-5 border-b border-[#e1e8f2]">
            <h3 className="text-[15px] font-bold text-[#102b50]">Completed Payout Receipts</h3>
            <p className="text-[12.5px] text-[#5b6d85]">
              Official receipts issued automatically once outbound transfers are confirmed as Paid.
            </p>
          </div>
          {receipts.length === 0 ? (
            <p className="p-10 text-center text-[13px] text-[#5b6d85]">
              No completed payout receipts issued yet.
            </p>
          ) : (
            <div className="divide-y divide-[#e1e8f2]">
              {receipts.map((r) => (
                <div key={r.receiptNumber} className="p-4 flex flex-wrap items-center justify-between gap-3 hover:bg-[#f9fbfe]">
                  <div>
                    <p className="text-[13.5px] font-bold text-[#102b50]">
                      {r.receiptNumber} · {r.institutionName}
                    </p>
                    <p className="text-[12px] text-[#5b6d85]">
                      Destination: <span className="font-mono">{r.destinationMasked}</span> · Provider Ref: <span className="font-mono">{r.providerReference || r.withdrawalId}</span>
                    </p>
                    <p className="text-[11.5px] text-[#75869D]">Settled: {formatDateTime(r.paidAt)}</p>
                  </div>
                  <div className="flex items-center gap-4">
                    <div className="text-right">
                      <p className="text-[14px] font-bold text-[#00875A] tabular-nums">{formatMoney(r.netAmountKes)}</p>
                      <p className="text-[11px] text-[#75869D]">Fee: {formatMoney(r.feeAmountKes)}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveReceipt(r)}
                      className="px-3 py-1.5 border border-[#d6e0ee] rounded-lg text-[12px] font-semibold text-[#172B46] hover:bg-[#f3f6fa] flex items-center gap-1.5 cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" /> View Receipt
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {/* ADD PAYOUT METHOD MODAL */}
      {selectedInstitution ? (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveNewMethod}
            className="bg-white rounded-2xl border border-[#d6e0ee] max-w-lg w-full p-5 sm:p-6 space-y-4 shadow-xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <InstitutionLogo
                  institutionId={selectedInstitution.institutionId}
                  logoUrl={selectedInstitution.logoUrl}
                  name={selectedInstitution.name}
                  size="md"
                />
                <div>
                  <h4 className="text-[15px] font-bold text-[#102b50]">Add {selectedInstitution.name}</h4>
                  <p className="text-[12px] text-[#5b6d85]">
                    {countryCode} · Currency {selectedInstitution.defaultCurrency}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedInstitution(null)}
                className="p-1.5 text-[#5b6d85] hover:text-[#102b50] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div>
              <label className="block text-[12px] font-semibold text-[#172B46] mb-1">
                Account Holder Full Name
              </label>
              <input
                type="text"
                value={accountHolderName}
                onChange={(e) => setAccountHolderName(e.target.value)}
                placeholder="Official registered name"
                className="w-full px-3 py-2 border border-[#d6e0ee] rounded-lg text-[13px]"
                required
              />
            </div>

            {selectedInstitution.requiresBankName ? (
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] font-semibold text-[#172B46] mb-1">
                    Bank Name
                  </label>
                  <input
                    type="text"
                    value={bankName}
                    onChange={(e) => {
                      const val = e.target.value;
                      setBankName(val);
                      const matched = suggestedBanks.find((b) => b.name.toLowerCase() === val.toLowerCase());
                      if (matched) setBankCode(matched.code);
                    }}
                    list="country-bank-suggestions"
                    placeholder="Select or enter bank name"
                    className="w-full px-3 py-2 border border-[#d6e0ee] rounded-lg text-[13px]"
                    required
                  />
                  <datalist id="country-bank-suggestions">
                    {suggestedBanks.map((b) => (
                      <option key={b.code} value={b.name} />
                    ))}
                  </datalist>
                </div>
                <div>
                  <label className="block text-[12px] font-semibold text-[#172B46] mb-1">
                    Bank Code / BIC
                  </label>
                  <input
                    type="text"
                    value={bankCode}
                    onChange={(e) => setBankCode(e.target.value)}
                    placeholder="e.g. 068 or 058"
                    className="w-full px-3 py-2 border border-[#d6e0ee] rounded-lg text-[13px]"
                    required={selectedInstitution.requiresBankCode}
                  />
                </div>
              </div>
            ) : null}

            {selectedInstitution.requiresBranchCode ? (
              <div>
                <label className="block text-[12px] font-semibold text-[#172B46] mb-1">
                  Branch Code (Optional / Recommended)
                </label>
                <input
                  type="text"
                  value={branchCode}
                  onChange={(e) => setBranchCode(e.target.value)}
                  placeholder="Branch code"
                  className="w-full px-3 py-2 border border-[#d6e0ee] rounded-lg text-[13px]"
                />
              </div>
            ) : null}

            <div>
              <label className="block text-[12px] font-semibold text-[#172B46] mb-1">
                {selectedInstitution.requiresPhone ? 'Mobile Money Number' : 'Bank Account Number'}
              </label>
              <input
                type="text"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder={selectedInstitution.identifierExample}
                className="w-full px-3 py-2 border border-[#d6e0ee] rounded-lg text-[13px] font-mono"
                required
              />
              <p className="mt-1 text-[11.5px] text-[#5b6d85]">{selectedInstitution.accountHint}</p>
            </div>

            <label className="flex items-center gap-2 text-[12.5px] text-[#172B46]">
              <input
                type="checkbox"
                checked={setAsDefault}
                onChange={(e) => setSetAsDefault(e.target.checked)}
              />
              <span>Set as my default payout destination</span>
            </label>

            <div className="flex justify-end gap-2 pt-2 border-t border-[#e1e8f2]">
              <button
                type="button"
                onClick={() => setSelectedInstitution(null)}
                className="px-4 py-2 text-[12.5px] font-semibold text-[#42556f] bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingMethod}
                className="px-4 py-2 text-[12.5px] font-semibold text-white bg-[#1265C8] rounded-lg hover:bg-[#0e52a5] cursor-pointer"
              >
                {savingMethod ? 'Saving & Encrypting...' : 'Save Payout Method'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* EDIT + RE-VERIFICATION MODAL */}
      {editingMethod ? (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSubmitEditMethod}
            className="bg-white rounded-2xl border border-[#d6e0ee] max-w-lg w-full p-5 sm:p-6 space-y-4 shadow-xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h4 className="text-[15px] font-bold text-[#102b50]">
                Edit {editingMethod.institutionName}
              </h4>
              <button type="button" onClick={() => setEditingMethod(null)} className="cursor-pointer">
                <X className="w-5 h-5 text-[#5b6d85]" />
              </button>
            </div>

            <div>
              <label className="block text-[12px] font-semibold text-[#172B46] mb-1">
                Account Holder Name
              </label>
              <input
                type="text"
                value={editHolder}
                onChange={(e) => setEditHolder(e.target.value)}
                className="w-full px-3 py-2 border border-[#d6e0ee] rounded-lg text-[13px]"
                required
              />
            </div>

            <div>
              <label className="block text-[12px] font-semibold text-[#172B46] mb-1">
                New Account / Mobile Number (Leave blank to keep {editingMethod.maskedIdentifier})
              </label>
              <input
                type="text"
                value={editIdentifier}
                onChange={(e) => setEditIdentifier(e.target.value)}
                placeholder={editingMethod.maskedIdentifier}
                className="w-full px-3 py-2 border border-[#d6e0ee] rounded-lg text-[13px] font-mono"
              />
            </div>

            {editingMethod.category === 'bank' ? (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] font-semibold text-[#172B46] mb-1">Bank Code</label>
                  <input
                    type="text"
                    value={editBankCode}
                    onChange={(e) => setEditBankCode(e.target.value)}
                    className="w-full px-3 py-2 border border-[#d6e0ee] rounded-lg text-[13px]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-semibold text-[#172B46] mb-1">Branch Code</label>
                  <input
                    type="text"
                    value={editBranchCode}
                    onChange={(e) => setEditBranchCode(e.target.value)}
                    className="w-full px-3 py-2 border border-[#d6e0ee] rounded-lg text-[13px]"
                  />
                </div>
              </div>
            ) : null}

            {editingMethod.verificationStatus === 'verified' ? (
              <label className="flex items-start gap-2 p-3 rounded-lg bg-amber-50 border border-amber-200 text-[12px] text-amber-900">
                <input
                  type="checkbox"
                  checked={reverifyChecked}
                  onChange={(e) => setReverifyChecked(e.target.checked)}
                  className="mt-0.5"
                  required
                />
                <span>
                  I confirm I am intentionally modifying a previously verified payout destination and authorize resetting its verification status.
                </span>
              </label>
            ) : null}

            <div className="flex justify-end gap-2 pt-2 border-t border-[#e1e8f2]">
              <button
                type="button"
                onClick={() => setEditingMethod(null)}
                className="px-4 py-2 text-[12.5px] font-semibold bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingMethod}
                className="px-4 py-2 text-[12.5px] font-semibold text-white bg-[#1265C8] rounded-lg cursor-pointer"
              >
                Save Changes
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* WITHDRAWAL TIMELINE MODAL */}
      {activeWithdrawal ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-[#d6e0ee] max-w-lg w-full p-6 space-y-4 shadow-xl max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div>
                <h4 className="text-[15px] font-bold text-[#102b50]">
                  Withdrawal {activeWithdrawal.withdrawalReference || activeWithdrawal.withdrawalId}
                </h4>
                <p className="text-[12px] text-[#5b6d85]">
                  {activeWithdrawal.institutionName} · {activeWithdrawal.destinationMasked}
                </p>
              </div>
              <button type="button" onClick={() => setActiveWithdrawal(null)} className="cursor-pointer">
                <X className="w-5 h-5 text-[#5b6d85]" />
              </button>
            </div>

            <div className="bg-[#f9fbfe] rounded-xl p-4 border border-[#e1e8f2] text-[12.5px] space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[#5b6d85]">Review Period</span>
                <span className="font-semibold text-[#1265C8]">Within 2 hours</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5b6d85]">Gross Amount</span>
                <span className="font-mono font-semibold">{formatMoney(activeWithdrawal.grossAmountKes)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5b6d85]">Fee</span>
                <span className="font-mono">{formatMoney(activeWithdrawal.feeAmountKes)}</span>
              </div>
              <div className="flex justify-between font-bold text-[#00875A]">
                <span>Net Payout</span>
                <span className="font-mono">{formatMoney(activeWithdrawal.netAmountKes)}</span>
              </div>
              {activeWithdrawal.rejectionReason ? (
                <p className="text-red-700 pt-2 border-t border-[#e1e8f2]">
                  <strong>Rejection Reason:</strong> {activeWithdrawal.rejectionReason}
                </p>
              ) : null}
              {activeWithdrawal.failureReason ? (
                <p className="text-red-700 pt-2 border-t border-[#e1e8f2]">
                  <strong>Failure Reason:</strong> {activeWithdrawal.failureReason}
                </p>
              ) : null}
            </div>

            <div className="space-y-3">
              <p className="text-[12px] font-bold uppercase tracking-wider text-[#5b6d85]">Status Timeline</p>
              {(activeWithdrawal.timeline || []).map((ev, idx) => (
                <div key={idx} className="flex items-start gap-3 text-[12.5px]">
                  <Clock className="w-4 h-4 text-[#1265C8] shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-[#172B46]">{ev.label}</p>
                    {ev.note ? <p className="text-[#42556f] text-[12px]">{ev.note}</p> : null}
                    <p className="text-[#75869D] text-[11px]">{formatDateTime(ev.timestamp)}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {/* OFFICIAL RECEIPT MODAL */}
      {activeReceipt ? (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white rounded-2xl border border-[#d6e0ee] max-w-md w-full p-5 sm:p-6 space-y-4 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#e1e8f2] pb-3">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#1265C8]">SWAS TASKS Official Receipt</p>
                <h4 className="text-[16px] font-bold text-[#102b50]">{activeReceipt.receiptNumber}</h4>
              </div>
              <button type="button" onClick={() => setActiveReceipt(null)} className="cursor-pointer">
                <X className="w-5 h-5 text-[#5b6d85]" />
              </button>
            </div>
            <div className="space-y-2 text-[13px]">
              <div className="flex justify-between"><span className="text-[#5b6d85]">Withdrawal Reference</span><span className="font-mono font-semibold">{activeReceipt.withdrawalReference || activeReceipt.withdrawalId}</span></div>
              <div className="flex justify-between"><span className="text-[#5b6d85]">Institution</span><span className="font-semibold">{activeReceipt.institutionName}</span></div>
              <div className="flex justify-between"><span className="text-[#5b6d85]">Destination</span><span className="font-mono">{activeReceipt.destinationMasked}</span></div>
              <div className="flex justify-between"><span className="text-[#5b6d85]">Provider Reference</span><span className="font-mono">{activeReceipt.providerReference || '—'}</span></div>
              <div className="flex justify-between"><span className="text-[#5b6d85]">Gross</span><span className="font-mono">{formatMoney(activeReceipt.grossAmountKes)}</span></div>
              <div className="flex justify-between"><span className="text-[#5b6d85]">Fee</span><span className="font-mono">{formatMoney(activeReceipt.feeAmountKes)}</span></div>
              <div className="flex justify-between font-bold text-[#00875A] pt-2 border-t border-[#e1e8f2]">
                <span>Net Paid</span>
                <span className="font-mono">{formatMoney(activeReceipt.netAmountKes)}</span>
              </div>
              <div className="flex justify-between text-[11.5px] text-[#75869D]">
                <span>Settled At</span>
                <span>{formatDateTime(activeReceipt.paidAt)}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => window.print()}
              className="w-full py-2 bg-[#102b50] text-white rounded-lg text-[13px] font-semibold flex items-center justify-center gap-2 cursor-pointer"
            >
              <Printer className="w-4 h-4" /> Print / Save Receipt PDF
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
};
