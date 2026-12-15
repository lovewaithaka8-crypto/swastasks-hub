import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Banknote,
  Bell,
  Briefcase,
  CheckCircle2,
  ClipboardList,
  Clock,
  Copy,
  Download,
  Edit3,
  FileBarChart2,
  Lock,
  Mail,
  PauseCircle,
  PlayCircle,
  Plus,
  Search,
  Unlock,
  UserPlus,
  X,
} from 'lucide-react';
import { buildPublicTaskUrl } from '../../config/platformIdentity';
import { EIGHT_DEPARTMENTS } from '../../config/navigation';
import { useAuth } from '../../context/AuthContext';
import { copyUniversalLinkToClipboard } from '../../lib/universalLinks';
import {
  allocateAdminJob,
  createAdminJob,
  exportRecordsToCsv,
  fetchMarketplaceDocuments,
  fundAdminJob,
  saveTaskCategory,
  triggerDeadlineRemindersApi,
  updateAdminJob,
  updateTaskModeration,
} from '../../services/firestoreService';
import type {
  ActivityLog,
  AssignmentRecord,
  ClientAccount,
  EmailTemplateRecord,
  JobFundingRecord,
  PaymentArrangement,
  TaskCategory,
  TaskDocumentRecord,
  TaskRecord,
  UserAccount,
} from '../../types/admin';
import { ConfirmModal } from '../common/ConfirmModal';
import { EmptyState } from '../common/EmptyState';
import { StatusText } from '../common/StatusText';
import { TablePagination, usePaginatedList } from '../common/TablePagination';
import { DocumentManagerPanel } from '../marketplace/DocumentManagerPanel';
import { TaskWorkspaceView } from '../marketplace/TaskWorkspaceView';
import { DepartmentEmailModal, type DepartmentEmailTarget } from './DepartmentEmailModal';

interface TaskMonitoringViewProps {
  subId: string;
  onSelectSub: (subId: string) => void;
  tasks: TaskRecord[];
  categories: TaskCategory[];
  activityLogs: ActivityLog[];
  clients?: ClientAccount[];
  users?: UserAccount[];
  assignments?: AssignmentRecord[];
  jobFundingRecords?: JobFundingRecord[];
  emailTemplates?: EmailTemplateRecord[];
}

type TaskSortKey = 'budgetKes' | 'deadline' | 'createdAt';

function formatArrangementLabel(arr?: PaymentArrangement): string {
  if (arr === 'advance_before_work') return 'Advance Before Work';
  if (arr === 'advance_and_balance') return 'Advance + Balance';
  return 'After Completion & Approval';
}

