import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sliders,
  TestTube2,
  Upload,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  createAdminPayoutInstitution,
  fetchAdminFinanceSettings,
  fetchAdminFinancialAuditLogs,
  fetchAdminFinancialLedger,
  fetchAdminGatewayLogs,
  fetchAdminPaymentGateways,
  testAdminPaymentGateway,
  updateAdminFinanceSettings,
  updateAdminPaymentGateway,
  updateAdminPayoutInstitution,
  uploadAdminInstitutionLogo,
} from '../../services/firestoreService';
import type {
  FinancialAuditLog,
  FinancialLedgerEntry,
  FinancialSettingsConfig,
  GatewayLogRecord,
  PaymentGatewayRecord,
  PayoutInstitutionRecord,
} from '../../types/admin';
import { EmptyState } from '../common/EmptyState';
import { InstitutionLogo } from '../finance/InstitutionLogo';

interface PaymentGatewayManagerPanelProps {
  subId: string;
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

export const PaymentGatewayManagerPanel: React.FC<PaymentGatewayManagerPanelProps> = ({
  subId,
}) => {
  const { hasFinancePermission } = useAuth();
  const canManageGateways = hasFinancePermission('finance.manage_gateways');
  const canEmergencyControl = hasFinancePermission('finance.emergency_control');

  const [gateways, setGateways] = useState<PaymentGatewayRecord[]>([]);
  const [institutions, setInstitutions] = useState<PayoutInstitutionRecord[]>([]);
  const [gatewayLogs, setGatewayLogs] = useState<GatewayLogRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<FinancialAuditLog[]>([]);
  const [ledger, setLedger] = useState<FinancialLedgerEntry[]>([]);
  const [settings, setSettings] = useState<FinancialSettingsConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  // Selected gateway editor
  const [editingGw, setEditingGw] = useState<PaymentGatewayRecord | null>(null);
  const [gwFeePercent, setGwFeePercent] = useState('1');
  const [gwFixedFee, setGwFixedFee] = useState('20');
  const [gwMinAmount, setGwMinAmount] = useState('100');
  const [gwMaxAmount, setGwMaxAmount] = useState('250000');

  // Dynamic Institution Add / Edit + Logo Upload Modal
  const [instModalOpen, setInstModalOpen] = useState(false);
  const [instModalMode, setInstModalMode] = useState<'create' | 'edit'>('create');
  const [instBusy, setInstBusy] = useState(false);
  const [logoUploading, setLogoUploading] = useState(false);
  const [instForm, setInstForm] = useState({
    institutionId: '',
    name: '',
    shortName: '',
    category: 'bank' as 'mobile_money' | 'bank' | 'aggregator',
    gatewayId: 'manual_bank_settlement',
    defaultCurrency: 'KES',
    supportedCountries: ['KE'] as string[],
    extraCountriesText: '',
    supportedPaymentMethodsText: 'Bank Transfer, EFT, PesaLink',
    minAmountKes: '100',
    maxAmountKes: '500000',
    feePercent: '0.5',
    fixedFeeKes: '25',
    processingEta: 'Same day / 1-2 business days',
    requiresPhone: false,
    requiresAccountNumber: true,
    requiresBankName: true,
    requiresBankCode: false,
    requiresBranchCode: false,
    identifierPattern: '^[0-9A-Za-z-]{6,22}$',
    identifierExample: '0110928374650',
    accountHint: 'Enter your official account number',
    description: '',
    logoUrl: '',
    active: true,
  });

  // Finance Settings editor
  const [minWithdrawal, setMinWithdrawal] = useState('500');
  const [maxWithdrawal, setMaxWithdrawal] = useState('500000');
  const [dailyLimit, setDailyLimit] = useState('1000000');
  const [defaultFeePercent, setDefaultFeePercent] = useState('1');
  const [defaultFixedFee, setDefaultFixedFee] = useState('20');
  const [pauseReason, setPauseReason] = useState('');

  const loadSubView = useCallback(async () => {
    setLoading(true);
    try {
      if (subId === 'payment_gateways') {
        const res = await fetchAdminPaymentGateways();
        setGateways(res.gateways);
        setInstitutions(res.institutions);
      } else if (subId === 'gateway_logs') {
        const logs = await fetchAdminGatewayLogs();
        setGatewayLogs(logs);
      } else if (subId === 'audit_logs') {
        const logs = await fetchAdminFinancialAuditLogs();
        setAuditLogs(logs);
      } else if (subId === 'reconciliation_runs') {
        const [led, logs] = await Promise.all([
          fetchAdminFinancialLedger(),
          fetchAdminFinancialAuditLogs(),
        ]);
        setLedger(led);
        setAuditLogs(logs);
      } else if (subId === 'financial_settings') {
        const s = await fetchAdminFinanceSettings();
        setSettings(s);
        setMinWithdrawal(String(s.minWithdrawalKes));
        setMaxWithdrawal(String(s.maxWithdrawalKes));
        setDailyLimit(String(s.dailyClientLimitKes));
        setDefaultFeePercent(String(s.defaultFeePercent));
        setDefaultFixedFee(String(s.defaultFixedFeeKes));
        setPauseReason(s.emergencyPauseReason || '');
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to load Finance Control panel.',
      });
    } finally {
      setLoading(false);
    }
  }, [subId]);

  useEffect(() => {
    void loadSubView();
  }, [loadSubView]);

