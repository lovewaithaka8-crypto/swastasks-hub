import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  CheckCircle2,
  Clock,
  History,
  Paperclip,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import {
  allocateTaskToClient,
  cancelClientAllocation,
  fetchAdminClientAllocations,
  fetchAdminStaffDirectory,
  fetchClientAllocationHistory,
  getProtectedDocumentDownloadUrl,
  markClientAllocationReady,
  searchEligibleAllocationAccounts,
  type AdminClientAllocationRow,
  type AdminStaffSummary,
  type ClientAllocationHistoryEvent,
  type EligibleAllocationAccount,
} from '../../services/firestoreService';
import {
  CLIENT_ALLOCATION_STATUSES,
  getClientAllocationStatusBadgeClass,
  type ClientAllocationStatus,
} from '../../lib/clientAllocationWorkflow';
import { EmptyState } from '../common/EmptyState';

interface ClientTaskAllocationPanelProps {
  canAllocate: boolean;
  canEditAdminInCharge: boolean;
  currentAdminUid?: string;
  onProceedToWorkerAllocation: (taskId: string) => void;
}

function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function availabilityBadge(acct: EligibleAllocationAccount): {
  label: string;
  className: string;
  selectable: boolean;
} {
  if (acct.eligible === false) {
    if (acct.availabilityStatus === 'suspended') {
      return {
        label: 'Suspended / Restricted',
        className: 'bg-red-50 border-red-200 text-[#D34552]',
        selectable: false,
      };
    }
    return {
      label: 'Unavailable',
      className: 'bg-slate-100 border-slate-200 text-[#5B6D85]',
      selectable: false,
    };
  }
  if ((acct.activeAllocationCount || 0) > 0 || acct.availabilityStatus === 'allocated') {
    return {
      label: `Already Allocated (${acct.activeAllocationCount || 1})`,
      className: 'bg-amber-50 border-amber-200 text-[#B7791F]',
      selectable: true,
    };
  }
  return {
    label: 'Available',
    className: 'bg-emerald-50 border-emerald-200 text-[#15966B]',
    selectable: true,
  };
}