export function TaskMonitoringView({
  subId,
  onSelectSub,
  tasks,
  categories,
  activityLogs,
  clients = [],
  users = [],
  assignments = [],
  jobFundingRecords = [],
  emailTemplates = [],
}: TaskMonitoringViewProps) {
  const { adminProfile, hasAction, hasEmailPermission, hasJobPermission } = useAuth();
  const canEmail = hasEmailPermission('email.compose');
  const canCreateJob = hasJobPermission('job.create');
  const canEditJob = hasJobPermission('job.edit') || canCreateJob;
  const canFundJob = hasJobPermission('job.fund');
  const canAllocateJob = hasJobPermission('job.allocate');

  const subdepartments =
    EIGHT_DEPARTMENTS.find((d) => d.id === 'task_monitoring')?.subdepartments || [];

  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<TaskSortKey>('createdAt');
  const [sortAsc, setSortAsc] = useState(false);
  const [selectedTask, setSelectedTask] = useState<TaskRecord | null>(null);
  const [emailTarget, setEmailTarget] = useState<DepartmentEmailTarget | null>(null);
  const [emailSubjectDefault, setEmailSubjectDefault] = useState('');
  const [catName, setCatName] = useState('');
  const [catDesc, setCatDesc] = useState('');
  const [catMinBudget, setCatMinBudget] = useState('500');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Create / Edit Job Form State
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [jobTitle, setJobTitle] = useState('');
  const [jobDescription, setJobDescription] = useState('');
  const [jobCategory, setJobCategory] = useState(categories[0]?.name || 'Digital Operations');
  const [jobSkillsText, setJobSkillsText] = useState('');
  const [jobClientId, setJobClientId] = useState('platform_swas');
  const [jobBudgetKes, setJobBudgetKes] = useState('5000');
  const [jobDeadline, setJobDeadline] = useState('');
  const [jobExpectedPeriod, setJobExpectedPeriod] = useState('');
  const [jobRequiredQuals, setJobRequiredQuals] = useState('');
  const [jobDeliveryFormat, setJobDeliveryFormat] = useState('');
  const [jobAdditionalNotes, setJobAdditionalNotes] = useState('');
  const [jobStatus, setJobStatus] = useState<'draft' | 'pending' | 'published' | 'open_for_proposals' | 'active'>('published');
  const [jobAllocationMode, setJobAllocationMode] = useState<'open_bidding' | 'individual' | 'team'>('open_bidding');
  const [jobTeamName, setJobTeamName] = useState('');
  const [jobArrangement, setJobArrangement] = useState<PaymentArrangement>('post_approval');
  const [jobAdvanceKes, setJobAdvanceKes] = useState('0');
  const [jobPaymentConditions, setJobPaymentConditions] = useState('');
  const [jobApprovalRequired, setJobApprovalRequired] = useState(true);
  const [fundImmediately, setFundImmediately] = useState(false);
  const [immediateFundKes, setImmediateFundKes] = useState('5000');
  const [immediateFundSource, setImmediateFundSource] = useState<
    'platform_reserve' | 'client_wallet' | 'mpesa' | 'bank_transfer'
  >('platform_reserve');
  const [immediateFundRef, setImmediateFundRef] = useState('');
  const [jobBusy, setJobBusy] = useState(false);

  // Quick Fund Job Modal
  const [fundingTask, setFundingTask] = useState<TaskRecord | null>(null);
  const [fundAmountKes, setFundAmountKes] = useState('');
  const [fundSource, setFundSource] = useState<
    'platform_reserve' | 'client_wallet' | 'mpesa' | 'bank_transfer'
  >('platform_reserve');
  const [fundRef, setFundRef] = useState('');
  const [fundNote, setFundNote] = useState('');
  const [fundBusy, setFundBusy] = useState(false);

  // Quick Allocate Modal
  const [allocTask, setAllocTask] = useState<TaskRecord | null>(null);
  const [allocType, setAllocType] = useState<'individual' | 'team'>('individual');
  const [allocWorkerUid, setAllocWorkerUid] = useState('');
  const [allocTeamName, setAllocTeamName] = useState('');
  const [allocNote, setAllocNote] = useState('');
  const [allocBusy, setAllocBusy] = useState(false);

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    description: string;
    danger: boolean;
    requireReason: boolean;
    onConfirm: (reason: string) => Promise<void>;
  } | null>(null);

  const [selectedTaskDocs, setSelectedTaskDocs] = useState<TaskDocumentRecord[]>([]);
  const [copiedTaskId, setCopiedTaskId] = useState<string | null>(null);
  const [workspaceAssignmentId, setWorkspaceAssignmentId] = useState<string | null>(null);
  const [reminderBusy, setReminderBusy] = useState(false);

  useEffect(() => {
    let active = true;
    if (!selectedTask?.taskId) {
      setSelectedTaskDocs([]);
      return;
    }
    fetchMarketplaceDocuments({ taskId: selectedTask.taskId })
      .then((docs) => {
        if (active) setSelectedTaskDocs(docs);
      })
      .catch(() => {
        if (active) setSelectedTaskDocs([]);
      });
    return () => {
      active = false;
    };
  }, [selectedTask?.taskId]);

  const handleRunDeadlineReminders = async () => {
    setFeedback(null);
    setReminderBusy(true);
    try {
      const res = await triggerDeadlineRemindersApi();
      setFeedback({
        type: 'ok',
        text: `Deadline check complete: ${res.checked} active assignments checked, ${res.dueSoonCount} due within 24h, ${res.overdueCount} overdue, ${res.remindersSent} reminders sent.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to run deadline reminder sweep.',
      });
    } finally {
      setReminderBusy(false);
    }
  };

  const activeWorkers = useMemo(
    () =>
      users.filter(
        (u) => u.status === 'active' && (u.accountType === 'worker' || u.accountType === 'hybrid')
      ),
    [users]
  );

  const taskStats = useMemo(() => {
    const pending = tasks.filter((t) => t.status === 'pending').length;
    const published = tasks.filter((t) => ['published', 'open_for_proposals'].includes(t.status)).length;
    const active = tasks.filter((t) => ['active', 'assigned', 'in_progress', 'submitted', 'under_admin_review'].includes(t.status)).length;
    const completed = tasks.filter((t) => t.status === 'completed').length;
    const reported = tasks.filter((t) => t.status === 'reported').length;
    const fundedKes = tasks.reduce((acc, t) => acc + Number(t.fundedAmountKes || 0), 0);
    const totalBudgetKes = tasks.reduce((acc, t) => acc + Number(t.budgetKes || 0), 0);
    return {
      total: tasks.length,
      pending,
      published,
      active,
      completed,
      reported,
      fundedKes,
      totalBudgetKes,
    };
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = tasks.filter((t) => {
      if (subId === 'published_tasks' && !['published', 'open_for_proposals'].includes(t.status)) return false;
      if (subId === 'pending_tasks' && t.status !== 'pending') return false;
      if (subId === 'active_tasks' && !['active', 'assigned', 'in_progress', 'submitted', 'under_admin_review'].includes(t.status)) return false;
      if (subId === 'completed_tasks' && t.status !== 'completed') return false;
      if (subId === 'rejected_tasks' && t.status !== 'rejected') return false;
      if (subId === 'reported_tasks' && t.status !== 'reported') return false;
      if (subId === 'task_moderation' && t.status !== 'pending' && t.status !== 'reported') {
        return false;
      }
      if (subId === 'task_deadlines' && !t.deadline) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q) ||
        (t.clientName || t.clientId).toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'budgetKes') {
        cmp = Number(a.budgetKes || 0) - Number(b.budgetKes || 0);
      } else if (sortKey === 'deadline') {
        cmp = (a.deadline || '9999').localeCompare(b.deadline || '9999');
      } else {
        cmp = (a.createdAt || '').localeCompare(b.createdAt || '');
      }
      return sortAsc ? cmp : -cmp;
    });
  }, [tasks, subId, search, sortKey, sortAsc]);

  const taskPagination = usePaginatedList(filteredTasks, 15);
  const managedPagination = usePaginatedList(
    useMemo(
      () => [...tasks].sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt)),
      [tasks]
    ),
    10
  );

  const categoryBreakdown = useMemo(() => {
    const map = new Map<string, { count: number; totalBudgetKes: number }>();
    for (const t of tasks) {
      const key = t.category || 'Uncategorized';
      const cur = map.get(key) || { count: 0, totalBudgetKes: 0 };
      cur.count += 1;
      cur.totalBudgetKes += Number(t.budgetKes || 0);
      map.set(key, cur);
    }
    return Array.from(map.entries()).map(([category, data]) => ({ category, ...data }));
  }, [tasks]);

  const taskModerationLogs = useMemo(
    () =>
      [...activityLogs]
        .filter((l) => l.action.includes('TASK') || l.action.includes('JOB') || l.affectedRecord.startsWith('tasks/'))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 6),
    [activityLogs]
  );

  const computedTermsPreview = useMemo(() => {
    const budget = Math.max(0, Math.round(Number(jobBudgetKes || 0)));
    if (jobArrangement === 'post_approval') {
      return { advance: 0, balance: budget };
    }
    const rawAdv = Math.max(0, Math.round(Number(jobAdvanceKes || 0)));
    const advance = Math.min(budget, rawAdv);
    return { advance, balance: Math.max(0, budget - advance) };
  }, [jobBudgetKes, jobArrangement, jobAdvanceKes]);

  const toggleSort = (key: TaskSortKey) => {
    if (sortKey === key) setSortAsc((prev) => !prev);
    else {
      setSortKey(key);
      setSortAsc(key === 'deadline');
    }
  };

  const resetJobForm = () => {
    setEditingJobId(null);
    setJobTitle('');
    setJobDescription('');
    setJobCategory(categories.find((c) => c.active)?.name || categories[0]?.name || 'Digital Operations');
    setJobSkillsText('');
    setJobClientId('platform_swas');
    setJobBudgetKes('5000');
    setJobDeadline('');
    setJobExpectedPeriod('');
    setJobRequiredQuals('');
    setJobDeliveryFormat('');
    setJobAdditionalNotes('');
    setJobStatus('published');
    setJobAllocationMode('open_bidding');
    setJobTeamName('');
    setJobArrangement('post_approval');
    setJobAdvanceKes('0');
    setJobPaymentConditions('');
    setJobApprovalRequired(true);
    setFundImmediately(false);
    setImmediateFundKes('5000');
    setImmediateFundRef('');
  };

  const loadJobIntoEditor = (t: TaskRecord) => {
    setEditingJobId(t.taskId);
    setJobTitle(t.title);
    setJobDescription(t.description || '');
    setJobCategory(t.category || 'Digital Operations');
    setJobSkillsText((t.skills || []).join(', '));
    setJobClientId(t.clientId || 'platform_swas');
    setJobBudgetKes(String(t.budgetKes || 0));
    setJobDeadline(t.deadline ? t.deadline.slice(0, 10) : '');
    setJobExpectedPeriod(t.expectedCompletionPeriod || '');
    setJobRequiredQuals(
      Array.isArray(t.requiredQualifications)
        ? t.requiredQualifications.join(', ')
        : t.requiredQualifications || ''
    );
    setJobDeliveryFormat(t.expectedDeliveryFormat || '');
    setJobAdditionalNotes(t.additionalInstructions || '');
    setJobStatus(
      t.status === 'draft' ||
        t.status === 'pending' ||
        t.status === 'active' ||
        t.status === 'open_for_proposals'
        ? t.status
        : 'published'
    );
    setJobAllocationMode(t.allocationMode || 'open_bidding');
    setJobTeamName(t.assignedTeamName || '');
    const arr = t.paymentArrangement || 'post_approval';
    setJobArrangement(arr);
    setJobAdvanceKes(String(t.advanceAmountKes ?? (arr === 'advance_before_work' ? t.budgetKes : 0)));
    setJobPaymentConditions(t.paymentConditions || '');
    setJobApprovalRequired(t.approvalRequired !== false);
    setFundImmediately(false);
    onSelectSub('create_manage_jobs');
  };

  const handleSaveJobSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const budget = Math.round(Number(jobBudgetKes || 0));
    if (budget < 50) {
      setFeedback({ type: 'err', text: 'Job budget must be at least KES 50.' });
      return;
    }

    const skills = jobSkillsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 20);

    const selectedClient = clients.find(
      (c) => c.clientId === jobClientId || c.ownerUid === jobClientId
    );
    const clientName =
      jobClientId === 'platform_swas'
        ? 'SWAS TASKS Managed Operations'
        : selectedClient?.companyName || selectedClient?.name || 'Client';

    setJobBusy(true);
    try {
      if (editingJobId) {
        await updateAdminJob(editingJobId, {
          title: jobTitle.trim(),
          description: jobDescription.trim(),
          category: jobCategory.trim(),
          skills,
          budgetKes: budget,
          clientId: jobClientId,
          clientName,
          deadline: jobDeadline || undefined,
          expectedCompletionPeriod: jobExpectedPeriod.trim() || undefined,
          requiredQualifications: jobRequiredQuals.trim() || undefined,
          expectedDeliveryFormat: jobDeliveryFormat.trim() || undefined,
          additionalInstructions: jobAdditionalNotes.trim() || undefined,
          status: jobStatus,
          paymentArrangement: jobArrangement,
          advanceAmountKes: computedTermsPreview.advance,
          paymentConditions: jobPaymentConditions.trim(),
          approvalRequired: jobApprovalRequired,
          allocationMode: jobAllocationMode,
          assignedTeamName: jobAllocationMode === 'team' ? jobTeamName.trim() : undefined,
        });
        setFeedback({ type: 'ok', text: `Job "${jobTitle.trim()}" updated successfully.` });
        resetJobForm();
      } else {
        const res = await createAdminJob({
          title: jobTitle.trim(),
          description: jobDescription.trim(),
          category: jobCategory.trim(),
          skills,
          budgetKes: budget,
          clientId: jobClientId,
          clientName,
          deadline: jobDeadline || undefined,
          expectedCompletionPeriod: jobExpectedPeriod.trim() || undefined,
          requiredQualifications: jobRequiredQuals.trim() || undefined,
          expectedDeliveryFormat: jobDeliveryFormat.trim() || undefined,
          additionalInstructions: jobAdditionalNotes.trim() || undefined,
          status: jobStatus,
          paymentArrangement: jobArrangement,
          advanceAmountKes: computedTermsPreview.advance,
          paymentConditions: jobPaymentConditions.trim(),
          approvalRequired: jobApprovalRequired,
          allocationMode: jobAllocationMode,
          assignedTeamName: jobAllocationMode === 'team' ? jobTeamName.trim() : undefined,
          fundImmediately: canFundJob && fundImmediately && Number(immediateFundKes || 0) > 0,
          fundedAmountKes: canFundJob && fundImmediately ? Math.round(Number(immediateFundKes || 0)) : 0,
          fundingSource: immediateFundSource,
          fundingReference: immediateFundRef.trim() || undefined,
        });
        setFeedback({
          type: 'ok',
          text: `Job "${res.task.title}" created (${res.task.status})${
            res.fundingRecord ? ` and funded KES ${res.fundingRecord.amountKes.toLocaleString()}` : ''
          }.`,
        });
        resetJobForm();
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to save job.' });
    } finally {
      setJobBusy(false);
    }
  };

  const handleToggleApplications = async (
    task: TaskRecord,
    mode: 'pause' | 'resume' | 'close' | 'reopen'
  ) => {
    setFeedback(null);
    setJobBusy(true);
    try {
      const payload =
        mode === 'pause'
          ? { applicationsPaused: true, status: 'paused' as const }
          : mode === 'close'
          ? { applicationsClosed: true, status: 'closed_for_applications' as const }
          : { applicationsPaused: false, applicationsClosed: false, status: 'open_for_proposals' as const };
      const res = await updateAdminJob(task.taskId, payload);
      setFeedback({
        type: 'ok',
        text: `Job "${task.title}" updated to ${res.task.status.replace(/_/g, ' ')}.`,
      });
      if (selectedTask?.taskId === task.taskId) {
        setSelectedTask(res.task);
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update job applications state.',
      });
    } finally {
      setJobBusy(false);
    }
  };

  const handleFundJobSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fundingTask) return;
    setFeedback(null);
    setFundBusy(true);
    try {
      const amount = Math.round(Number(fundAmountKes || 0));
      if (amount < 1 || !fundRef.trim()) {
        throw new Error('Provide funding amount and verified payment reference.');
      }
      const res = await fundAdminJob(fundingTask.taskId, {
        amountKes: amount,
        fundingSource: fundSource,
        payerName: fundingTask.clientName || adminProfile?.displayName,
        providerRef: fundRef.trim(),
        note: fundNote.trim() || undefined,
      });
      setFeedback({
        type: 'ok',
        text: `Funded "${res.task.title}" with KES ${amount.toLocaleString()} (Ref: ${fundRef.trim()}).`,
      });
      setFundingTask(null);
      setFundAmountKes('');
      setFundRef('');
      setFundNote('');
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Funding failed.' });
    } finally {
      setFundBusy(false);
    }
  };

  const handleQuickAllocateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!allocTask || !allocWorkerUid) return;
    setFeedback(null);
    setAllocBusy(true);
    try {
      const lead = activeWorkers.find((w) => w.uid === allocWorkerUid);
      const res = await allocateAdminJob(allocTask.taskId, {
        allocationType: allocType,
        workerUid: allocWorkerUid,
        teamName: allocType === 'team' ? allocTeamName.trim() || `${allocTask.title} Team` : undefined,
        teamMembers:
          allocType === 'team' && lead
            ? [{ uid: lead.uid, name: lead.fullName, role: 'Team Lead', sharePercent: 100 }]
            : undefined,
        note: allocNote.trim() || undefined,
      });
      setFeedback({
        type: 'ok',
        text: `Allocated "${allocTask.title}" to ${lead?.fullName || allocWorkerUid} (${res.assignment.assignmentId}).`,
      });
      setAllocTask(null);
      setAllocWorkerUid('');
      setAllocTeamName('');
      setAllocNote('');
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Allocation failed.' });
    } finally {
      setAllocBusy(false);
    }
  };

  const handleModerate = (
    task: TaskRecord,
    nextStatus: 'pending' | 'published' | 'active' | 'completed' | 'rejected' | 'reported' | 'removed',
    label: string,
    danger = false
  ) => {
    if (!adminProfile) return;
    setConfirmState({
      open: true,
      title: `${label}: ${task.title}`,
      description: `Change task status from '${task.status}' to '${nextStatus}' in Cloud Firestore?`,
      danger,
      requireReason: danger,
      onConfirm: async (reason) => {
        try {
          await updateTaskModeration(
            adminProfile,
            task.taskId,
            { status: nextStatus, moderationNotes: reason },
            `TASK_${nextStatus.toUpperCase()}`
          );
          setFeedback({ type: 'ok', text: `Task "${task.title}" updated to ${nextStatus}.` });
          if (selectedTask?.taskId === task.taskId) {
            setSelectedTask({ ...task, status: nextStatus, moderationNotes: reason });
          }
        } catch (err) {
          setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Moderation failed.' });
        } finally {
          setConfirmState(null);
        }
      },
    });
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminProfile || !catName.trim()) return;
    const slug = catName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    await saveTaskCategory(adminProfile, {
      name: catName.trim(),
      slug: slug || 'general',
      description: catDesc.trim(),
      active: true,
      minBudgetKes: Number(catMinBudget || 0),
    });
    setFeedback({ type: 'ok', text: `Category "${catName.trim()}" saved to Firestore.` });
    setCatName('');
    setCatDesc('');
  };

  const handleToggleCategoryActive = async (cat: TaskCategory) => {
    if (!adminProfile) return;
    await saveTaskCategory(adminProfile, {
      categoryId: cat.categoryId,
      name: cat.name,
      slug: cat.slug,
      description: cat.description,
      active: !cat.active,
      minBudgetKes: cat.minBudgetKes,
    });
    setFeedback({
      type: 'ok',
      text: `Category "${cat.name}" marked ${cat.active ? 'inactive' : 'active'}.`,
    });
  };

  const handleExportTasksCsv = () => {
    exportRecordsToCsv(
      `swas-tasks-${subId}-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        'Task ID',
        'Title',
        'Category',
        'Client',
        'Budget KES',
        'Funded KES',
        'Payment Arrangement',
        'Advance KES',
        'Balance KES',
        'Status',
        'Deadline',
        'Created At',
      ],
      filteredTasks.map((t) => [
        t.taskId,
        t.title,
        t.category,
        t.clientName || t.clientId,
        t.budgetKes,
        t.fundedAmountKes || 0,
        t.paymentArrangement || 'post_approval',
        t.advanceAmountKes || 0,
        t.remainingBalanceKes ?? t.budgetKes,
        t.status,
        t.deadline || '',
        t.createdAt,
      ])
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="typo-page-heading text-[#172B46]">Task Monitoring &amp; Job Management</h1>
          <p className="mt-1 typo-body text-[#75869D]">
            Create, fund, configure payment terms, publish, moderate, and monitor jobs across SWAS TASKS.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {(canEditJob || hasAction('update')) ? (
            <button
              type="button"
              onClick={() => void handleRunDeadlineReminders()}
              disabled={reminderBusy}
              className="inline-flex items-center gap-1.5 px-3 py-2 typo-button text-[#172B46] bg-[#F3F6FA] border border-slate-200 hover:bg-[#E9F2FF] rounded-md whitespace-nowrap disabled:opacity-60"
            >
              <Bell className="w-3.5 h-3.5 text-[#1265C8]" />
              {reminderBusy ? 'Checking...' : 'Check Deadlines & Reminders'}
            </button>
          ) : null}
          {canCreateJob ? (
            <button
              type="button"
              onClick={() => {
                resetJobForm();
                onSelectSub('create_manage_jobs');
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Create New Job
            </button>
          ) : null}
          {hasAction('export') ? (
            <button
              type="button"
              onClick={handleExportTasksCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 typo-button text-[#172B46] bg-white border border-slate-200 hover:bg-slate-50 rounded-md whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export Tasks CSV
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {subdepartments.map((sub) => (
          <button
            key={sub.id}
            type="button"
            onClick={() => onSelectSub(sub.id)}
            className={`px-3 py-1.5 typo-nav rounded-md whitespace-nowrap transition-colors shrink-0 ${
              subId === sub.id
                ? 'bg-[#1265C8] text-white'
                : 'bg-white border border-slate-200 text-[#172B46] hover:bg-[#E9F2FF]'
            }`}
          >
            {sub.label}
          </button>
        ))}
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

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="typo-meta text-[#75869D]">Total Jobs / Tasks</p>
          <p className="mt-1 tabular-nums text-xl font-semibold text-[#172B46]">{taskStats.total}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="typo-meta text-[#75869D]">Published / Active</p>
          <p className="mt-1 tabular-nums text-xl font-semibold text-[#15966B]">
            {taskStats.published + taskStats.active}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="typo-meta text-[#75869D]">Total Funded Reserves</p>
          <p className="mt-1 tabular-nums text-xl font-semibold text-[#1265C8]">
            KES {taskStats.fundedKes.toLocaleString()}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="typo-meta text-[#75869D]">Pending Review / Reported</p>
          <p className="mt-1 tabular-nums text-xl font-semibold text-[#E6A23C]">
            {taskStats.pending} / {taskStats.reported}
          </p>
        </div>
      </div>

      {subId === 'create_manage_jobs' ? (
        <div className="space-y-6">
          {canCreateJob || (canEditJob && editingJobId) ? (
            <form
              onSubmit={handleSaveJobSubmit}
              className="bg-white border border-slate-200 rounded-lg p-6 space-y-5"
            >
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <div>
                  <h2 className="typo-card-heading text-[#172B46]">
                    {editingJobId ? `Edit Managed Job (${editingJobId})` : 'Create & Configure New Job'}
                  </h2>
                  <p className="typo-meta text-[#75869D] mt-0.5">
                    Define job scope, client linkage, flexible payment arrangement, advance split, and approval rules.
                  </p>
                </div>
                {editingJobId ? (
                  <button
                    type="button"
                    onClick={resetJobForm}
                    className="px-3 py-1.5 typo-meta font-medium text-[#172B46] bg-slate-100 rounded-md"
                  >
                    Switch to New Job
                  </button>
                ) : null}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="md:col-span-2">
                  <label className="block typo-label text-[#172B46] mb-1">Job Title</label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    value={jobTitle}
                    onChange={(e) => setJobTitle(e.target.value)}
                    placeholder="e.g. Q4 Market Research & Data Labeling Batch"
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md focus:outline-none focus:border-[#1265C8]"
                  />
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Category</label>
                  <input
                    type="text"
                    required
                    list="swas-job-categories"
                    value={jobCategory}
                    onChange={(e) => setJobCategory(e.target.value)}
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                  <datalist id="swas-job-categories">
                    {categories.map((c) => (
                      <option key={c.categoryId} value={c.name} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Client / Owner</label>
                  <select
                    value={jobClientId}
                    onChange={(e) => setJobClientId(e.target.value)}
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                  >
                    <option value="platform_swas">SWAS TASKS Managed Operations (Internal / Team)</option>
                    {clients.map((c) => (
                      <option key={c.clientId} value={c.clientId}>
                        {c.companyName || c.name} ({c.email})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Total Job Budget (KES)</label>
                  <input
                    type="number"
                    required
                    min={50}
                    value={jobBudgetKes}
                    onChange={(e) => {
                      const val = e.target.value;
                      setJobBudgetKes(val);
                      if (jobArrangement === 'advance_before_work') {
                        setJobAdvanceKes(val);
                      } else if (jobArrangement === 'advance_and_balance') {
                        setJobAdvanceKes(String(Math.round(Number(val || 0) * 0.4)));
                      }
                      if (!editingJobId && fundImmediately) {
                        setImmediateFundKes(val);
                      }
                    }}
                    className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md"
                  />
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Deadline</label>
                  <input
                    type="date"
                    value={jobDeadline}
                    onChange={(e) => setJobDeadline(e.target.value)}
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Allocation Mode</label>
                  <select
                    value={jobAllocationMode}
                    onChange={(e) =>
                      setJobAllocationMode(e.target.value as 'open_bidding' | 'individual' | 'team')
                    }
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                  >
                    <option value="open_bidding">Open Bidding (Published to Workers)</option>
                    <option value="individual">Direct Individual Worker Allocation</option>
                    <option value="team">Managed Team Allocation</option>
                  </select>
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Publication Status</label>
                  <select
                    value={jobStatus}
                    onChange={(e) =>
                      setJobStatus(
                        e.target.value as
                          | 'draft'
                          | 'pending'
                          | 'published'
                          | 'open_for_proposals'
                          | 'active'
                      )
                    }
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                  >
                    <option value="published">Published (Visible on Marketplace)</option>
                    <option value="open_for_proposals">Open for Proposals</option>
                    <option value="active">Active (In Allocation / Execution)</option>
                    <option value="draft">Draft (Internal Preparation)</option>
                    <option value="pending">Pending Moderation</option>
                  </select>
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Expected Completion Period</label>
                  <input
                    type="text"
                    value={jobExpectedPeriod}
                    onChange={(e) => setJobExpectedPeriod(e.target.value)}
                    placeholder="e.g. 5–7 business days"
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Expected Delivery Format</label>
                  <input
                    type="text"
                    value={jobDeliveryFormat}
                    onChange={(e) => setJobDeliveryFormat(e.target.value)}
                    placeholder="e.g. PDF report + Excel dataset"
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>

                {jobAllocationMode === 'team' ? (
                  <div className="md:col-span-2">
                    <label className="block typo-label text-[#172B46] mb-1">Assigned Team Label</label>
                    <input
                      type="text"
                      value={jobTeamName}
                      onChange={(e) => setJobTeamName(e.target.value)}
                      placeholder="e.g. Nairobi Data Operations Squad"
                      className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                    />
                  </div>
                ) : null}

                <div className="md:col-span-2">
                  <label className="block typo-label text-[#172B46] mb-1">Required Skills (comma-separated)</label>
                  <input
                    type="text"
                    value={jobSkillsText}
                    onChange={(e) => setJobSkillsText(e.target.value)}
                    placeholder="Data Entry, Research, Excel, Quality Assurance"
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="block typo-label text-[#172B46] mb-1">Required Qualifications &amp; Documents</label>
                  <input
                    type="text"
                    value={jobRequiredQuals}
                    onChange={(e) => setJobRequiredQuals(e.target.value)}
                    placeholder="e.g. Prior research portfolio, SPSS/Excel proficiency, or CPA certificate"
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="block typo-label text-[#172B46] mb-1">Job Scope &amp; Deliverables</label>
                  <textarea
                    rows={3}
                    required
                    minLength={5}
                    value={jobDescription}
                    onChange={(e) => setJobDescription(e.target.value)}
                    placeholder="Describe deliverables, milestones, quality standards, and submission format..."
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="block typo-label text-[#172B46] mb-1">Additional Instructions (Optional)</label>
                  <input
                    type="text"
                    value={jobAdditionalNotes}
                    onChange={(e) => setJobAdditionalNotes(e.target.value)}
                    placeholder="Confidentiality, citation style, or special review guidelines..."
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              {/* Flexible Payment Terms Panel */}
              <div className="p-4 rounded-lg bg-[#F3F6FA] border border-slate-200 space-y-4">
                <div>
                  <h3 className="typo-card-heading text-[#172B46]">Flexible Payment Terms &amp; Approval Gate</h3>
                  <p className="typo-meta text-[#75869D]">
                    Choose when worker funds can be released and enforce work-approval preconditions.
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {(
                    [
                      {
                        id: 'post_approval' as PaymentArrangement,
                        title: 'After Work Completion & Approval',
                        hint: 'KES 0 advance. Full payout unlocked only after work review.',
                      },
                      {
                        id: 'advance_before_work' as PaymentArrangement,
                        title: 'Advance Payment Before Work',
                        hint: 'Upfront mobilization advance before execution begins.',
                      },
                      {
                        id: 'advance_and_balance' as PaymentArrangement,
                        title: 'Advance + Post-Approval Balance',
                        hint: 'Split upfront advance and milestone completion balance.',
                      },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setJobArrangement(opt.id);
                        const budget = Math.max(0, Math.round(Number(jobBudgetKes || 0)));
                        if (opt.id === 'post_approval') setJobAdvanceKes('0');
                        else if (opt.id === 'advance_before_work') setJobAdvanceKes(String(budget));
                        else setJobAdvanceKes(String(Math.round(budget * 0.4)));
                      }}
                      className={`p-3 rounded-md border text-left transition-colors ${
                        jobArrangement === opt.id
                          ? 'border-[#1265C8] bg-white shadow-xs'
                          : 'border-slate-200 bg-white/60 hover:bg-white'
                      }`}
                    >
                      <p className="typo-meta font-semibold text-[#172B46]">{opt.title}</p>
                      <p className="typo-small text-[#75869D] mt-0.5">{opt.hint}</p>
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
                  <div>
                    <label className="block typo-label text-[#172B46] mb-1">Advance Amount (KES)</label>
                    <input
                      type="number"
                      min={0}
                      max={Number(jobBudgetKes || 0)}
                      disabled={jobArrangement === 'post_approval'}
                      value={jobArrangement === 'post_approval' ? '0' : jobAdvanceKes}
                      onChange={(e) => setJobAdvanceKes(e.target.value)}
                      className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md bg-white disabled:bg-slate-100"
                    />
                  </div>
                  <div className="p-2.5 rounded-md bg-white border border-slate-200">
                    <p className="typo-small text-[#75869D]">Remaining Balance on Completion</p>
                    <p className="typo-body font-semibold tabular-nums text-[#15966B]">
                      KES {computedTermsPreview.balance.toLocaleString()}
                    </p>
                  </div>
                  <label className="flex items-center gap-2 p-2.5 rounded-md bg-white border border-slate-200 cursor-pointer typo-meta text-[#172B46]">
                    <input
                      type="checkbox"
                      checked={jobApprovalRequired}
                      onChange={(e) => setJobApprovalRequired(e.target.checked)}
                    />
                    <span>Require supervisor/client approval before balance release</span>
                  </label>
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">
                    Payment Conditions &amp; Milestone Notes
                  </label>
                  <input
                    type="text"
                    value={jobPaymentConditions}
                    onChange={(e) => setJobPaymentConditions(e.target.value)}
                    placeholder="e.g. 40% advance upon allocation; remaining 60% upon QA sign-off and spreadsheet verification."
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                  />
                </div>
              </div>

              {/* Optional Immediate Funding — Finance / Job.fund Authorized Only */}
              {!editingJobId && canFundJob ? (
                <div className="p-4 rounded-lg bg-emerald-50/50 border border-emerald-200 space-y-3">
                  <label className="flex items-center gap-2 cursor-pointer typo-meta font-semibold text-[#172B46]">
                    <input
                      type="checkbox"
                      checked={fundImmediately}
                      onChange={(e) => {
                        setFundImmediately(e.target.checked);
                        if (e.target.checked && (!immediateFundKes || immediateFundKes === '0')) {
                          setImmediateFundKes(jobBudgetKes);
                        }
                      }}
                    />
                    <span>Fund job reserve immediately upon creation (Finance Control)</span>
                  </label>
                  {fundImmediately ? (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                      <div>
                        <label className="block typo-small font-medium text-[#172B46] mb-1">
                          Funding Amount (KES)
                        </label>
                        <input
                          type="number"
                          min={1}
                          value={immediateFundKes}
                          onChange={(e) => setImmediateFundKes(e.target.value)}
                          className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md bg-white"
                        />
                      </div>
                      <div>
                        <label className="block typo-small font-medium text-[#172B46] mb-1">
                          Funding Source
                        </label>
                        <select
                          value={immediateFundSource}
                          onChange={(e) =>
                            setImmediateFundSource(
                              e.target.value as
                                | 'platform_reserve'
                                | 'client_wallet'
                                | 'mpesa'
                                | 'bank_transfer'
                            )
                          }
                          className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                        >
                          <option value="platform_reserve">Platform Reserve</option>
                          <option value="client_wallet">Client Wallet</option>
                          <option value="mpesa">M-Pesa</option>
                          <option value="bank_transfer">Bank Transfer</option>
                        </select>
                      </div>
                      <div>
                        <label className="block typo-small font-medium text-[#172B46] mb-1">
                          Payment Reference
                        </label>
                        <input
                          type="text"
                          value={immediateFundRef}
                          onChange={(e) => setImmediateFundRef(e.target.value)}
                          placeholder="e.g. MPESA-REF-8921"
                          className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="flex justify-end gap-3 pt-2 border-t border-slate-200">
                {editingJobId ? (
                  <button
                    type="button"
                    onClick={resetJobForm}
                    className="px-4 py-2 typo-button text-[#172B46] bg-slate-100 rounded-md"
                  >
                    Cancel Edit
                  </button>
                ) : null}
                <button
                  type="submit"
                  disabled={jobBusy}
                  className="inline-flex items-center gap-2 px-5 py-2.5 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-60"
                >
                  <Briefcase className="w-4 h-4" />
                  {jobBusy
                    ? 'Saving Job...'
                    : editingJobId
                    ? 'Save Job Updates'
                    : 'Create & Save Job'}
                </button>
              </div>
            </form>
          ) : (
            <div className="p-4 rounded-md bg-amber-50 border border-amber-200 typo-meta text-[#B7791F]">
              Read-only job view. Creating or editing jobs requires <code>job.create</code> or <code>job.edit</code> permission.
            </div>
          )}

          {/* Managed Jobs Ledger with Quick Edit / Fund / Allocate */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="typo-card-heading text-[#172B46]">Jobs, Payment Terms &amp; Funding Status</h2>
                <p className="typo-meta text-[#75869D]">
                  Live Firestore jobs showing payment arrangement, funding reserves, and assigned workforce status.
                </p>
              </div>
              <span className="typo-meta text-[#75869D] tabular-nums">
                {jobFundingRecords.length} funding records
              </span>
            </div>
            {managedPagination.pagedItems.length === 0 ? (
              <EmptyState
                title="No Jobs Created Yet"
                description="Create a job above to configure payment terms, funding, and worker allocation."
              />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full typo-table">
                    <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                      <tr>
                        <th className="px-4 py-3 font-medium">Job &amp; Client</th>
                        <th className="px-4 py-3 font-medium">Payment Terms</th>
                        <th className="px-4 py-3 font-medium text-right">Budget / Funded</th>
                        <th className="px-4 py-3 font-medium">Funding</th>
                        <th className="px-4 py-3 font-medium">Status</th>
                        <th className="px-4 py-3 font-medium text-right">Controls</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {managedPagination.pagedItems.map((t) => {
                        const jobAsgs = assignments.filter((a) => a.taskId === t.taskId);
                        return (
                          <tr key={t.taskId} className="hover:bg-slate-50">
                            <td className="px-4 py-3">
                              <button
                                type="button"
                                onClick={() => setSelectedTask(t)}
                                className="font-medium text-[#172B46] hover:text-[#1265C8] text-left"
                              >
                                {t.title}
                              </button>
                              <p className="typo-small text-[#75869D]">
                                {t.clientName || t.clientId} · {t.category} · {jobAsgs.length} assignment(s)
                              </p>
                            </td>
                            <td className="px-4 py-3 typo-meta">
                              <p className="font-medium text-[#172B46]">
                                {formatArrangementLabel(t.paymentArrangement)}
                              </p>
                              <p className="typo-small tabular-nums text-[#75869D]">
                                Adv: KES {Number(t.advanceAmountKes || 0).toLocaleString()} · Bal: KES{' '}
                                {Number(t.remainingBalanceKes ?? t.budgetKes).toLocaleString()}
                              </p>
                            </td>
                            <td className="px-4 py-3 text-right tabular-nums">
                              <p className="font-medium text-[#172B46]">
                                KES {Number(t.budgetKes).toLocaleString()}
                              </p>
                              <p className="typo-small text-[#15966B]">
                                Funded: KES {Number(t.fundedAmountKes || 0).toLocaleString()}
                              </p>
                            </td>
                            <td className="px-4 py-3">
                              <StatusText status={t.fundingStatus || 'unfunded'} />
                            </td>
                            <td className="px-4 py-3">
                              <StatusText status={t.status} />
                            </td>
                            <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                              {canEditJob ? (
                                <button
                                  type="button"
                                  onClick={() => loadJobIntoEditor(t)}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-[#1265C8] hover:underline"
                                >
                                  <Edit3 className="w-3 h-3" />
                                  Edit
                                </button>
                              ) : null}
                              {canEditJob && (t.status === 'published' || t.status === 'open_for_proposals') ? (
                                <button
                                  type="button"
                                  disabled={jobBusy}
                                  onClick={() => void handleToggleApplications(t, 'pause')}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-[#E6A23C] hover:underline"
                                >
                                  <PauseCircle className="w-3 h-3" />
                                  Pause
                                </button>
                              ) : null}
                              {canEditJob && (t.status === 'paused' || t.applicationsPaused) ? (
                                <button
                                  type="button"
                                  disabled={jobBusy}
                                  onClick={() => void handleToggleApplications(t, 'resume')}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-[#15966B] hover:underline"
                                >
                                  <PlayCircle className="w-3 h-3" />
                                  Resume
                                </button>
                              ) : null}
                              {canEditJob &&
                              ['published', 'open_for_proposals', 'paused'].includes(t.status) ? (
                                <button
                                  type="button"
                                  disabled={jobBusy}
                                  onClick={() => void handleToggleApplications(t, 'close')}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-[#D34552] hover:underline"
                                >
                                  <Lock className="w-3 h-3" />
                                  Close
                                </button>
                              ) : null}
                              {canEditJob &&
                              (t.status === 'closed_for_applications' || t.applicationsClosed) ? (
                                <button
                                  type="button"
                                  disabled={jobBusy}
                                  onClick={() => void handleToggleApplications(t, 'reopen')}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-[#15966B] hover:underline"
                                >
                                  <Unlock className="w-3 h-3" />
                                  Reopen
                                </button>
                              ) : null}
                              {canFundJob ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setFundingTask(t);
                                    const rem = Math.max(
                                      0,
                                      Number(t.budgetKes || 0) - Number(t.fundedAmountKes || 0)
                                    );
                                    setFundAmountKes(String(rem > 0 ? rem : t.budgetKes));
                                    setFundRef(`FND-${Date.now().toString().slice(-6)}`);
                                  }}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-[#15966B] hover:underline"
                                >
                                  <Banknote className="w-3 h-3" />
                                  Fund
                                </button>
                              ) : null}
                              {canAllocateJob ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAllocTask(t);
                                    setAllocType(t.allocationMode === 'team' ? 'team' : 'individual');
                                    setAllocTeamName(t.assignedTeamName || '');
                                    setAllocWorkerUid(activeWorkers[0]?.uid || '');
                                  }}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-[#102B50] hover:underline"
                                >
                                  <UserPlus className="w-3 h-3" />
                                  Allocate
                                </button>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <TablePagination
                  page={managedPagination.page}
                  pageSize={managedPagination.pageSize}
                  totalItems={managedPagination.totalItems}
                  totalPages={managedPagination.totalPages}
                  onPageChange={managedPagination.setPage}
                  onPageSizeChange={managedPagination.setPageSize}
                />
              </>
            )}
          </div>
        </div>
      ) : subId === 'dashboard' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <h2 className="typo-card-heading text-[#172B46]">
              Task Moderation &amp; Job Management Queues
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                { id: 'create_manage_jobs', label: 'Create & Fund Jobs', count: taskStats.total, icon: Briefcase },
                { id: 'pending_tasks', label: 'Pending Approval', count: taskStats.pending, icon: Clock },
                { id: 'reported_tasks', label: 'Reported Tasks', count: taskStats.reported, icon: AlertTriangle },
                { id: 'completed_tasks', label: 'Completed Tasks', count: taskStats.completed, icon: CheckCircle2 },
                { id: 'task_categories', label: 'Active Categories', count: categories.filter((c) => c.active).length, icon: ClipboardList },
              ].map((card) => {
                const Icon = card.icon;
                return (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => onSelectSub(card.id)}
                    className="p-4 rounded-md border border-slate-200 hover:border-[#1265C8] hover:bg-[#E9F2FF]/40 text-left flex items-center justify-between transition-colors"
                  >
                    <div className="flex items-center gap-3">
                      <Icon className="w-4 h-4 text-[#1265C8]" />
                      <div>
                        <p className="typo-body font-medium text-[#172B46]">{card.label}</p>
                        <p className="typo-meta text-[#75869D]">Open workspace</p>
                      </div>
                    </div>
                    <span className="tabular-nums text-lg font-semibold text-[#172B46]">
                      {card.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <h2 className="typo-card-heading text-[#172B46]">Recent Job &amp; Moderation Activity</h2>
            {taskModerationLogs.length === 0 ? (
              <p className="typo-meta text-[#75869D]">No task decisions logged yet.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {taskModerationLogs.map((l) => (
                  <div key={l.eventId} className="py-2.5 typo-meta">
                    <p className="font-medium text-[#172B46]">{l.action}</p>
                    <p className="font-mono text-[#75869D] truncate">{l.affectedRecord}</p>
                    <p className="typo-small tabular-nums text-[#75869D] mt-0.5">
                      {new Date(l.createdAt).toLocaleString()}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : subId === 'task_reports' ? (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <FileBarChart2 className="w-5 h-5 text-[#1265C8]" />
              <div>
                <h2 className="typo-card-heading text-[#172B46]">Task Category &amp; Budget Analytics</h2>
                <p className="typo-meta text-[#75869D]">
                  Total task value:{' '}
                  <span className="tabular-nums font-semibold text-[#172B46]">
                    KES {taskStats.totalBudgetKes.toLocaleString()}
                  </span>{' '}
                  · Funded:{' '}
                  <span className="tabular-nums font-semibold text-[#15966B]">
                    KES {taskStats.fundedKes.toLocaleString()}
                  </span>
                </p>
              </div>
            </div>
            {hasAction('export') ? (
              <button
                type="button"
                onClick={handleExportTasksCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 typo-button text-white bg-[#1265C8] rounded-md"
              >
                <Download className="w-3.5 h-3.5" />
                Export CSV
              </button>
            ) : null}
          </div>

          {categoryBreakdown.length === 0 ? (
            <EmptyState
              title="No Task Analytics Available"
              description="Category and budget breakdowns populate automatically as tasks are posted."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full typo-table">
              <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                <tr>
                  <th className="px-4 py-3 font-medium">Category</th>
                  <th className="px-4 py-3 font-medium text-right">Task Count</th>
                  <th className="px-4 py-3 font-medium text-right">Total Budget (KES)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {categoryBreakdown.map((row) => (
                  <tr key={row.category}>
                    <td className="px-4 py-3 font-medium text-[#172B46]">{row.category}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{row.count}</td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      KES {row.totalBudgetKes.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        </div>
      ) : subId === 'task_categories' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleCreateCategory}
            className="bg-white border border-slate-200 rounded-lg p-5 space-y-4 h-fit"
          >
            <h2 className="typo-card-heading text-[#172B46]">Add Task Category</h2>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Category Name</label>
              <input
                type="text"
                required
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                placeholder="e.g. Data Annotation"
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Minimum Budget (KES)</label>
              <input
                type="number"
                min={0}
                value={catMinBudget}
                onChange={(e) => setCatMinBudget(e.target.value)}
                className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Description</label>
              <textarea
                rows={3}
                value={catDesc}
                onChange={(e) => setCatDesc(e.target.value)}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <button
              type="submit"
              disabled={!hasAction('update')}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-50"
            >
              <Plus className="w-4 h-4" />
              Save Category
            </button>
          </form>

          <div className="lg:col-span-2">
            {categories.length === 0 ? (
              <EmptyState
                title="No Task Categories Configured"
                description="Add your first task category using the form to publish it to the SWAS TASKS marketplace."
              />
            ) : (
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full typo-table">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium">Category</th>
                      <th className="px-4 py-3 font-medium">Slug</th>
                      <th className="px-4 py-3 font-medium">Min Budget</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium text-right">Toggle</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {categories.map((cat) => (
                      <tr key={cat.categoryId}>
                        <td className="px-4 py-3 font-medium text-[#172B46]">{cat.name}</td>
                        <td className="px-4 py-3 font-mono typo-meta text-[#75869D]">{cat.slug}</td>
                        <td className="px-4 py-3 tabular-nums">
                          KES {Number(cat.minBudgetKes || 0).toLocaleString()}
                        </td>
                        <td className="px-4 py-3">
                          <StatusText status={cat.active ? 'active' : 'inactive'} />
                        </td>
                        <td className="px-4 py-3 text-right">
                          {hasAction('update') ? (
                            <button
                              type="button"
                              onClick={() => void handleToggleCategoryActive(cat)}
                              className="typo-meta font-medium text-[#1265C8] hover:underline"
                            >
                              {cat.active ? 'Disable' : 'Enable'}
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-3 flex items-center gap-3">
            <Search className="w-4 h-4 text-[#75869D]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search tasks by title, category, or client..."
              className="flex-1 typo-input text-[#172B46] focus:outline-none"
            />
          </div>

          {filteredTasks.length === 0 ? (
            <EmptyState
              title="No Tasks in This Queue"
              description="No tasks stored in Cloud Firestore match this status filter."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full typo-table">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium">Task Title</th>
                      <th className="px-4 py-3 font-medium">Payment Terms &amp; Funding</th>
                      <th className="px-4 py-3 font-medium text-right">
                        <button
                          type="button"
                          onClick={() => toggleSort('budgetKes')}
                          className="inline-flex items-center gap-1 hover:text-[#172B46]"
                        >
                          <span>Budget (KES)</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="px-4 py-3 font-medium">
                        <button
                          type="button"
                          onClick={() => toggleSort('deadline')}
                          className="inline-flex items-center gap-1 hover:text-[#172B46]"
                        >
                          <span>Deadline</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium text-right">Controls</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {taskPagination.pagedItems.map((t) => (
                      <tr key={t.taskId} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => setSelectedTask(t)}
                            className="font-medium text-[#172B46] hover:text-[#1265C8] text-left"
                          >
                            {t.title}
                          </button>
                          <p className="typo-small text-[#75869D]">
                            {t.category} · {t.clientName || t.clientId}
                          </p>
                        </td>
                        <td className="px-4 py-3 typo-meta">
                          <p className="text-[#172B46] font-medium">
                            {formatArrangementLabel(t.paymentArrangement)}
                          </p>
                          <StatusText status={t.fundingStatus || 'unfunded'} />
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums">
                          <p className="font-medium text-[#172B46]">
                            KES {Number(t.budgetKes).toLocaleString()}
                          </p>
                          {Number(t.fundedAmountKes || 0) > 0 ? (
                            <p className="typo-small text-[#15966B]">
                              Funded: KES {Number(t.fundedAmountKes).toLocaleString()}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 tabular-nums typo-meta text-[#75869D]">
                          {t.deadline ? new Date(t.deadline).toLocaleDateString() : '—'}
                        </td>
                        <td className="px-4 py-3">
                          <StatusText status={t.status} />
                        </td>
                        <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                          {canEditJob ? (
                            <button
                              type="button"
                              onClick={() => loadJobIntoEditor(t)}
                              className="text-xs font-medium text-[#1265C8] hover:underline"
                            >
                              Edit
                            </button>
                          ) : null}
                          {canEditJob && (t.status === 'published' || t.status === 'open_for_proposals') ? (
                            <button
                              type="button"
                              disabled={jobBusy}
                              onClick={() => void handleToggleApplications(t, 'pause')}
                              className="text-xs font-medium text-[#E6A23C] hover:underline"
                            >
                              Pause Apps
                            </button>
                          ) : null}
                          {canEditJob && (t.status === 'paused' || t.applicationsPaused) ? (
                            <button
                              type="button"
                              disabled={jobBusy}
                              onClick={() => void handleToggleApplications(t, 'resume')}
                              className="text-xs font-medium text-[#15966B] hover:underline"
                            >
                              Resume
                            </button>
                          ) : null}
                          {canEditJob && ['published', 'open_for_proposals', 'paused'].includes(t.status) ? (
                            <button
                              type="button"
                              disabled={jobBusy}
                              onClick={() => void handleToggleApplications(t, 'close')}
                              className="text-xs font-medium text-[#D34552] hover:underline"
                            >
                              Close Apps
                            </button>
                          ) : null}
                          {canEditJob && (t.status === 'closed_for_applications' || t.applicationsClosed) ? (
                            <button
                              type="button"
                              disabled={jobBusy}
                              onClick={() => void handleToggleApplications(t, 'reopen')}
                              className="text-xs font-medium text-[#15966B] hover:underline"
                            >
                              Reopen
                            </button>
                          ) : null}
                          {canFundJob ? (
                            <button
                              type="button"
                              onClick={() => {
                                setFundingTask(t);
                                const rem = Math.max(
                                  0,
                                  Number(t.budgetKes || 0) - Number(t.fundedAmountKes || 0)
                                );
                                setFundAmountKes(String(rem > 0 ? rem : t.budgetKes));
                                setFundRef(`FND-${Date.now().toString().slice(-6)}`);
                              }}
                              className="text-xs font-medium text-[#15966B] hover:underline"
                            >
                              Fund
                            </button>
                          ) : null}
                          {canAllocateJob ? (
                            <button
                              type="button"
                              onClick={() => {
                                setAllocTask(t);
                                setAllocType(t.allocationMode === 'team' ? 'team' : 'individual');
                                setAllocTeamName(t.assignedTeamName || '');
                                setAllocWorkerUid(activeWorkers[0]?.uid || '');
                              }}
                              className="text-xs font-medium text-[#102B50] hover:underline"
                            >
                              Allocate
                            </button>
                          ) : null}
                          {hasAction('approve') &&
                          (t.status === 'pending' || t.status === 'reported' || t.status === 'draft') ? (
                            <button
                              type="button"
                              onClick={() => handleModerate(t, 'published', 'Approve & Publish')}
                              className="text-xs font-medium text-[#15966B] hover:underline"
                            >
                              Publish
                            </button>
                          ) : null}
                          {hasAction('update') && t.status !== 'rejected' && t.status !== 'removed' ? (
                            <button
                              type="button"
                              onClick={() => handleModerate(t, 'rejected', 'Reject Task', true)}
                              className="text-xs font-medium text-[#E6A23C] hover:underline"
                            >
                              Reject
                            </button>
                          ) : null}
                          {hasAction('update') && t.status !== 'removed' ? (
                            <button
                              type="button"
                              onClick={() => handleModerate(t, 'removed', 'Remove Task', true)}
                              className="text-xs font-medium text-[#D34552] hover:underline"
                            >
                              Remove
                            </button>
                          ) : null}
                          {canEmail
                            ? (() => {
                                const clientRec = clients.find(
                                  (c) => c.clientId === t.clientId || c.ownerUid === t.clientId
                                );
                                if (!clientRec?.email) return null;
                                return (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEmailSubjectDefault(`SWAS TASKS – Task Update: ${t.title}`);
                                      setEmailTarget({
                                        name: clientRec.name,
                                        email: clientRec.email,
                                        uid: clientRec.ownerUid || clientRec.clientId,
                                        recipientType: 'client',
                                        sourceRecord: `tasks/${t.taskId}`,
                                        vars: {
                                          client_name: clientRec.name,
                                          first_name: clientRec.name.split(' ')[0] || clientRec.name,
                                          email: clientRec.email,
                                          account_id: clientRec.clientId,
                                        },
                                      });
                                    }}
                                    className="inline-flex items-center gap-1 text-xs font-medium text-[#1265C8] hover:underline"
                                  >
                                    <Mail className="w-3 h-3" />
                                    Email
                                  </button>
                                );
                              })()
                            : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <TablePagination
                page={taskPagination.page}
                pageSize={taskPagination.pageSize}
                totalItems={taskPagination.totalItems}
                totalPages={taskPagination.totalPages}
                onPageChange={taskPagination.setPage}
                onPageSizeChange={taskPagination.setPageSize}
              />
            </div>
          )}
        </div>
      )}

      {/* Selected Task Detail Drawer */}
      {selectedTask ? (
        <div className="fixed inset-0 z-40 bg-slate-900/40 flex justify-end">
          <div className="bg-white w-full max-w-lg h-full overflow-y-auto p-6 border-l border-slate-200 flex flex-col justify-between">
            <div>
              <div className="flex items-start justify-between border-b border-slate-200 pb-4">
                <div>
                  <h3 className="typo-section-heading text-[#172B46]">{selectedTask.title}</h3>
                  <p className="typo-meta font-mono text-[#75869D]">{selectedTask.taskId}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedTask(null)}
                  className="p-1 text-[#75869D] hover:text-[#172B46]"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <dl className="mt-4 space-y-2 typo-meta border-b border-slate-100 pb-4">
                <div className="flex justify-between">
                  <dt className="text-[#75869D]">Category</dt>
                  <dd className="font-medium text-[#172B46]">{selectedTask.category}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#75869D]">Budget</dt>
                  <dd className="tabular-nums font-medium text-[#172B46]">
                    KES {Number(selectedTask.budgetKes).toLocaleString()}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#75869D]">Funded Amount</dt>
                  <dd className="tabular-nums font-medium text-[#15966B]">
                    KES {Number(selectedTask.fundedAmountKes || 0).toLocaleString()}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#75869D]">Funding Status</dt>
                  <dd>
                    <StatusText status={selectedTask.fundingStatus || 'unfunded'} />
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#75869D]">Payment Arrangement</dt>
                  <dd className="font-medium text-[#172B46]">
                    {formatArrangementLabel(selectedTask.paymentArrangement)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#75869D]">Advance / Balance</dt>
                  <dd className="tabular-nums text-[#172B46]">
                    KES {Number(selectedTask.advanceAmountKes || 0).toLocaleString()} / KES{' '}
                    {Number(selectedTask.remainingBalanceKes ?? selectedTask.budgetKes).toLocaleString()}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-[#75869D]">Status</dt>
                  <dd>
                    <StatusText status={selectedTask.status} />
                  </dd>
                </div>
              </dl>
              <div className="mt-4 space-y-3 typo-body">
                <p className="text-[#172B46] whitespace-pre-wrap">
                  {selectedTask.description || 'No description provided.'}
                </p>
                {selectedTask.expectedCompletionPeriod ? (
                  <div className="p-2.5 rounded bg-[#F3F6FA] border border-slate-200 typo-meta text-[#172B46]">
                    Expected Completion Period: {selectedTask.expectedCompletionPeriod}
                  </div>
                ) : null}
                {selectedTask.requiredQualifications ? (
                  <div className="p-2.5 rounded bg-[#F3F6FA] border border-slate-200 typo-meta text-[#172B46]">
                    Required Qualifications: {selectedTask.requiredQualifications}
                  </div>
                ) : null}
                {selectedTask.expectedDeliveryFormat ? (
                  <div className="p-2.5 rounded bg-[#F3F6FA] border border-slate-200 typo-meta text-[#172B46]">
                    Expected Delivery Format: {selectedTask.expectedDeliveryFormat}
                  </div>
                ) : null}
                {selectedTask.additionalInstructions ? (
                  <div className="p-2.5 rounded bg-[#F3F6FA] border border-slate-200 typo-meta text-[#172B46] whitespace-pre-wrap">
                    Additional Instructions: {selectedTask.additionalInstructions}
                  </div>
                ) : null}
                {typeof selectedTask.proposalCount === 'number' ? (
                  <div className="p-2.5 rounded bg-[#F3F6FA] border border-slate-200 typo-meta text-[#172B46]">
                    Structured Proposals Received: {selectedTask.proposalCount}
                  </div>
                ) : null}
                {selectedTask.paymentConditions ? (
                  <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200 typo-meta text-[#172B46]">
                    Payment Conditions: {selectedTask.paymentConditions}
                  </div>
                ) : null}
                {selectedTask.reportReason ? (
                  <div className="p-3 rounded bg-red-50 border border-red-200 typo-meta text-[#D34552]">
                    Report Reason: {selectedTask.reportReason}
                  </div>
                ) : null}
                {selectedTask.moderationNotes ? (
                  <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200 typo-meta text-[#172B46]">
                    Moderation Note: {selectedTask.moderationNotes}
                  </div>
                ) : null}

                <div className="pt-2">
                  <DocumentManagerPanel
                    taskId={selectedTask.taskId}
                    category="task_reference"
                    documents={selectedTaskDocs}
                    canUpload={canEditJob}
                    canReplace={canEditJob}
                    title="Task Reference Documents"
                    onDocumentsChange={setSelectedTaskDocs}
                  />
                </div>
              </div>
            </div>

            <div className="pt-4 mt-6 border-t border-slate-200 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  const ok = await copyUniversalLinkToClipboard(buildPublicTaskUrl(selectedTask.taskId));
                  if (ok) {
                    setCopiedTaskId(selectedTask.taskId);
                    window.setTimeout(() => setCopiedTaskId(null), 2000);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 typo-button text-[#172B46] bg-[#F3F6FA] border border-slate-200 hover:bg-[#E9F2FF] rounded-md"
              >
                <Copy className="w-3.5 h-3.5 text-[#1265C8]" />
                {copiedTaskId === selectedTask.taskId ? 'Link Copied' : 'Copy Universal Link'}
              </button>
              {(() => {
                const linkedAssignment = assignments.find((a) => a.taskId === selectedTask.taskId);
                if (!linkedAssignment) return null;
                return (
                  <button
                    type="button"
                    onClick={() => {
                      setWorkspaceAssignmentId(linkedAssignment.assignmentId);
                      setSelectedTask(null);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 typo-button text-white bg-[#102B50] hover:bg-[#1265C8] rounded-md"
                  >
                    <ClipboardList className="w-3.5 h-3.5" />
                    Open Delivery Workspace
                  </button>
                );
              })()}
              {canEditJob ? (
                <button
                  type="button"
                  onClick={() => {
                    const target = selectedTask;
                    setSelectedTask(null);
                    loadJobIntoEditor(target);
                  }}
                  className="px-3 py-2 typo-button text-white bg-[#1265C8] rounded-md"
                >
                  Edit Job
                </button>
              ) : null}
              {canEditJob && (selectedTask.status === 'published' || selectedTask.status === 'open_for_proposals') ? (
                <button
                  type="button"
                  disabled={jobBusy}
                  onClick={() => void handleToggleApplications(selectedTask, 'pause')}
                  className="px-3 py-2 typo-button text-white bg-[#E6A23C] rounded-md"
                >
                  Pause Applications
                </button>
              ) : null}
              {canEditJob && (selectedTask.status === 'paused' || selectedTask.applicationsPaused) ? (
                <button
                  type="button"
                  disabled={jobBusy}
                  onClick={() => void handleToggleApplications(selectedTask, 'resume')}
                  className="px-3 py-2 typo-button text-white bg-[#15966B] rounded-md"
                >
                  Resume Applications
                </button>
              ) : null}
              {canEditJob && ['published', 'open_for_proposals', 'paused'].includes(selectedTask.status) ? (
                <button
                  type="button"
                  disabled={jobBusy}
                  onClick={() => void handleToggleApplications(selectedTask, 'close')}
                  className="px-3 py-2 typo-button text-white bg-[#D34552] rounded-md"
                >
                  Close Applications
                </button>
              ) : null}
              {canEditJob && (selectedTask.status === 'closed_for_applications' || selectedTask.applicationsClosed) ? (
                <button
                  type="button"
                  disabled={jobBusy}
                  onClick={() => void handleToggleApplications(selectedTask, 'reopen')}
                  className="px-3 py-2 typo-button text-white bg-[#15966B] rounded-md"
                >
                  Reopen Applications
                </button>
              ) : null}
              {canFundJob ? (
                <button
                  type="button"
                  onClick={() => {
                    const target = selectedTask;
                    setSelectedTask(null);
                    setFundingTask(target);
                    const rem = Math.max(
                      0,
                      Number(target.budgetKes || 0) - Number(target.fundedAmountKes || 0)
                    );
                    setFundAmountKes(String(rem > 0 ? rem : target.budgetKes));
                    setFundRef(`FND-${Date.now().toString().slice(-6)}`);
                  }}
                  className="px-3 py-2 typo-button text-white bg-[#15966B] rounded-md"
                >
                  Fund Job
                </button>
              ) : null}
              {hasAction('approve') && !['published', 'open_for_proposals'].includes(selectedTask.status) ? (
                <button
                  type="button"
                  onClick={() => handleModerate(selectedTask, 'published', 'Approve & Publish')}
                  className="px-3 py-2 typo-button text-white bg-[#15966B] rounded-md"
                >
                  Publish
                </button>
              ) : null}
              {hasAction('update') && selectedTask.status !== 'rejected' ? (
                <button
                  type="button"
                  onClick={() => handleModerate(selectedTask, 'rejected', 'Reject Task', true)}
                  className="px-3 py-2 typo-button text-white bg-[#E6A23C] rounded-md"
                >
                  Reject
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {/* Fund Job Modal (Finance / job.fund Only) */}
      {fundingTask && canFundJob ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleFundJobSubmit}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="typo-section-heading text-[#172B46]">Fund Job Reserve</h3>
              <button
                type="button"
                onClick={() => setFundingTask(null)}
                className="text-[#75869D] hover:text-[#172B46]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200 typo-meta space-y-0.5">
              <p className="font-semibold text-[#172B46]">{fundingTask.title}</p>
              <p className="text-[#75869D]">
                Budget: KES {Number(fundingTask.budgetKes).toLocaleString()} · Currently Funded: KES{' '}
                {Number(fundingTask.fundedAmountKes || 0).toLocaleString()}
              </p>
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Amount (KES)</label>
              <input
                type="number"
                required
                min={1}
                value={fundAmountKes}
                onChange={(e) => setFundAmountKes(e.target.value)}
                className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Funding Source</label>
              <select
                value={fundSource}
                onChange={(e) =>
                  setFundSource(
                    e.target.value as 'platform_reserve' | 'client_wallet' | 'mpesa' | 'bank_transfer'
                  )
                }
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
              >
                <option value="platform_reserve">Platform Reserve</option>
                <option value="client_wallet">Client Wallet</option>
                <option value="mpesa">M-Pesa</option>
                <option value="bank_transfer">Bank Transfer</option>
              </select>
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Provider / Ledger Reference</label>
              <input
                type="text"
                required
                value={fundRef}
                onChange={(e) => setFundRef(e.target.value)}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Funding Note (Optional)</label>
              <input
                type="text"
                value={fundNote}
                onChange={(e) => setFundNote(e.target.value)}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setFundingTask(null)}
                className="px-4 py-2 typo-button text-[#172B46] bg-slate-100 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={fundBusy}
                className="px-4 py-2 typo-button text-white bg-[#15966B] hover:bg-[#102B50] rounded-md disabled:opacity-60"
              >
                {fundBusy ? 'Recording...' : 'Record Verified Funding'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Quick Allocate Modal (job.allocate Only) */}
      {allocTask && canAllocateJob ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleQuickAllocateSubmit}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="typo-section-heading text-[#172B46]">Allocate Job to Worker / Team</h3>
              <button
                type="button"
                onClick={() => setAllocTask(null)}
                className="text-[#75869D] hover:text-[#172B46]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200 typo-meta space-y-0.5">
              <p className="font-semibold text-[#172B46]">{allocTask.title}</p>
              <p className="text-[#75869D]">
                KES {Number(allocTask.budgetKes).toLocaleString()} ·{' '}
                {formatArrangementLabel(allocTask.paymentArrangement)}
              </p>
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Allocation Type</label>
              <select
                value={allocType}
                onChange={(e) => setAllocType(e.target.value as 'individual' | 'team')}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
              >
                <option value="individual">Individual Worker</option>
                <option value="team">Team Allocation (Lead + Members)</option>
              </select>
            </div>
            {allocType === 'team' ? (
              <div>
                <label className="block typo-label text-[#172B46] mb-1">Team Name</label>
                <input
                  type="text"
                  value={allocTeamName}
                  onChange={(e) => setAllocTeamName(e.target.value)}
                  placeholder="e.g. Research Delivery Squad"
                  className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                />
              </div>
            ) : null}
            <div>
              <label className="block typo-label text-[#172B46] mb-1">
                {allocType === 'team' ? 'Team Lead Worker' : 'Select Active Worker'}
              </label>
              <select
                required
                value={allocWorkerUid}
                onChange={(e) => setAllocWorkerUid(e.target.value)}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
              >
                <option value="">Choose worker...</option>
                {activeWorkers.map((w) => (
                  <option key={w.uid} value={w.uid}>
                    {w.fullName} ({w.email})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Allocation Note</label>
              <input
                type="text"
                value={allocNote}
                onChange={(e) => setAllocNote(e.target.value)}
                placeholder="Instructions or kickoff notes..."
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setAllocTask(null)}
                className="px-4 py-2 typo-button text-[#172B46] bg-slate-100 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={allocBusy || !allocWorkerUid}
                className="px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-60"
              >
                {allocBusy ? 'Allocating...' : 'Confirm Allocation'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {confirmState ? (
        <ConfirmModal
          open={confirmState.open}
          title={confirmState.title}
          description={confirmState.description}
          danger={confirmState.danger}
          requireReason={confirmState.requireReason}
          onCancel={() => setConfirmState(null)}
          onConfirm={confirmState.onConfirm}
        />
      ) : null}

      <DepartmentEmailModal
        open={Boolean(emailTarget)}
        onClose={() => setEmailTarget(null)}
        department="task_monitoring"
        initialRecipient={emailTarget}
        defaultSubject={emailSubjectDefault}
        templates={emailTemplates}
      />

      {workspaceAssignmentId ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-[#F7F9FC] border border-slate-200 rounded-xl w-full max-w-5xl max-h-[90vh] overflow-y-auto p-5">
            <TaskWorkspaceView
              assignmentId={workspaceAssignmentId}
              viewerRoleOverride="staff"
              onBack={() => setWorkspaceAssignmentId(null)}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