  const handleTestGateway = async (gw: PaymentGatewayRecord) => {
    setTestingId(gw.gatewayId);
    setFeedback(null);
    try {
      const res = await testAdminPaymentGateway(gw.gatewayId, gw.environment);
      setFeedback({ type: res.success ? 'ok' : 'err', text: res.message });
      await loadSubView();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Test failed.' });
    } finally {
      setTestingId(null);
    }
  };

  const handleToggleGateway = async (gw: PaymentGatewayRecord) => {
    setFeedback(null);
    try {
      await updateAdminPaymentGateway(gw.gatewayId, { enabled: !gw.enabled });
      setFeedback({
        type: 'ok',
        text: `${gw.name} ${!gw.enabled ? 'activated' : 'paused'}.`,
      });
      await loadSubView();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to toggle gateway.' });
    }
  };

  const handleSaveGatewayRules = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingGw) return;
    setFeedback(null);
    try {
      await updateAdminPaymentGateway(editingGw.gatewayId, {
        feePercent: Number(gwFeePercent),
        fixedFeeKes: Number(gwFixedFee),
        minAmountKes: Number(gwMinAmount),
        maxAmountKes: Number(gwMaxAmount),
      });
      setFeedback({ type: 'ok', text: `Updated fee and limit rules for ${editingGw.name}.` });
      setEditingGw(null);
      await loadSubView();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Update failed.' });
    }
  };

  const openCreateInstitutionModal = () => {
    setInstModalMode('create');
    setInstForm({
      institutionId: '',
      name: '',
      shortName: '',
      category: 'bank',
      gatewayId: 'manual_bank_settlement',
      defaultCurrency: 'KES',
      supportedCountries: ['KE'],
      extraCountriesText: '',
      supportedPaymentMethodsText: 'Bank Transfer, EFT, PesaLink',
      minAmountKes: '100',
      maxAmountKes: '500000',
      feePercent: '0.5',
      fixedFeeKes: '25',
      processingEta: 'Same day / 1-2 business days',
      requiresPhone: false,
      requiresAccountNumber: true,
      requiresBankName: true,
      requiresBankCode: false,
      requiresBranchCode: false,
      identifierPattern: '^[0-9A-Za-z-]{6,22}$',
      identifierExample: '0110928374650',
      accountHint: 'Enter your official account number',
      description: '',
      logoUrl: '',
      active: true,
    });
    setInstModalOpen(true);
  };

  const openEditInstitutionModal = (inst: PayoutInstitutionRecord) => {
    const standardCodes = new Set(['KE', 'UG', 'TZ', 'RW', 'NG']);
    const countries = Array.isArray(inst.supportedCountries) && inst.supportedCountries.length > 0
      ? inst.supportedCountries
      : [inst.countryCode];
    const baseCountries = countries.filter((c) => standardCodes.has(c));
    const extraCountries = countries.filter((c) => !standardCodes.has(c));

    setInstModalMode('edit');
    setInstForm({
      institutionId: inst.institutionId,
      name: inst.name,
      shortName: inst.shortName,
      category: inst.category === 'crypto' ? 'aggregator' : inst.category,
      gatewayId: inst.gatewayId,
      defaultCurrency: inst.defaultCurrency,
      supportedCountries: baseCountries.length > 0 ? baseCountries : ['KE'],
      extraCountriesText: extraCountries.join(', '),
      supportedPaymentMethodsText: (inst.supportedPaymentMethods || []).join(', '),
      minAmountKes: String(inst.minAmountKes),
      maxAmountKes: String(inst.maxAmountKes),
      feePercent: String(inst.feePercent),
      fixedFeeKes: String(inst.fixedFeeKes),
      processingEta: inst.processingEta,
      requiresPhone: Boolean(inst.requiresPhone),
      requiresAccountNumber: Boolean(inst.requiresAccountNumber),
      requiresBankName: Boolean(inst.requiresBankName),
      requiresBankCode: Boolean(inst.requiresBankCode),
      requiresBranchCode: Boolean(inst.requiresBranchCode),
      identifierPattern: inst.identifierPattern || '',
      identifierExample: inst.identifierExample,
      accountHint: inst.accountHint,
      description: inst.description,
      logoUrl: inst.logoUrl || '',
      active: Boolean(inst.institutionActive),
    });
    setInstModalOpen(true);
  };

  const handleUploadLogoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const rawSlug =
      instForm.institutionId.trim() ||
      instForm.name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
    if (!rawSlug || rawSlug.length < 3) {
      setFeedback({ type: 'err', text: 'Enter an Institution ID or Name before uploading a logo.' });
      return;
    }
    const resolvedSlug = rawSlug.slice(0, 64);
    if (!instForm.institutionId.trim()) {
      setInstForm((prev) => ({ ...prev, institutionId: resolvedSlug }));
    }
    setLogoUploading(true);
    setFeedback(null);
    try {
      const res = await uploadAdminInstitutionLogo(resolvedSlug, file);
      setInstForm((prev) => ({ ...prev, institutionId: res.institutionId, logoUrl: res.logoUrl }));
      setFeedback({ type: 'ok', text: `Uploaded official logo for ${res.institutionId}.` });
      if (instModalMode === 'edit') {
        await loadSubView();
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Logo upload failed.' });
    } finally {
      setLogoUploading(false);
    }
  };

  const handleSaveInstitution = async (e: React.FormEvent) => {
    e.preventDefault();
    const extraCountries = instForm.extraCountriesText
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter((s) => /^[A-Z]{2,5}$/.test(s));
    const mergedCountries = Array.from(new Set([...instForm.supportedCountries, ...extraCountries]));
    if (mergedCountries.length === 0) {
      setFeedback({ type: 'err', text: 'Select at least one supported country.' });
      return;
    }
    const methods = instForm.supportedPaymentMethodsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const cleanId = instForm.institutionId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '');

    if (!cleanId || cleanId.length < 3) {
      setFeedback({ type: 'err', text: 'Institution ID must be at least 3 characters (letters, numbers, underscore).' });
      return;
    }

    setInstBusy(true);
    setFeedback(null);
    try {
      const payload = {
        name: instForm.name.trim(),
        shortName: instForm.shortName.trim() || instForm.name.trim(),
        category: instForm.category,
        gatewayId: instForm.gatewayId.trim(),
        countryCode: mergedCountries[0],
        supportedCountries: mergedCountries,
        defaultCurrency: instForm.defaultCurrency.trim().toUpperCase() || 'KES',
        supportedPaymentMethods: methods.length > 0 ? methods : ['Standard Payout'],
        minAmountKes: Number(instForm.minAmountKes),
        maxAmountKes: Number(instForm.maxAmountKes),
        feePercent: Number(instForm.feePercent),
        fixedFeeKes: Number(instForm.fixedFeeKes),
        processingEta: instForm.processingEta.trim(),
        requiresPhone: instForm.requiresPhone,
        requiresAccountNumber: instForm.requiresAccountNumber,
        requiresBankName: instForm.requiresBankName,
        requiresBankCode: instForm.requiresBankCode,
        requiresBranchCode: instForm.requiresBranchCode,
        identifierPattern: instForm.identifierPattern.trim() || undefined,
        identifierExample: instForm.identifierExample.trim(),
        accountHint: instForm.accountHint.trim(),
        description: instForm.description.trim(),
        logoUrl: instForm.logoUrl.trim() || '',
        active: instForm.active,
      };
      if (instModalMode === 'create') {
        await createAdminPayoutInstitution({
          ...payload,
          institutionId: cleanId,
        });
        setFeedback({ type: 'ok', text: `Registered financial institution "${payload.name}".` });
      } else {
        await updateAdminPayoutInstitution(cleanId, payload);
        setFeedback({ type: 'ok', text: `Updated financial institution "${payload.name}".` });
      }
      setInstModalOpen(false);
      await loadSubView();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to save institution.' });
    } finally {
      setInstBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {feedback ? (
        <div
          className={`p-3 rounded-md typo-meta border flex items-center justify-between ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-[#15966B]'
              : 'bg-red-50 border-red-200 text-[#D34552]'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)}><X className="w-4 h-4" /></button>
        </div>
      ) : null}

      {subId === 'payment_gateways' ? (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="typo-card-heading text-[#172B46]">Payment Gateway Directory</h2>
                <p className="typo-meta text-[#75869D]">
                  API secrets live strictly in server environment variables. Production activation requires valid credentials and a passing live connection test.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadSubView()}
                className="px-3 py-1.5 border border-slate-200 rounded text-xs font-medium text-[#172B46] flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
              </button>
            </div>

            <div className="grid lg:grid-cols-2 gap-4">
              {gateways.map((gw) => (
                <div key={gw.gatewayId} className="border border-slate-200 rounded-lg p-4 space-y-3 bg-[#FCFDFF]">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-bold text-[#172B46]">{gw.name}</p>
                      <p className="text-xs text-[#75869D]">
                        Env: <strong className="uppercase">{gw.environment}</strong> · Countries: {gw.supportedCountries.join(', ') || 'Restricted'}
                      </p>
                    </div>
                    <span
                      className={`px-2 py-0.5 text-[11px] font-semibold rounded border ${
                        gw.connectionStatus === 'connected'
                          ? 'bg-emerald-50 text-[#15966B] border-emerald-200'
                          : gw.connectionStatus === 'paused'
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : 'bg-slate-100 text-slate-600 border-slate-200'
                      }`}
                    >
                      {gw.connectionStatus === 'connected'
                        ? 'Connected'
                        : gw.connectionStatus === 'paused'
                        ? 'Paused'
                        : gw.connectionStatus === 'error'
                        ? 'Test Failed'
                        : 'Not Connected'}
                    </span>
                  </div>

                  {!gw.configured && gw.missingEnvKeys.length > 0 ? (
                    <div className="p-2.5 bg-slate-100 rounded text-[11px] text-slate-700 font-mono">
                      Missing Server Env: {gw.missingEnvKeys.join(', ')}
                    </div>
                  ) : null}

                  <div className="text-xs text-[#42556f] space-y-1">
                    <p>
                      Fees: <strong>{gw.feePercent}% + KES {gw.fixedFeeKes}</strong> · Range: KES {gw.minAmountKes.toLocaleString()} – {gw.maxAmountKes.toLocaleString()}
                    </p>
                    <div className="flex items-center gap-2">
                      <span className="truncate font-mono text-[11px] text-[#75869D]">Webhook: {gw.webhookUrl}</span>
                      <button
                        type="button"
                        onClick={() => void navigator.clipboard?.writeText(gw.webhookUrl)}
                        className="text-[#1265C8] hover:underline shrink-0"
                        title="Copy Webhook URL"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {gw.lastTestedAt ? (
                      <p className="text-[11px] text-[#75869D]">
                        Last Test ({formatDateTime(gw.lastTestedAt)}): {gw.lastTestMessage}
                      </p>
                    ) : null}
                  </div>

                  {canManageGateways ? (
                    <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-200">
                      <button
                        type="button"
                        disabled={testingId === gw.gatewayId}
                        onClick={() => void handleTestGateway(gw)}
                        className="px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#172B46] inline-flex items-center gap-1"
                      >
                        <TestTube2 className="w-3.5 h-3.5" />
                        {testingId === gw.gatewayId ? 'Testing...' : 'Test Connection'}
                      </button>
                      <button
                        type="button"
                        disabled={!gw.configured || gw.gatewayId === 'binance_payout'}
                        onClick={() => void handleToggleGateway(gw)}
                        className={`px-3 py-1.5 rounded text-xs font-semibold disabled:bg-slate-200 disabled:text-slate-500 ${
                          gw.enabled ? 'bg-amber-600 text-white' : 'bg-[#15966B] text-white'
                        }`}
                      >
                        {gw.enabled ? 'Pause Gateway' : 'Activate'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingGw(gw);
                          setGwFeePercent(String(gw.feePercent));
                          setGwFixedFee(String(gw.fixedFeeKes));
                          setGwMinAmount(String(gw.minAmountKes));
                          setGwMaxAmount(String(gw.maxAmountKes));
                        }}
                        className="px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#1265C8] inline-flex items-center gap-1"
                      >
                        <Sliders className="w-3.5 h-3.5" /> Fee &amp; Limits
                      </button>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="typo-card-heading text-[#172B46]">Dynamic Financial Institutions &amp; Logo Registry</h3>
                <p className="typo-meta text-[#75869D]">
                  Register mobile money operators and banks, upload official logos from your device, set per-country availability, fees, limits, and required payout fields. Changes apply immediately to the Client Workplace.
                </p>
              </div>
              {canManageGateways ? (
                <button
                  type="button"
                  onClick={openCreateInstitutionModal}
                  className="px-3 py-1.5 bg-[#1265C8] hover:bg-[#102b50] text-white rounded text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" /> Register New Institution
                </button>
              ) : null}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full typo-table text-left">
                <thead className="bg-[#F3F6FA] text-[#75869D]">
                  <tr>
                    <th className="px-4 py-2.5">Institution &amp; Methods</th>
                    <th className="px-4 py-2.5">Countries / Currency</th>
                    <th className="px-4 py-2.5">Gateway &amp; Fee</th>
                    <th className="px-4 py-2.5">Availability Status</th>
                    <th className="px-4 py-2.5 text-right">Controls</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {institutions.map((inst) => (
                    <tr key={inst.institutionId} className="hover:bg-[#F9FBFE]">
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <InstitutionLogo
                            institutionId={inst.institutionId}
                            logoUrl={inst.logoUrl}
                            name={inst.name}
                            size="sm"
                          />
                          <div>
                            <div className="flex items-center gap-1.5">
                              <span className="font-medium text-[#172B46]">{inst.name}</span>
                              {inst.isCustom ? (
                                <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-blue-50 text-[#1265C8] border border-blue-200 rounded">
                                  Custom
                                </span>
                              ) : null}
                            </div>
                            <span className="block text-[11px] text-[#75869D] capitalize">
                              {inst.category.replace(/_/g, ' ')}
                              {inst.supportedPaymentMethods && inst.supportedPaymentMethods.length > 0
                                ? ` · ${inst.supportedPaymentMethods.join(', ')}`
                                : ''}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs">
                        {(inst.supportedCountries || [inst.countryCode]).join(', ')} ({inst.defaultCurrency})
                      </td>
                      <td className="px-4 py-2.5 text-xs">
                        <span className="font-mono block text-[#172B46]">{inst.gatewayId}</span>
                        <span className="text-[11px] text-[#75869D]">
                          {inst.feePercent}% + KES {inst.fixedFeeKes} · KES {inst.minAmountKes.toLocaleString()}–{inst.maxAmountKes.toLocaleString()}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-xs">
                        <span
                          className={`inline-block px-2 py-0.5 rounded border text-[11px] font-semibold mb-0.5 ${
                            inst.institutionActive
                              ? 'bg-emerald-50 text-[#15966B] border-emerald-200'
                              : 'bg-red-50 text-[#D34552] border-red-200'
                          }`}
                        >
                          {inst.institutionActive ? 'Enabled' : 'Disabled'}
                        </span>
                        <span className="block text-[11px] text-[#75869D]">{inst.availabilityReason}</span>
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                        {canManageGateways && inst.institutionId !== 'binance_payout' ? (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditInstitutionModal(inst)}
                              className="inline-flex items-center gap-1 px-2 py-1 border border-slate-200 rounded text-xs font-medium text-[#172B46] hover:bg-slate-50"
                            >
                              <Pencil className="w-3 h-3" /> Edit &amp; Logo
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                setFeedback(null);
                                try {
                                  await updateAdminPayoutInstitution(inst.institutionId, {
                                    active: !inst.institutionActive,
                                  });
                                  setFeedback({
                                    type: 'ok',
                                    text: `${inst.name} ${inst.institutionActive ? 'disabled (existing requests & records preserved)' : 'enabled'}.`,
                                  });
                                  await loadSubView();
                                } catch (err) {
                                  setFeedback({
                                    type: 'err',
                                    text: err instanceof Error ? err.message : 'Unable to update institution channel.',
                                  });
                                }
                              }}
                              className={`text-xs font-semibold hover:underline ${
                                inst.institutionActive ? 'text-[#D34552]' : 'text-[#15966B]'
                              }`}
                            >
                              {inst.institutionActive ? 'Disable' : 'Enable'}
                            </button>
                          </>
                        ) : (
                          <span className="text-xs text-[#75869D]">Locked</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}

      {subId === 'gateway_logs' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="typo-card-heading text-[#172B46]">Sanitized Payment Gateway Logs</h2>
            <button type="button" onClick={() => void loadSubView()} className="text-xs font-semibold text-[#1265C8]">Refresh</button>
          </div>
          {gatewayLogs.length === 0 ? (
            <EmptyState title="No Gateway Logs Yet" description="Connection tests, disbursement requests, and webhook callbacks will appear here." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full typo-table text-left">
                <thead className="bg-[#F3F6FA] text-[#75869D]">
                  <tr>
                    <th className="px-4 py-2.5">Time</th>
                    <th className="px-4 py-2.5">Gateway / Env</th>
                    <th className="px-4 py-2.5">Operation</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Reference / Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {gatewayLogs.map((l) => (
                    <tr key={l.logId}>
                      <td className="px-4 py-2.5 text-xs whitespace-nowrap">{formatDateTime(l.createdAt)}</td>
                      <td className="px-4 py-2.5 font-mono text-xs">{l.gatewayId} ({l.environment})</td>
                      <td className="px-4 py-2.5 text-xs">{l.httpMethod} · {l.operation}</td>
                      <td className="px-4 py-2.5 text-xs">
                        <span className={l.success ? 'text-[#15966B] font-semibold' : 'text-[#D34552] font-semibold'}>
                          {l.success ? `OK (${l.httpStatus || 200})` : `FAIL (${l.errorCode || l.httpStatus || 'ERR'})`}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-xs text-[#42556f]">{l.providerReference || l.errorMessage || l.endpoint}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {subId === 'audit_logs' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="typo-card-heading text-[#172B46]">Immutable Financial Audit Logs</h2>
            <button type="button" onClick={() => void loadSubView()} className="text-xs font-semibold text-[#1265C8]">Refresh</button>
          </div>
          {auditLogs.length === 0 ? (
            <EmptyState title="No Financial Audit Entries" description="Every payout request, approval, rejection, escalation, and gateway action is logged here." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full typo-table text-left">
                <thead className="bg-[#F3F6FA] text-[#75869D]">
                  <tr>
                    <th className="px-4 py-2.5">Timestamp</th>
                    <th className="px-4 py-2.5">Actor</th>
                    <th className="px-4 py-2.5">Action</th>
                    <th className="px-4 py-2.5">Target</th>
                    <th className="px-4 py-2.5">Detail / Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {auditLogs.map((a) => (
                    <tr key={a.auditId}>
                      <td className="px-4 py-2.5 text-xs whitespace-nowrap">{formatDateTime(a.createdAt)}</td>
                      <td className="px-4 py-2.5 text-xs">
                        <strong>{a.actorEmail}</strong>
                        <span className="block text-[11px] text-[#75869D]">{a.actorRole}</span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs">{a.action}</td>
                      <td className="px-4 py-2.5 font-mono text-xs">{a.targetType}/{a.targetId}</td>
                      <td className="px-4 py-2.5 text-xs text-[#42556f]">{a.reason || `${a.previousStatus || ''} → ${a.newStatus || ''}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {subId === 'reconciliation_runs' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h2 className="typo-card-heading text-[#172B46]">Financial Ledger &amp; Reconciliation Entries</h2>
            <p className="typo-meta text-[#75869D]">
              Cross-verify balance reservations, releases, settlements, and Super Admin reconciliation adjustments. To reconcile a stuck withdrawal, open it from the Withdrawal Requests drawer.
            </p>
          </div>
          {ledger.length === 0 ? (
            <EmptyState title="No Financial Ledger Entries Yet" description="Client reservations, settlements, and platform fees appear here." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full typo-table text-left">
                <thead className="bg-[#F3F6FA] text-[#75869D]">
                  <tr>
                    <th className="px-4 py-2.5">Date</th>
                    <th className="px-4 py-2.5">Owner</th>
                    <th className="px-4 py-2.5">Type</th>
                    <th className="px-4 py-2.5 text-right">Gross</th>
                    <th className="px-4 py-2.5">Description</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {ledger.map((e) => (
                    <tr key={e.entryId}>
                      <td className="px-4 py-2.5 text-xs whitespace-nowrap">{formatDateTime(e.createdAt)}</td>
                      <td className="px-4 py-2.5 font-mono text-xs">{e.ownerUid}</td>
                      <td className="px-4 py-2.5 text-xs font-semibold capitalize">{e.entryType.replace(/_/g, ' ')}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs">{e.currency} {Number(e.grossAmountKes).toLocaleString()}</td>
                      <td className="px-4 py-2.5 text-xs text-[#42556f]">{e.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {subId === 'financial_settings' ? (
        <div className="space-y-6">
          {/* Emergency Control */}
          <div className="bg-white border border-red-200 rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[#172B46] flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-[#D34552]" />
                  <span>Emergency Withdrawal Control</span>
                </h3>
                <p className="text-xs text-[#75869D]">
                  Immediately halt or resume all client withdrawal submissions and gateway payout executions.
                </p>
              </div>
              <span
                className={`px-2.5 py-1 rounded text-xs font-bold border ${
                  settings?.withdrawalsPaused
                    ? 'bg-red-50 text-[#D34552] border-red-200'
                    : 'bg-emerald-50 text-[#15966B] border-emerald-200'
                }`}
              >
                {settings?.withdrawalsPaused ? 'WITHDRAWALS PAUSED' : 'OPERATIONAL'}
              </span>
            </div>

            {canEmergencyControl ? (
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={pauseReason}
                  onChange={(e) => setPauseReason(e.target.value)}
                  placeholder="Reason for emergency pause (e.g. Scheduled Safaricom maintenance or anomaly investigation)..."
                  className="w-full sm:w-auto sm:flex-1 sm:min-w-[260px] px-3 py-2 border border-slate-200 rounded text-xs"
                />
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await updateAdminFinanceSettings({
                        withdrawalsPaused: !settings?.withdrawalsPaused,
                        emergencyPauseReason: pauseReason.trim() || 'Emergency Finance suspension',
                      });
                      setFeedback({
                        type: 'ok',
                        text: !settings?.withdrawalsPaused
                          ? 'Emergency withdrawal pause activated.'
                          : 'Withdrawals resumed.',
                      });
                      await loadSubView();
                    } catch (err) {
                      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Emergency control failed.' });
                    }
                  }}
                  className={`px-4 py-2 rounded text-xs font-semibold text-white inline-flex items-center gap-1.5 ${
                    settings?.withdrawalsPaused ? 'bg-[#15966B]' : 'bg-[#D34552]'
                  }`}
                >
                  {settings?.withdrawalsPaused ? (
                    <>
                      <PlayCircle className="w-4 h-4" /> Resume Withdrawals
                    </>
                  ) : (
                    <>
                      <PauseCircle className="w-4 h-4" /> Pause All Withdrawals
                    </>
                  )}
                </button>
              </div>
            ) : (
              <p className="text-xs text-[#75869D]">
                Requires <code className="font-mono">finance.emergency_control</code> or Super Admin privileges.
              </p>
            )}
          </div>

          {/* Limits & Fee Defaults */}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await updateAdminFinanceSettings({
                  minWithdrawalKes: Number(minWithdrawal),
                  maxWithdrawalKes: Number(maxWithdrawal),
                  dailyClientLimitKes: Number(dailyLimit),
                  defaultFeePercent: Number(defaultFeePercent),
                  defaultFixedFeeKes: Number(defaultFixedFee),
                });
                setFeedback({ type: 'ok', text: 'Saved global client payout limits and fee defaults.' });
                await loadSubView();
              } catch (err) {
                setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to save settings.' });
              }
            }}
            className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
          >
            <h3 className="text-sm font-bold text-[#172B46]">Global Withdrawal Limits &amp; Fee Defaults</h3>
            <div className="grid sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#172B46] mb-1">Min Withdrawal (KES)</label>
                <input type="number" value={minWithdrawal} onChange={(e) => setMinWithdrawal(e.target.value)} className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-mono" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172B46] mb-1">Max Single Payout (KES)</label>
                <input type="number" value={maxWithdrawal} onChange={(e) => setMaxWithdrawal(e.target.value)} className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-mono" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172B46] mb-1">Daily Client Limit (KES)</label>
                <input type="number" value={dailyLimit} onChange={(e) => setDailyLimit(e.target.value)} className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-mono" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172B46] mb-1">Default Fee (%)</label>
                <input type="number" step="0.1" value={defaultFeePercent} onChange={(e) => setDefaultFeePercent(e.target.value)} className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-mono" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#172B46] mb-1">Default Fixed Fee (KES)</label>
                <input type="number" value={defaultFixedFee} onChange={(e) => setDefaultFixedFee(e.target.value)} className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-mono" />
              </div>
            </div>
            {canManageGateways ? (
              <button type="submit" className="px-4 py-2 bg-[#1265C8] text-white rounded text-xs font-semibold">
                Save Financial Settings
              </button>
            ) : null}
          </form>
        </div>
      ) : null}

      {/* GATEWAY RULES MODAL */}
      {editingGw ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form onSubmit={handleSaveGatewayRules} className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-[#172B46]">Configure {editingGw.name}</h4>
              <button type="button" onClick={() => setEditingGw(null)}><X className="w-4 h-4" /></button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">Fee (%)</label>
                <input type="number" step="0.1" value={gwFeePercent} onChange={(e) => setGwFeePercent(e.target.value)} className="w-full px-3 py-2 border border-slate-200 rounded font-mono" />
              </div>
              <div>
                <label className="block font-semibold mb-1">Fixed Fee (KES)</label>
                <input type="number" value={gwFixedFee} onChange={(e) => setGwFixedFee(e.target.value)} className="w-full px-3 py-2 border border-slate-200 rounded font-mono" />
              </div>
              <div>
                <label className="block font-semibold mb-1">Min Amount (KES)</label>
                <input type="number" value={gwMinAmount} onChange={(e) => setGwMinAmount(e.target.value)} className="w-full px-3 py-2 border border-slate-200 rounded font-mono" />
              </div>
              <div>
                <label className="block font-semibold mb-1">Max Amount (KES)</label>
                <input type="number" value={gwMaxAmount} onChange={(e) => setGwMaxAmount(e.target.value)} className="w-full px-3 py-2 border border-slate-200 rounded font-mono" />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditingGw(null)} className="px-3 py-1.5 bg-slate-100 rounded text-xs">Cancel</button>
              <button type="submit" className="px-3 py-1.5 bg-[#1265C8] text-white rounded text-xs font-semibold">Save Rules</button>
            </div>
          </form>
        </div>
      ) : null}
      {/* ADD / EDIT FINANCIAL INSTITUTION & LOGO MODAL */}
      {instModalOpen ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveInstitution}
            className="bg-white rounded-xl border border-slate-200 max-w-2xl w-full p-5 sm:p-6 space-y-4 my-6 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h4 className="text-base font-bold text-[#172B46]">
                  {instModalMode === 'create'
                    ? 'Register New Financial Institution'
                    : `Configure ${instForm.name}`}
                </h4>
                <p className="text-xs text-[#75869D]">
                  Institutions enabled here immediately appear for clients in matching countries.
                </p>
              </div>
              <button type="button" onClick={() => setInstModalOpen(false)} className="text-[#75869D] hover:text-[#172B46]">
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Logo Upload Preview */}
            <div className="p-3.5 rounded-lg bg-[#F3F6FA] border border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <InstitutionLogo
                  institutionId={instForm.institutionId || 'custom'}
                  logoUrl={instForm.logoUrl}
                  name={instForm.name || 'Preview'}
                  size="lg"
                />
                <div>
                  <p className="text-xs font-bold text-[#172B46]">Official Institution Logo</p>
                  <p className="text-[11px] text-[#75869D]">
                    PNG, JPEG, WebP, or SVG (max 256 KB). Displayed on client withdrawal cards &amp; history.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <label className="px-3 py-1.5 bg-white border border-slate-300 rounded text-xs font-semibold text-[#1265C8] hover:bg-blue-50 cursor-pointer inline-flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5" />
                  {logoUploading ? 'Uploading...' : 'Upload Logo from Device'}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    disabled={logoUploading}
                    onChange={handleUploadLogoFile}
                    className="hidden"
                  />
                </label>
                {instForm.logoUrl ? (
                  <button
                    type="button"
                    onClick={() => setInstForm((prev) => ({ ...prev, logoUrl: '' }))}
                    className="px-2.5 py-1.5 text-xs text-[#D34552] hover:underline"
                  >
                    Clear
                  </button>
                ) : null}
              </div>
            </div>

            <div className="grid sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-[#172B46] mb-1">Institution ID (Slug) *</label>
                <input
                  type="text"
                  required
                  readOnly={instModalMode === 'edit'}
                  value={instForm.institutionId}
                  onChange={(e) => setInstForm((p) => ({ ...p, institutionId: e.target.value }))}
                  placeholder="e.g. ke_coop_bank"
                  className={`w-full px-3 py-2 border border-slate-200 rounded font-mono ${
                    instModalMode === 'edit' ? 'bg-slate-100 text-slate-600' : ''
                  }`}
                />
              </div>
              <div>
                <label className="block font-semibold text-[#172B46] mb-1">Official Display Name *</label>
                <input
                  type="text"
                  required
                  value={instForm.name}
                  onChange={(e) => setInstForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="e.g. Co-operative Bank of Kenya"
                  className="w-full px-3 py-2 border border-slate-200 rounded"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#172B46] mb-1">Short Label</label>
                <input
                  type="text"
                  value={instForm.shortName}
                  onChange={(e) => setInstForm((p) => ({ ...p, shortName: e.target.value }))}
                  placeholder="e.g. Co-op Bank"
                  className="w-full px-3 py-2 border border-slate-200 rounded"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#172B46] mb-1">Category *</label>
                <select
                  value={instForm.category}
                  onChange={(e) =>
                    setInstForm((p) => ({ ...p, category: e.target.value as 'mobile_money' | 'bank' | 'aggregator' }))
                  }
                  className="w-full px-3 py-2 border border-slate-200 rounded bg-white"
                >
                  <option value="mobile_money">Mobile Money</option>
                  <option value="bank">Bank Transfer</option>
                  <option value="aggregator">Payment Aggregator</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[#172B46] mb-1">Routing Gateway *</label>
                <select
                  value={instForm.gatewayId}
                  onChange={(e) => setInstForm((p) => ({ ...p, gatewayId: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-200 rounded bg-white font-mono"
                >
                  {gateways.map((g) => (
                    <option key={g.gatewayId} value={g.gatewayId}>
                      {g.name} ({g.gatewayId})
                    </option>
                  ))}
                  {!gateways.some((g) => g.gatewayId === 'manual_bank_settlement') ? (
                    <option value="manual_bank_settlement">Manual Finance / Bank Settlement</option>
                  ) : null}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[#172B46] mb-1">Default Currency *</label>
                <input
                  type="text"
                  required
                  value={instForm.defaultCurrency}
                  onChange={(e) => setInstForm((p) => ({ ...p, defaultCurrency: e.target.value }))}
                  placeholder="KES"
                  className="w-full px-3 py-2 border border-slate-200 rounded font-mono uppercase"
                />
              </div>
            </div>

            {/* Countries & Methods */}
            <div className="space-y-2 text-xs border-t border-slate-200 pt-3">
              <label className="block font-semibold text-[#172B46]">Supported Countries *</label>
              <div className="flex flex-wrap gap-3">
                {['KE', 'UG', 'TZ', 'RW', 'NG'].map((code) => {
                  const checked = instForm.supportedCountries.includes(code);
                  return (
                    <label key={code} className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setInstForm((p) => ({
                            ...p,
                            supportedCountries: e.target.checked
                              ? Array.from(new Set([...p.supportedCountries, code]))
                              : p.supportedCountries.filter((c) => c !== code),
                          }));
                        }}
                      />
                      <span className="font-mono font-semibold">{code}</span>
                    </label>
                  );
                })}
                <input
                  type="text"
                  value={instForm.extraCountriesText}
                  onChange={(e) => setInstForm((p) => ({ ...p, extraCountriesText: e.target.value }))}
                  placeholder="Extra ISO codes (e.g. GH, ZA)"
                  className="px-2.5 py-1 border border-slate-200 rounded font-mono text-xs flex-1 min-w-[160px]"
                />
              </div>
              <div className="grid sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block font-semibold text-[#172B46] mb-1">Supported Payment Methods</label>
                  <input
                    type="text"
                    value={instForm.supportedPaymentMethodsText}
                    onChange={(e) => setInstForm((p) => ({ ...p, supportedPaymentMethodsText: e.target.value }))}
                    placeholder="M-Pesa Mobile Money, B2C Instant"
                    className="w-full px-3 py-2 border border-slate-200 rounded"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#172B46] mb-1">Processing ETA</label>
                  <input
                    type="text"
                    value={instForm.processingEta}
                    onChange={(e) => setInstForm((p) => ({ ...p, processingEta: e.target.value }))}
                    placeholder="Instant – 15 mins / 1-2 business days"
                    className="w-full px-3 py-2 border border-slate-200 rounded"
                  />
                </div>
              </div>
            </div>

            {/* Limits & Fees */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs border-t border-slate-200 pt-3">
              <div>
                <label className="block font-semibold mb-1">Min (KES)</label>
                <input type="number" required value={instForm.minAmountKes} onChange={(e) => setInstForm((p) => ({ ...p, minAmountKes: e.target.value }))} className="w-full px-2.5 py-1.5 border border-slate-200 rounded font-mono" />
              </div>
              <div>
                <label className="block font-semibold mb-1">Max (KES)</label>
                <input type="number" required value={instForm.maxAmountKes} onChange={(e) => setInstForm((p) => ({ ...p, maxAmountKes: e.target.value }))} className="w-full px-2.5 py-1.5 border border-slate-200 rounded font-mono" />
              </div>
              <div>
                <label className="block font-semibold mb-1">Fee (%)</label>
                <input type="number" step="0.1" required value={instForm.feePercent} onChange={(e) => setInstForm((p) => ({ ...p, feePercent: e.target.value }))} className="w-full px-2.5 py-1.5 border border-slate-200 rounded font-mono" />
              </div>
              <div>
                <label className="block font-semibold mb-1">Fixed Fee (KES)</label>
                <input type="number" required value={instForm.fixedFeeKes} onChange={(e) => setInstForm((p) => ({ ...p, fixedFeeKes: e.target.value }))} className="w-full px-2.5 py-1.5 border border-slate-200 rounded font-mono" />
              </div>
            </div>

            {/* Required Fields & Input Validation */}
            <div className="space-y-2.5 text-xs border-t border-slate-200 pt-3">
              <label className="block font-semibold text-[#172B46]">Required Client Destination Fields</label>
              <div className="flex flex-wrap gap-4">
                {(
                  [
                    ['requiresPhone', 'Mobile Phone'],
                    ['requiresAccountNumber', 'Account Number'],
                    ['requiresBankName', 'Bank Name'],
                    ['requiresBankCode', 'Bank / Sort Code'],
                    ['requiresBranchCode', 'Branch Code'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={instForm[key]}
                      onChange={(e) => setInstForm((p) => ({ ...p, [key]: e.target.checked }))}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              <div className="grid sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Account Hint</label>
                  <input type="text" value={instForm.accountHint} onChange={(e) => setInstForm((p) => ({ ...p, accountHint: e.target.value }))} className="w-full px-2.5 py-1.5 border border-slate-200 rounded" />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Example Input</label>
                  <input type="text" value={instForm.identifierExample} onChange={(e) => setInstForm((p) => ({ ...p, identifierExample: e.target.value }))} className="w-full px-2.5 py-1.5 border border-slate-200 rounded font-mono" />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Regex Validation (Optional)</label>
                  <input type="text" value={instForm.identifierPattern} onChange={(e) => setInstForm((p) => ({ ...p, identifierPattern: e.target.value }))} className="w-full px-2.5 py-1.5 border border-slate-200 rounded font-mono" />
                </div>
              </div>
              <div className="flex items-center justify-between pt-1">
                <label className="inline-flex items-center gap-2 cursor-pointer font-semibold text-[#172B46]">
                  <input
                    type="checkbox"
                    checked={instForm.active}
                    onChange={(e) => setInstForm((p) => ({ ...p, active: e.target.checked }))}
                  />
                  <span>Institution Active for Client Selection</span>
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setInstModalOpen(false)}
                    className="px-3 py-1.5 bg-slate-100 rounded text-xs"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={instBusy}
                    className="px-4 py-1.5 bg-[#1265C8] text-white rounded text-xs font-semibold disabled:bg-slate-300"
                  >
                    {instBusy ? 'Saving...' : instModalMode === 'create' ? 'Create Institution' : 'Save Changes'}
                  </button>
                </div>
              </div>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
};