export function ClientTaskAllocationPanel({
  canAllocate,
  canEditAdminInCharge,
  currentAdminUid,
  onProceedToWorkerAllocation,
}: ClientTaskAllocationPanelProps) {
  const [rows, setRows] = useState<AdminClientAllocationRow[]>([]);
  const [admins, setAdmins] = useState<AdminStaffSummary[]>([]);
  const [mainAdmin, setMainAdmin] = useState<AdminStaffSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const handleOpenAttachment = async (docId: string, fileName: string) => {
    try {
      const { downloadUrl } = await getProtectedDocumentDownloadUrl(docId);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to open attachment.',
      });
    }
  };

  const [selectedTaskId, setSelectedTaskId] = useState('');
  const [selectedAdminInChargeUid, setSelectedAdminInChargeUid] = useState('');
  const [allocNote, setAllocNote] = useState('');

  const [clientQuery, setClientQuery] = useState('');
  const [clientsLoading, setClientsLoading] = useState(false);
  const [eligibleClients, setEligibleClients] = useState<EligibleAllocationAccount[]>([]);
  const [unavailableClients, setUnavailableClients] = useState<EligibleAllocationAccount[]>([]);
  const [selectedClient, setSelectedClient] = useState<EligibleAllocationAccount | null>(null);

  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Monitoring search, filter, sort
  const [monitorQuery, setMonitorQuery] = useState('');
  const [monitorStatus, setMonitorStatus] = useState<string>('all');
  const [monitorSort, setMonitorSort] = useState<'allocated_desc' | 'allocated_asc' | 'title_asc' | 'budget_desc'>('allocated_desc');
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);

  // Cancel modal
  const [cancelTarget, setCancelTarget] = useState<AdminClientAllocationRow | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  // History modal
  const [historyTarget, setHistoryTarget] = useState<AdminClientAllocationRow | null>(null);
  const [historyEvents, setHistoryEvents] = useState<ClientAllocationHistoryEvent[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [allocRes, staffRes] = await Promise.all([
        fetchAdminClientAllocations(),
        fetchAdminStaffDirectory().catch(() => ({ admins: [], mainAdmin: null })),
      ]);
      setRows(allocRes.allocations || []);
      setAdmins(staffRes.admins || []);
      setMainAdmin(staffRes.mainAdmin || allocRes.mainAdmin || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load client task allocations.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const loadClients = useCallback(async (q: string) => {
    setClientsLoading(true);
    try {
      const res = await searchEligibleAllocationAccounts('client', q, 40, true);
      setEligibleClients(res.accounts || []);
      setUnavailableClients(res.unavailableAccounts || []);
    } catch {
      setEligibleClients([]);
      setUnavailableClients([]);
    } finally {
      setClientsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedTaskId) return;
    const timer = window.setTimeout(() => {
      void loadClients(clientQuery);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [selectedTaskId, clientQuery, loadClients]);

  const allocatableTasks = useMemo(
    () => rows.filter((r) => r.eligibleForClientAllocation),
    [rows]
  );

  const selectedRow = useMemo(
    () => rows.find((r) => r.task.taskId === selectedTaskId) || null,
    [rows, selectedTaskId]
  );

  useEffect(() => {
    if (!selectedRow) return;
    const defaultAdminUid =
      selectedRow.adminInCharge.uid || currentAdminUid || mainAdmin?.uid || '';
    setSelectedAdminInChargeUid(defaultAdminUid);
  }, [selectedRow, currentAdminUid, mainAdmin]);

  const selectedAdminObj = useMemo(() => {
    const found = admins.find((a) => a.uid === selectedAdminInChargeUid);
    if (found) return found;
    if (selectedRow?.adminInCharge.uid) {
      return {
        uid: selectedRow.adminInCharge.uid,
        email: selectedRow.adminInCharge.email,
        displayName: selectedRow.adminInCharge.displayName,
        role: 'STAFF',
        primaryDepartment: 'bids_assignments',
      };
    }
    return mainAdmin;
  }, [admins, selectedAdminInChargeUid, selectedRow, mainAdmin]);

  const filteredMonitorRows = useMemo(() => {
    const q = monitorQuery.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (monitorStatus !== 'all' && r.allocationStatus !== monitorStatus) return false;
      if (!q) return true;
      return (
        r.referenceCode.toLowerCase().includes(q) ||
        String(r.task.title || '').toLowerCase().includes(q) ||
        String(r.task.clientName || '').toLowerCase().includes(q) ||
        String(r.task.clientId || '').toLowerCase().includes(q) ||
        String(r.adminInCharge.displayName || '').toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (monitorSort === 'allocated_asc') {
        return String(a.clientAllocatedAt || a.task.createdAt || '').localeCompare(
          String(b.clientAllocatedAt || b.task.createdAt || '')
        );
      }
      if (monitorSort === 'title_asc') {
        return String(a.task.title || '').localeCompare(String(b.task.title || ''));
      }
      if (monitorSort === 'budget_desc') {
        return (
          Number(b.task.approvedBudgetKes ?? b.task.budgetKes ?? 0) -
          Number(a.task.approvedBudgetKes ?? a.task.budgetKes ?? 0)
        );
      }
      return String(b.clientAllocatedAt || b.task.updatedAt || '').localeCompare(
        String(a.clientAllocatedAt || a.task.updatedAt || '')
      );
    });
  }, [rows, monitorQuery, monitorStatus, monitorSort]);

  const stats = useMemo(
    () => ({
      awaitingAdmin: allocatableTasks.length,
      pendingClient: rows.filter(
        (r) =>
          r.allocationStatus === 'Pending Client Verification' ||
          r.allocationStatus === 'Allocated'
      ).length,
      verified: rows.filter((r) => r.allocationStatus === 'Client Verified').length,
      ready: rows.filter((r) => r.allocationStatus === 'Ready for Work').length,
      needsAttention: rows.filter((r) =>
        ['Client Declined', 'Reassignment Required', 'Clarification Requested'].includes(
          r.allocationStatus
        )
      ).length,
    }),
    [rows, allocatableTasks]
  );

  const handleConfirmAllocation = async () => {
    if (!selectedRow || !selectedClient) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await allocateTaskToClient(selectedRow.task.taskId, {
        clientUid: selectedClient.uid,
        adminInChargeUid:
          canEditAdminInCharge && selectedAdminInChargeUid
            ? selectedAdminInChargeUid
            : undefined,
        note: allocNote.trim() || undefined,
      });
      setFeedback({
        type: 'ok',
        text: `Allocated ${selectedRow.referenceCode} (${res.allocationId}) to ${res.client.fullName} (${res.client.uid}). Status: ${res.allocationStatus}. Client has been notified.`,
      });
      setShowConfirmModal(false);
      setSelectedTaskId('');
      setSelectedClient(null);
      setAllocNote('');
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to allocate task to client.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleMarkReady = async (row: AdminClientAllocationRow) => {
    setActionBusyId(row.task.taskId);
    setFeedback(null);
    try {
      await markClientAllocationReady(row.allocationId || row.task.taskId);
      setFeedback({
        type: 'ok',
        text: `${row.referenceCode} moved to Ready for Work. Client notified.`,
      });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to mark task Ready for Work.',
      });
    } finally {
      setActionBusyId(null);
    }
  };

  const handleCancelAllocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTarget || cancelReason.trim().length < 3) return;
    setActionBusyId(cancelTarget.task.taskId);
    setFeedback(null);
    try {
      await cancelClientAllocation(cancelTarget.allocationId || cancelTarget.task.taskId, cancelReason.trim());
      setFeedback({
        type: 'ok',
        text: `Allocation ${cancelTarget.referenceCode} cancelled. Client notified.`,
      });
      setCancelTarget(null);
      setCancelReason('');
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to cancel allocation.',
      });
    } finally {
      setActionBusyId(null);
    }
  };

  const openHistory = async (row: AdminClientAllocationRow) => {
    setHistoryTarget(row);
    setHistoryLoading(true);
    setHistoryEvents([]);
    try {
      const res = await fetchClientAllocationHistory(row.allocationId || row.task.taskId);
      setHistoryEvents(res.events || []);
    } catch {
      setHistoryEvents([]);
    } finally {
      setHistoryLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & KPI strip */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="typo-card-heading text-[#172B46] flex items-center gap-2">
              <UserCheck className="w-5 h-5 text-[#1265C8]" />
              <span>Task Allocation Portal &amp; Client Verification Gate</span>
            </h2>
            <p className="typo-meta text-[#75869D] mt-0.5">
              Allocate approved tasks to verified client UIDs. Task verification by the assigned client is required before moving to Ready for Work.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-200 typo-meta text-[#172B46] hover:bg-slate-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <div className="rounded-md bg-[#F7F9FC] border border-slate-200 p-3">
            <p className="text-[11px] text-[#75869D]">Awaiting Admin</p>
            <p className="text-lg font-semibold tabular-nums text-[#0c639c]">{stats.awaitingAdmin}</p>
          </div>
          <div className="rounded-md bg-amber-50/70 border border-amber-200 p-3">
            <p className="text-[11px] text-[#B7791F]">Pending Client Verify</p>
            <p className="text-lg font-semibold tabular-nums text-[#B7791F]">{stats.pendingClient}</p>
          </div>
          <div className="rounded-md bg-emerald-50/50 border border-emerald-200 p-3">
            <p className="text-[11px] text-[#15966B]">Client Verified</p>
            <p className="text-lg font-semibold tabular-nums text-[#15966B]">{stats.verified}</p>
          </div>
          <div className="rounded-md bg-emerald-50 border border-emerald-300 p-3">
            <p className="text-[11px] text-[#0f7653]">Ready for Work</p>
            <p className="text-lg font-semibold tabular-nums text-[#0f7653]">{stats.ready}</p>
          </div>
          <div className="rounded-md bg-red-50/60 border border-red-200 p-3">
            <p className="text-[11px] text-[#D34552]">Declined / Clarification</p>
            <p className="text-lg font-semibold tabular-nums text-[#D34552]">{stats.needsAttention}</p>
          </div>
        </div>

        {feedback ? (
          <div
            className={`p-3 rounded-md typo-meta border ${
              feedback.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-[#15966B]'
                : 'bg-red-50 border-red-200 text-[#D34552]'
            }`}
          >
            {feedback.text}
          </div>
        ) : null}

        {error ? (
          <div className="p-3 rounded-md typo-meta border bg-red-50 border-red-200 text-[#D34552]">
            {error}
          </div>
        ) : null}

        {/* Task Selection + Client Picker */}
        {canAllocate ? (
          <div className="space-y-4 pt-2 border-t border-slate-200">
            <div>
              <label className="block typo-label text-[#172B46] mb-1">
                1. Select Approved Task for Client Allocation
              </label>
              <select
                value={selectedTaskId}
                onChange={(e) => {
                  setSelectedTaskId(e.target.value);
                  setSelectedClient(null);
                  setClientQuery('');
                }}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
              >
                <option value="">
                  {allocatableTasks.length === 0
                    ? 'No approved or reassignment-pending tasks available'
                    : 'Choose an approved task...'}
                </option>
                {allocatableTasks.map((r) => (
                  <option key={r.task.taskId} value={r.task.taskId}>
                    [{r.referenceCode}] {r.task.title} — KES{' '}
                    {Number(r.task.approvedBudgetKes ?? r.task.budgetKes).toLocaleString()} ({r.allocationStatus})
                  </option>
                ))}
              </select>
            </div>

            {selectedRow ? (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-lg bg-[#F7F9FC] border border-slate-200 p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-[11px] font-mono text-[#75869D]">
                        {selectedRow.referenceCode} · {selectedRow.task.category}
                      </p>
                      <h3 className="text-sm font-semibold text-[#172B46]">{selectedRow.task.title}</h3>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${getClientAllocationStatusBadgeClass(
                        selectedRow.allocationStatus as ClientAllocationStatus
                      )}`}
                    >
                      {selectedRow.allocationStatus}
                    </span>
                  </div>
                  <p className="typo-meta text-[#42556f] whitespace-pre-wrap">
                    {selectedRow.task.description || 'No description provided.'}
                  </p>
                  {selectedRow.task.additionalInstructions ? (
                    <p className="text-[11px] text-[#5B6D85]">
                      <strong className="text-[#172B46]">Requirements:</strong>{' '}
                      {selectedRow.task.additionalInstructions}
                    </p>
                  ) : null}
                  {selectedRow.task.referenceAttachments && selectedRow.task.referenceAttachments.length > 0 ? (
                    <div className="space-y-1">
                      <p className="text-[11px] font-semibold text-[#172B46]">Supporting Attachments</p>
                      <div className="flex flex-wrap gap-2">
                        {selectedRow.task.referenceAttachments.map((att, idx) => (
                          <button
                            key={`${att.docId || att.fileName}-${idx}`}
                            type="button"
                            onClick={() => void handleOpenAttachment(att.docId, att.fileName)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-slate-200 text-[11px] text-[#1265C8] hover:underline cursor-pointer"
                          >
                            <Paperclip className="w-3 h-3" />
                            {att.fileName}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200 text-[12px]">
                    <div>
                      <span className="text-[#75869D] block text-[11px]">Original Submitter</span>
                      <span className="font-medium text-[#172B46]">
                        {selectedRow.task.originalClientName || selectedRow.task.clientName || selectedRow.task.clientId}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#75869D] block text-[11px]">Approved Budget</span>
                      <span className="font-semibold tabular-nums text-[#15966B]">
                        KES {Number(selectedRow.task.approvedBudgetKes ?? selectedRow.task.budgetKes).toLocaleString()}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#75869D] block text-[11px]">Deadline</span>
                      <span className="text-[#172B46]">
                        {selectedRow.task.deadline ? selectedRow.task.deadline.slice(0, 10) : 'Not set'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#75869D] block text-[11px]">Main Administrator</span>
                      <span className="text-[#172B46]">
                        {mainAdmin?.displayName || selectedRow.mainAdmin.displayName || '—'}
                      </span>
                    </div>
                  </div>
                  <div className="pt-2 border-t border-slate-200">
                    <label className="block text-[11px] font-semibold text-[#172B46] mb-1">
                      Administrator in Charge
                    </label>
                    {canEditAdminInCharge && admins.length > 0 ? (
                      <select
                        value={selectedAdminInChargeUid}
                        onChange={(e) => setSelectedAdminInChargeUid(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        {admins.map((a) => (
                          <option key={a.uid} value={a.uid}>
                            {a.displayName} ({a.role}) — {a.email}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <p className="text-xs text-[#172B46]">
                        {selectedAdminObj?.displayName || 'Current Admin'}{' '}
                        <span className="text-[#75869D]">(Requires job.edit or Super Admin to reassign)</span>
                      </p>
                    )}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
                  <div>
                    <label className="block typo-label text-[#172B46] mb-1">
                      2. Select Verified Client Account (UID-based)
                    </label>
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-[#75869D] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={clientQuery}
                        onChange={(e) => setClientQuery(e.target.value)}
                        placeholder="Search by full name, @username, or email..."
                        className="w-full pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>

                  <div className="max-h-64 overflow-y-auto space-y-2 pr-1">
                    {clientsLoading ? (
                      <p className="text-xs text-[#75869D] py-4 text-center">Loading real verified client accounts...</p>
                    ) : eligibleClients.length === 0 && unavailableClients.length === 0 ? (
                      <p className="text-xs text-[#75869D] py-4 text-center">No matching client accounts found.</p>
                    ) : (
                      <>
                        {eligibleClients.map((acct) => {
                          const badge = availabilityBadge(acct);
                          const isSelected = selectedClient?.uid === acct.uid;
                          return (
                            <button
                              key={acct.uid}
                              type="button"
                              onClick={() => setSelectedClient(acct)}
                              className={`w-full text-left p-2.5 rounded-md border transition-colors ${
                                isSelected
                                  ? 'border-[#1265C8] bg-[#E9F2FF]'
                                  : 'border-slate-200 hover:border-[#1265C8]/60 hover:bg-slate-50'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-[#172B46] truncate">
                                    {acct.fullName}{' '}
                                    <span className="font-normal text-[#75869D]">@{acct.username}</span>
                                  </p>
                                  <p className="text-[11px] text-[#42556f] truncate">{acct.email}</p>
                                  <p className="text-[10px] text-[#75869D] mt-0.5 font-mono truncate">
                                    UID: {acct.uid} · Verified: {acct.verificationStatus} · Approval: {acct.accountStatus}
                                  </p>
                                </div>
                                <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold shrink-0 ${badge.className}`}>
                                  {badge.label}
                                </span>
                              </div>
                            </button>
                          );
                        })}

                        {unavailableClients.map((acct) => {
                          const badge = availabilityBadge(acct);
                          return (
                            <div
                              key={`unavail-${acct.uid}`}
                              className="p-2.5 rounded-md border border-slate-200 bg-slate-50 opacity-70 cursor-not-allowed"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-[#5B6D85] truncate flex items-center gap-1">
                                    <Ban className="w-3 h-3 text-[#D34552] shrink-0" />
                                    {acct.fullName} <span className="font-normal">@{acct.username}</span>
                                  </p>
                                  <p className="text-[11px] text-[#75869D] truncate">{acct.email}</p>
                                  <p className="text-[10px] text-[#D34552] mt-0.5">
                                    {acct.ineligibilityReason || 'Not eligible for allocation.'}
                                  </p>
                                </div>
                                <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold shrink-0 ${badge.className}`}>
                                  {badge.label}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </>
                    )}
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[#172B46] mb-1">
                      Allocation Instructions / Note (Optional)
                    </label>
                    <input
                      type="text"
                      value={allocNote}
                      onChange={(e) => setAllocNote(e.target.value)}
                      placeholder="Context visible in the client verification request..."
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                    />
                  </div>

                  <div className="flex justify-end pt-2 border-t border-slate-200">
                    <button
                      type="button"
                      disabled={!selectedClient}
                      onClick={() => setShowConfirmModal(true)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-50"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Review &amp; Confirm Allocation
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="p-3 rounded-md bg-amber-50 border border-amber-200 typo-meta text-[#B7791F]">
            Client task allocation requires <code>job.allocate</code> permission.
          </div>
        )}
      </div>

      {/* Monitoring Table with Search, Filter, Sort */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 space-y-3">
          <div>
            <h3 className="typo-card-heading text-[#172B46]">
              Allocation &amp; Client Verification Monitoring
            </h3>
            <p className="typo-meta text-[#75869D]">
              Search, filter, and audit every client allocation, verification timestamp, response, and status transition.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#75869D] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={monitorQuery}
                onChange={(e) => setMonitorQuery(e.target.value)}
                placeholder="Search ref, title, client, UID, admin..."
                className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <select
              value={monitorStatus}
              onChange={(e) => setMonitorStatus(e.target.value)}
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="all">All Statuses</option>
              {CLIENT_ALLOCATION_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
            <select
              value={monitorSort}
              onChange={(e) =>
                setMonitorSort(e.target.value as 'allocated_desc' | 'allocated_asc' | 'title_asc' | 'budget_desc')
              }
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="allocated_desc">Sort: Newest Allocated</option>
              <option value="allocated_asc">Sort: Oldest Allocated</option>
              <option value="title_asc">Sort: Task Title A–Z</option>
              <option value="budget_desc">Sort: Highest Budget</option>
            </select>
          </div>
        </div>

        {filteredMonitorRows.length === 0 ? (
          <EmptyState
            title="No Client Allocations Found"
            description="Adjust filters or allocate an approved task to a verified client above."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full typo-table">
              <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                <tr>
                  <th className="px-4 py-3 font-medium">Task Ref &amp; Title</th>
                  <th className="px-4 py-3 font-medium">Selected Client (UID)</th>
                  <th className="px-4 py-3 font-medium">Admins &amp; Allocation Date</th>
                  <th className="px-4 py-3 font-medium">Verification Status &amp; Response</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredMonitorRows.map((row) => {
                  const busy = actionBusyId === row.task.taskId;
                  return (
                    <tr key={row.task.taskId} className="hover:bg-slate-50 align-top">
                      <td className="px-4 py-3">
                        <p className="font-mono text-[11px] text-[#75869D]">{row.referenceCode}</p>
                        <p className="font-medium text-[#172B46]">{row.task.title}</p>
                        <p className="text-[11px] text-[#15966B] font-semibold tabular-nums">
                          KES {Number(row.task.approvedBudgetKes ?? row.task.budgetKes).toLocaleString()}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <p className="text-xs font-medium text-[#172B46]">
                          {row.task.clientName || 'Unassigned'}
                        </p>
                        <p className="text-[10px] font-mono text-[#75869D]">{row.task.clientId}</p>
                      </td>
                      <td className="px-4 py-3 text-[11px] text-[#42556f] space-y-0.5">
                        <p>
                          <strong>Allocated:</strong> {formatDateTime(row.clientAllocatedAt)}
                        </p>
                        <p>
                          <strong>By:</strong> {row.task.clientAllocatedByEmail || '—'}
                        </p>
                        <p>
                          <strong>In Charge:</strong> {row.adminInCharge.displayName}
                        </p>
                        <p>
                          <strong>Main Admin:</strong> {row.mainAdmin.displayName}
                        </p>
                      </td>
                      <td className="px-4 py-3 space-y-1">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-semibold ${getClientAllocationStatusBadgeClass(
                            row.allocationStatus as ClientAllocationStatus
                          )}`}
                        >
                          {row.allocationStatus}
                        </span>
                        {row.clientVerifiedAt ? (
                          <p className="text-[11px] text-[#15966B] flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" />
                            Verified {formatDateTime(row.clientVerifiedAt)}
                          </p>
                        ) : row.allocationStatus === 'Pending Client Verification' ? (
                          <p className="text-[11px] text-[#B7791F] flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            Awaiting client confirmation
                          </p>
                        ) : null}
                        {row.clientDeclineReason ? (
                          <p className="text-[11px] text-[#D34552] max-w-xs">
                            <AlertTriangle className="w-3 h-3 inline mr-1" />
                            <strong>Declined:</strong> {row.clientDeclineReason}
                          </p>
                        ) : null}
                        {row.clarificationMessage ? (
                          <p className="text-[11px] text-[#3b5bdb] max-w-xs">
                            <strong>Clarification:</strong> {row.clarificationMessage}
                          </p>
                        ) : null}
                        {row.cancellationReason ? (
                          <p className="text-[11px] text-[#D34552] max-w-xs">
                            <strong>Cancelled:</strong> {row.cancellationReason}
                          </p>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap space-y-1.5">
                        <div className="flex flex-col items-end gap-1">
                          {row.allocationStatus === 'Client Verified' && canAllocate ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleMarkReady(row)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#15966B] text-white text-[11px] font-semibold hover:bg-[#117a57] disabled:opacity-60"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              Mark Ready for Work
                            </button>
                          ) : null}
                          {row.eligibleForClientAllocation && canAllocate ? (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedTaskId(row.task.taskId);
                                setSelectedClient(null);
                              }}
                              className="text-xs font-medium text-[#1265C8] hover:underline"
                            >
                              {row.allocationStatus === 'Reassignment Required' ||
                              row.allocationStatus === 'Client Declined'
                                ? 'Reassign Client'
                                : 'Allocate Client'}
                            </button>
                          ) : null}
                          {row.readyForWorkerAssignment ? (
                            <button
                              type="button"
                              onClick={() => onProceedToWorkerAllocation(row.task.taskId)}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-[#15966B] hover:underline"
                            >
                              Assign Worker
                              <ArrowRight className="w-3 h-3" />
                            </button>
                          ) : null}
                          {canAllocate &&
                          !row.activeAssignment &&
                          !['Completed', 'Cancelled'].includes(row.allocationStatus) ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setCancelTarget(row);
                                setCancelReason('');
                              }}
                              className="text-[11px] font-medium text-[#D34552] hover:underline"
                            >
                              Cancel Allocation
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => void openHistory(row)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#5B6D85] hover:text-[#172B46]"
                          >
                            <History className="w-3 h-3" />
                            History
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Confirmation Summary Modal */}
      {showConfirmModal && selectedRow && selectedClient ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="typo-card-heading text-[#172B46]">Confirm Client Allocation</h3>
                <p className="typo-meta text-[#75869D] mt-0.5">
                  The task will enter <strong>Pending Client Verification</strong> and notify the selected client.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="p-1 text-[#75869D] hover:text-[#172B46]"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="rounded-lg bg-[#F7F9FC] border border-slate-200 p-4 space-y-2 text-xs">
              <div className="flex justify-between gap-3">
                <span className="text-[#75869D]">Selected Task</span>
                <span className="font-semibold text-[#172B46] text-right">
                  [{selectedRow.referenceCode}] {selectedRow.task.title}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[#75869D]">Selected Client</span>
                <span className="text-[#172B46] text-right">
                  <strong>{selectedClient.fullName}</strong> (@{selectedClient.username})
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[#75869D]">Client Email / UID</span>
                <span className="font-mono text-[11px] text-[#42556f] text-right">
                  {selectedClient.email}
                  <br />
                  {selectedClient.uid}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[#75869D]">Administrator in Charge</span>
                <span className="text-[#172B46] text-right">
                  {selectedAdminObj?.displayName || 'Current Admin'}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[#75869D]">Main Administrator</span>
                <span className="text-[#172B46] text-right">
                  {mainAdmin?.displayName || selectedRow.mainAdmin.displayName}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[#75869D]">Approved Budget</span>
                <span className="font-semibold tabular-nums text-[#15966B]">
                  KES {Number(selectedRow.task.approvedBudgetKes ?? selectedRow.task.budgetKes).toLocaleString()}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[#75869D]">Deadline</span>
                <span className="text-[#172B46]">
                  {selectedRow.task.deadline ? selectedRow.task.deadline.slice(0, 10) : 'Not set'}
                </span>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setShowConfirmModal(false)}
                className="px-4 py-2 text-xs font-semibold text-[#172B46] bg-slate-100 rounded-md"
              >
                Go Back
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleConfirmAllocation()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-60"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                {submitting ? 'Allocating...' : 'CONFIRM TASK ALLOCATION'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Cancel Allocation Modal */}
      {cancelTarget ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleCancelAllocation(e)}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6 space-y-4 shadow-xl"
          >
            <h3 className="typo-card-heading text-[#172B46]">Cancel Client Allocation</h3>
            <p className="typo-meta text-[#75869D]">
              Cancel <strong>{cancelTarget.referenceCode}</strong> ({cancelTarget.task.title}). The assigned client will be notified.
            </p>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Reason (Required)</label>
              <textarea
                rows={3}
                required
                minLength={3}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Explain why this allocation is being cancelled..."
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                className="px-4 py-2 text-xs font-semibold text-[#172B46] bg-slate-100 rounded-md"
              >
                Keep Allocation
              </button>
              <button
                type="submit"
                disabled={cancelReason.trim().length < 3 || actionBusyId === cancelTarget.task.taskId}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#D34552] hover:bg-[#b42318] rounded-md disabled:opacity-60"
              >
                {actionBusyId === cancelTarget.task.taskId ? 'Cancelling...' : 'Confirm Cancellation'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Audit History Modal */}
      {historyTarget ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg p-6 space-y-4 shadow-xl max-h-[85vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-mono text-[11px] text-[#75869D]">{historyTarget.referenceCode}</p>
                <h3 className="typo-card-heading text-[#172B46]">Allocation &amp; Verification History</h3>
              </div>
              <button
                type="button"
                onClick={() => setHistoryTarget(null)}
                className="p-1 text-[#75869D] hover:text-[#172B46]"
                aria-label="Close history"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {historyLoading ? (
              <p className="text-xs text-[#75869D] py-6 text-center">Loading audit history...</p>
            ) : historyEvents.length === 0 ? (
              <p className="text-xs text-[#75869D] py-6 text-center">No activity events recorded yet.</p>
            ) : (
              <div className="space-y-3">
                {historyEvents.map((ev, idx) => (
                  <div key={ev.logId || idx} className="rounded-md bg-[#F7F9FC] border border-slate-200 p-3 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#172B46]">{ev.action.replace(/_/g, ' ')}</span>
                      <span className="text-[10px] text-[#75869D]">{formatDateTime(ev.createdAt)}</span>
                    </div>
                    <p className="text-[#42556f]">{ev.summary}</p>
                    <p className="text-[10px] text-[#75869D] font-mono">
                      Actor: {ev.actorEmail || ev.actorUid || 'system'} ({ev.actorRole || 'user'})
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
