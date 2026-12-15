import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRightLeft,
  Award,
  Bell,
  Bookmark,
  Briefcase,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  FileCheck2,
  Gavel,
  HelpCircle,
  Home,
  LayoutDashboard,
  Lock,
  LogOut,
  Megaphone,
  Menu,
  MessageSquare,
  Paperclip,
  Play,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Upload,
  Wallet,
  X,
} from 'lucide-react';
import { buildPublicTaskUrl, OFFICIAL_PLATFORM_EMAIL } from '../../config/platformIdentity';
import { useAuth } from '../../context/AuthContext';
import type { PolicyDocument } from '../../data/policies';
import {
  COUNTRY_DIAL_OPTIONS,
  normalizeInternationalPhone,
  sanitizeDialCode,
} from '../../lib/phone';
import { copyUniversalLinkToClipboard } from '../../lib/universalLinks';

const WORKER_POLICY_TITLES: Record<string, string> = {
  'workplace-operating-rules': 'Workplace Operating Rules',
  earnings: 'Earnings Policy',
  'withdrawal-governance': 'Withdrawal Governance Policy',
  'user-conduct': 'User Conduct Policy',
};
import {
  fetchMarketplaceDocuments,
  fetchMarketplaceProposals,
  markNotificationRead,
  openMarketplaceDispute,
  requestWorkerWithdrawal,
  respondToBid,
  sendMarketplaceMessage,
  startAssignmentWork,
  submitAssignmentWork,
  submitMarketplaceTicket,
  submitStructuredProposal,
  subscribeFilteredCollection,
  updateAssignmentWorkspaceStatus,
  updatePublicProfile,
  updateStructuredProposal,
} from '../../services/firestoreService';
import type {
  AdminNotification,
  Announcement,
  AssignmentRecord,
  BidRecord,
  DisputeRecord,
  MarketplaceMessage,
  PaymentArrangement,
  SupportTicket,
  TaskCategory,
  TaskDocumentRecord,
  TaskProposal,
  TaskRecord,
  TransactionRecord,
  WalletRecord,
  WithdrawalRequest,
  WorkSubmission,
} from '../../types/admin';
import { NotificationPreferencesCard } from '../common/NotificationPreferencesCard';
import { WhatsAppSupportWidget } from '../common/WhatsAppSupportWidget';
import { QuickPolicyModal } from '../public/PolicyModalsAndLibrary';
import { DocumentManagerPanel } from './DocumentManagerPanel';
import { TaskWorkspaceView } from './TaskWorkspaceView';

export type WorkerTab =
  | 'overview'
  | 'find_tasks'
  | 'saved_tasks'
  | 'my_bids'
  | 'accepted_proposals'
  | 'assignments'
  | 'active_jobs'
  | 'submissions'
  | 'revision_requests'
  | 'completed'
  | 'wallet'
  | 'messages'
  | 'notifications'
  | 'portfolio'
  | 'support';

interface WorkerDashboardProps {
  initialTab?: WorkerTab;
  onNavigate: (path: string) => void;
}

interface GatewayStatusData {
  paymentGateway?: {
    mpesaConfigured?: boolean;
    mpesaEnvironment?: string;
    mpesaProvider?: string;
    currency?: string;
  };
}

interface PublicConfigSummary {
  settings?: {
    platformFeePercent?: number;
    minWithdrawalKes?: number;
  };
}

const CORE_CATEGORIES = [
  'Data & Research',
  'Content & Copywriting',
  'Design & Media',
  'QA & Testing',
  'Field & Errands',
  'Web & Technical',
];

const WORKER_SIDEBAR_GROUPS: Array<{
  heading: string;
  items: Array<{
    id: WorkerTab;
    label: string;
    path: string;
    icon: React.ComponentType<{ className?: string }>;
  }>;
}> = [
  {
    heading: 'DASHBOARD',
    items: [{ id: 'overview', label: 'Dashboard', path: '/worker/dashboard', icon: LayoutDashboard }],
  },
  {
    heading: 'WORKSPACE',
    items: [
      { id: 'find_tasks', label: 'Browse Jobs', path: '/worker/browse-jobs', icon: Search },
      { id: 'saved_tasks', label: 'Saved Tasks', path: '/worker/saved', icon: Bookmark },
      { id: 'my_bids', label: 'My Proposals', path: '/worker/proposals', icon: Gavel },
      {
        id: 'accepted_proposals',
        label: 'Accepted Proposals',
        path: '/worker/accepted-proposals',
        icon: CheckCircle2,
      },
      { id: 'assignments', label: 'My Assignments', path: '/worker/assignments', icon: ClipboardList },
      { id: 'active_jobs', label: 'Active Jobs', path: '/worker/active-jobs', icon: Play },
      { id: 'submissions', label: 'Submit Work', path: '/worker/submit-work', icon: Upload },
      {
        id: 'revision_requests',
        label: 'Revision Requests',
        path: '/worker/revision-requests',
        icon: RefreshCw,
      },
      { id: 'completed', label: 'Completed Jobs', path: '/worker/completed-jobs', icon: FileCheck2 },
    ],
  },
  {
    heading: 'FINANCE',
    items: [{ id: 'wallet', label: 'Wallet & Transactions', path: '/worker/wallet', icon: Wallet }],
  },
  {
    heading: 'COMMUNICATION',
    items: [
      { id: 'messages', label: 'SWAS CONNECT', path: '/worker/swas-connect', icon: MessageSquare },
      { id: 'notifications', label: 'Notifications', path: '/worker/notifications', icon: Bell },
      { id: 'support', label: 'WhatsApp Support', path: '/worker/support', icon: HelpCircle },
    ],
  },
  {
    heading: 'ACCOUNT & POLICIES',
    items: [{ id: 'portfolio', label: 'Settings & Profile', path: '/worker/settings', icon: Settings }],
  },
];

const TAB_META: Record<WorkerTab, { section: string; title: string }> = {
  overview: { section: 'Dashboard', title: 'Worker Overview' },
  find_tasks: { section: 'Workspace', title: 'Browse Jobs' },
  saved_tasks: { section: 'Workspace', title: 'Saved Tasks' },
  my_bids: { section: 'Workspace', title: 'My Proposals' },
  accepted_proposals: { section: 'Workspace', title: 'Accepted Proposals' },
  assignments: { section: 'Workspace', title: 'My Assignments' },
  active_jobs: { section: 'Workspace', title: 'Active Jobs' },
  submissions: { section: 'Workspace', title: 'Submit Work & Deliverables' },
  revision_requests: { section: 'Workspace', title: 'Revision Requests' },
  completed: { section: 'Workspace', title: 'Completed Jobs' },
  wallet: { section: 'Finance', title: 'Wallet & Transactions' },
  messages: { section: 'Communication', title: 'SWAS CONNECT' },
  notifications: { section: 'Communication', title: 'Notifications' },
  support: { section: 'Communication', title: 'WhatsApp Support' },
  portfolio: { section: 'Account', title: 'Settings & Profile' },
};

function formatKes(amount: number | undefined | null): string {
  return `KES ${Number(amount || 0).toLocaleString('en-KE')}`;
}

function formatDate(val?: string): string {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return val;
  return d.toLocaleDateString('en-KE', { year: 'numeric', month: 'short', day: 'numeric' });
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

function statusPillClass(status: string): string {
  const s = status.toLowerCase();
  if (
    [
      'published',
      'active',
      'approved',
      'completed',
      'verified',
      'settled',
      'accepted',
      'resolved',
      'funded',
      'fully_funded',
    ].includes(s)
  ) {
    return 'text-[#15966b] bg-[#eaf8f2] border-[#bce8d4]';
  }
  if (
    [
      'pending',
      'submitted',
      'in_progress',
      'under_review',
      'revision_requested',
      'partially_funded',
      'advance_funded',
      'advance_paid',
      'pending_start',
      'corrections_requested',
      'allocated',
    ].includes(s)
  ) {
    return 'text-[#9a6700] bg-[#fff8e6] border-[#f0d590]';
  }
  if (['rejected', 'disputed', 'suspended', 'banned', 'failed', 'cancelled', 'withdrawn'].includes(s)) {
    return 'text-[#d34552] bg-[#fff0f0] border-[#f1c7c7]';
  }
  return 'text-[#42556f] bg-[#f3f6fa] border-[#dce5f0]';
}

function formatPaymentArrangement(arrangement?: PaymentArrangement): string {
  if (arrangement === 'advance_before_work') return 'Advance Before Work';
  if (arrangement === 'advance_and_balance') return 'Advance + Post-Approval Balance';
  return 'After Completion & Approval';
}

function formatTxType(type: string): string {
  if (type === 'advance_payment') return 'Advance Payment';
  if (type === 'balance_payment') return 'Final Balance Payment';
  if (type === 'job_funding') return 'Job Funding';
  return type.replace(/_/g, ' ');
}

export function WorkerDashboard({ initialTab = 'overview', onNavigate }: WorkerDashboardProps) {
  const {
    firebaseUser,
    userProfile,
    isHybridAccount,
    refreshProfile,
    sendResetEmail,
    requestEmailChange,
    logout,
  } = useAuth();
  const uid = firebaseUser?.uid || '';

  const [activeTab, setActiveTab] = useState<WorkerTab>(initialTab);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);

  // Real-time Firestore state + public API tasks
  const [publishedTasks, setPublishedTasks] = useState<TaskRecord[]>([]);
  const [apiMarketplaceTasks, setApiMarketplaceTasks] = useState<TaskRecord[]>([]);
  const [categories, setCategories] = useState<TaskCategory[]>([]);
  const [bids, setBids] = useState<BidRecord[]>([]);
  const [leadAssignments, setLeadAssignments] = useState<AssignmentRecord[]>([]);
  const [teamAssignments, setTeamAssignments] = useState<AssignmentRecord[]>([]);
  const [submissions, setSubmissions] = useState<WorkSubmission[]>([]);
  const [wallets, setWallets] = useState<WalletRecord[]>([]);
  const [transactions, setTransactions] = useState<TransactionRecord[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRequest[]>([]);
  const [disputesOpened, setDisputesOpened] = useState<DisputeRecord[]>([]);
  const [disputesAgainst, setDisputesAgainst] = useState<DisputeRecord[]>([]);
  const [sentMsgs, setSentMsgs] = useState<MarketplaceMessage[]>([]);
  const [recvMsgs, setRecvMsgs] = useState<MarketplaceMessage[]>([]);
  const [notifications, setNotifications] = useState<AdminNotification[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);

  const [gatewayStatus, setGatewayStatus] = useState<GatewayStatusData | null>(null);
  const [publicConfig, setPublicConfig] = useState<PublicConfigSummary | null>(null);
  const [policyModalDoc, setPolicyModalDoc] = useState<PolicyDocument | null>(null);

  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  // Saved task bookmarks (browser preference scoped to uid)
  const [savedTaskIds, setSavedTaskIds] = useState<string[]>([]);

  // Browse filters
  const [taskSearch, setTaskSearch] = useState('');
  const [taskCategoryFilter, setTaskCategoryFilter] = useState('');
  const [minBudgetFilter, setMinBudgetFilter] = useState('');
  const [maxBudgetFilter, setMaxBudgetFilter] = useState('');
  const [skillFilter, setSkillFilter] = useState('');
  const [deadlineBeforeFilter, setDeadlineBeforeFilter] = useState('');
  const [taskSort, setTaskSort] = useState<'newest' | 'budget_desc' | 'budget_asc' | 'deadline_asc'>('newest');
  const [recommendedOnly, setRecommendedOnly] = useState(false);

  // Task detail + reference files modal & workspace view
  const [detailTask, setDetailTask] = useState<TaskRecord | null>(null);
  const [detailTaskDocs, setDetailTaskDocs] = useState<TaskDocumentRecord[]>([]);
  const [copiedTaskId, setCopiedTaskId] = useState<string | null>(null);
  const [activeWorkspaceAssignmentId, setActiveWorkspaceAssignmentId] = useState<string | null>(null);

  // Structured proposals & clarification replies
  const [structuredProposals, setStructuredProposals] = useState<TaskProposal[]>([]);
  const [proposalDocsMap, setProposalDocsMap] = useState<Record<string, TaskDocumentRecord[]>>({});
  const [clarificationDrafts, setClarificationDrafts] = useState<Record<string, string>>({});
  const [bidTask, setBidTask] = useState<TaskRecord | null>(null);
  const [editingProposal, setEditingProposal] = useState<TaskProposal | null>(null);
  const [bidAmount, setBidAmount] = useState('');
  const [bidProposal, setBidProposal] = useState('');
  const [bidExperience, setBidExperience] = useState('');
  const [bidSkillsText, setBidSkillsText] = useState('');
  const [bidDeliveryTime, setBidDeliveryTime] = useState('3 days');
  const [bidComments, setBidComments] = useState('');

  // Deliverable submit state (both modal & dedicated Submit Work tab)
  const [submitAssignment, setSubmitAssignment] = useState<AssignmentRecord | null>(null);
  const [selectedSubmitAssignmentId, setSelectedSubmitAssignmentId] = useState<string>('');
  const [deliverableTitle, setDeliverableTitle] = useState('');
  const [deliverableSummary, setDeliverableSummary] = useState('');
  const [deliverableUrl, setDeliverableUrl] = useState('');
  const [deliverableDocs, setDeliverableDocs] = useState<TaskDocumentRecord[]>([]);

  // Active assignment live progress drafts
  const [progressDrafts, setProgressDrafts] = useState<
    Record<string, { percent: number; note: string }>
  >({});

  // Dispute modal
  const [disputeAssignment, setDisputeAssignment] = useState<AssignmentRecord | null>(null);
  const [disputeReason, setDisputeReason] = useState('');
  const [disputeEvidenceUrl, setDisputeEvidenceUrl] = useState('');

  // Withdrawal form
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [withdrawDestType, setWithdrawDestType] = useState<'mpesa' | 'bank'>('mpesa');
  const [withdrawDestMasked, setWithdrawDestMasked] = useState('');

  // Messaging
  const [selectedAssignmentId, setSelectedAssignmentId] = useState('');
  const [messageBody, setMessageBody] = useState('');

  // Support ticket
  const [ticketSubject, setTicketSubject] = useState('');
  const [ticketPriority, setTicketPriority] = useState<'low' | 'medium' | 'high' | 'urgent'>('medium');
  const [ticketDesc, setTicketDesc] = useState('');

  // Profile & Portfolio
  const [profTitle, setProfTitle] = useState(userProfile?.professionalTitle || '');
  const [profSpec, setProfSpec] = useState(userProfile?.specialization || '');
  const [profExp, setProfExp] = useState(userProfile?.experience || '');
  const [profSkills, setProfSkills] = useState((userProfile?.skills || []).join(', '));
  const [profPortfolio, setProfPortfolio] = useState(userProfile?.portfolioUrl || '');
  const [profDialCode, setProfDialCode] = useState(
    sanitizeDialCode(userProfile?.countryCode || '+254') || '+254'
  );
  const [profPhone, setProfPhone] = useState(userProfile?.phoneNumber || userProfile?.phone || '');
  const [profTown, setProfTown] = useState(userProfile?.town || '');
  const [resetSentMsg, setResetSentMsg] = useState<string | null>(null);
  const [newEmailInput, setNewEmailInput] = useState('');
  const [currentPasswordInput, setCurrentPasswordInput] = useState('');
  const [emailChangeBusy, setEmailChangeBusy] = useState(false);
  const [emailChangeMsg, setEmailChangeMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (
      !mobileMenuOpen &&
      !profileMenuOpen &&
      !bidTask &&
      !editingProposal &&
      !detailTask &&
      !submitAssignment &&
      !disputeAssignment
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
        setProfileMenuOpen(false);
        setBidTask(null);
        setEditingProposal(null);
        setDetailTask(null);
        setSubmitAssignment(null);
        setDisputeAssignment(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen, profileMenuOpen, bidTask, editingProposal, detailTask, submitAssignment, disputeAssignment]);

  useEffect(() => {
    if (!uid) return;
    try {
      const raw = localStorage.getItem(`swas_saved_tasks_${uid}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setSavedTaskIds(parsed.filter((x) => typeof x === 'string'));
      }
    } catch {
      // ignore storage errors
    }
  }, [uid]);

  useEffect(() => {
    setProfTitle(userProfile?.professionalTitle || '');
    setProfSpec(userProfile?.specialization || '');
    setProfExp(userProfile?.experience || '');
    setProfSkills((userProfile?.skills || []).join(', '));
    setProfPortfolio(userProfile?.portfolioUrl || '');
    setProfDialCode(sanitizeDialCode(userProfile?.countryCode || '+254') || '+254');
    setProfPhone(userProfile?.phoneNumber || userProfile?.phone || '');
    setProfTown(userProfile?.town || '');
  }, [userProfile]);

  useEffect(() => {
    fetch('/api/v1/system/gateway-status')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: GatewayStatusData | null) => {
        if (d) setGatewayStatus(d);
      })
      .catch(() => undefined);

    fetch('/api/v1/config/public')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: PublicConfigSummary | null) => {
        if (d) setPublicConfig(d);
      })
      .catch(() => undefined);

    fetch('/api/v1/public/tasks')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { tasks?: TaskRecord[] } | null) => {
        if (d && Array.isArray(d.tasks)) {
          setApiMarketplaceTasks(d.tasks);
        }
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!uid) return;
    const warn = (col: string) => (err: Error) => console.warn(`Worker listener [${col}]:`, err.message);
    const unsubs = [
      subscribeFilteredCollection<TaskRecord>('tasks', [{ field: 'status', op: 'in', value: ['published', 'open_for_proposals'] }], setPublishedTasks, warn('tasks')),
      subscribeFilteredCollection<TaskCategory>('task_categories', [{ field: 'active', op: '==', value: true }], setCategories, warn('task_categories')),
      subscribeFilteredCollection<BidRecord>('bids', [{ field: 'workerUid', op: '==', value: uid }], setBids, warn('bids')),
      subscribeFilteredCollection<AssignmentRecord>('assignments', [{ field: 'workerUid', op: '==', value: uid }], setLeadAssignments, warn('assignments')),
      subscribeFilteredCollection<AssignmentRecord>('assignments', [{ field: 'teamMemberUids', op: 'array-contains', value: uid }], setTeamAssignments, warn('assignments_team')),
      subscribeFilteredCollection<WorkSubmission>('work_submissions', [{ field: 'workerUid', op: '==', value: uid }], setSubmissions, warn('work_submissions')),
      subscribeFilteredCollection<WalletRecord>('wallets', [{ field: 'ownerUid', op: '==', value: uid }], setWallets, warn('wallets')),
      subscribeFilteredCollection<TransactionRecord>('transactions', [{ field: 'userId', op: '==', value: uid }], setTransactions, warn('transactions')),
      subscribeFilteredCollection<WithdrawalRequest>('withdrawals', [{ field: 'workerUid', op: '==', value: uid }], setWithdrawals, warn('withdrawals')),
      subscribeFilteredCollection<DisputeRecord>('disputes', [{ field: 'openedByUid', op: '==', value: uid }], setDisputesOpened, warn('disputes_opened')),
      subscribeFilteredCollection<DisputeRecord>('disputes', [{ field: 'againstUid', op: '==', value: uid }], setDisputesAgainst, warn('disputes_against')),
      subscribeFilteredCollection<MarketplaceMessage>('messages', [{ field: 'senderUid', op: '==', value: uid }], setSentMsgs, warn('messages_sent')),
      subscribeFilteredCollection<MarketplaceMessage>('messages', [{ field: 'recipientUid', op: '==', value: uid }], setRecvMsgs, warn('messages_recv')),
      subscribeFilteredCollection<AdminNotification>('notifications', [{ field: 'recipientUid', op: '==', value: uid }], setNotifications, warn('notifications')),
      subscribeFilteredCollection<SupportTicket>('support_tickets', [{ field: 'requesterUid', op: '==', value: uid }], setTickets, warn('support_tickets')),
      subscribeFilteredCollection<Announcement>('announcements', [{ field: 'active', op: '==', value: true }], setAnnouncements, warn('announcements')),
    ];
    return () => {
      for (const u of unsubs) u();
    };
  }, [uid]);

  const reloadProposals = () => {
    if (!uid) return;
    fetchMarketplaceProposals(undefined, 'worker')
      .then((list) => setStructuredProposals(list))
      .catch(() => undefined);
  };

  useEffect(() => {
    reloadProposals();
  }, [uid, bids.length]);

  const proposalMetaMap = useMemo(() => {
    const map = new Map<string, TaskProposal>();
    for (const p of structuredProposals) {
      const key = p.bidId || p.proposalId;
      if (key) map.set(key, p);
    }
    return map;
  }, [structuredProposals]);

  const assignments = useMemo(() => {
    const map = new Map<string, AssignmentRecord>();
    for (const a of [...leadAssignments, ...teamAssignments]) {
      map.set(a.assignmentId, a);
    }
    return Array.from(map.values());
  }, [leadAssignments, teamAssignments]);

  useEffect(() => {
    if (!selectedAssignmentId && assignments.length > 0) {
      setSelectedAssignmentId(assignments[0].assignmentId);
    }
  }, [assignments, selectedAssignmentId]);

  const messages = useMemo(() => {
    const map = new Map<string, MarketplaceMessage>();
    for (const m of [...sentMsgs, ...recvMsgs]) {
      map.set(m.messageId, m);
    }
    return Array.from(map.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }, [sentMsgs, recvMsgs]);

  const unreadMessageCount = useMemo(
    () => messages.filter((m) => m.recipientUid === uid && !m.read).length,
    [messages, uid]
  );

  const disputes = useMemo(() => {
    const map = new Map<string, DisputeRecord>();
    for (const d of [...disputesOpened, ...disputesAgainst]) {
      map.set(d.disputeId, d);
    }
    return Array.from(map.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [disputesOpened, disputesAgainst]);

  const workerAnnouncements = useMemo(
    () => announcements.filter((a) => a.audience === 'all' || a.audience === 'workers'),
    [announcements]
  );

  const sortedNotifications = useMemo(
    () => [...notifications].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [notifications]
  );

  const unreadNotificationCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications]
  );

  const wallet = wallets[0] || null;
  const minWithdrawalKes = publicConfig?.settings?.minWithdrawalKes ?? 100;

  const availableCategories = useMemo(() => {
    const dynamic = categories.map((c) => c.name).filter(Boolean);
    return Array.from(new Set([...dynamic, ...CORE_CATEGORIES]));
  }, [categories]);

  const workerSkillsLower = useMemo(
    () => (userProfile?.skills || []).map((s) => s.toLowerCase()),
    [userProfile?.skills]
  );

  const openMarketplaceTasks = useMemo(() => {
    const map = new Map<string, TaskRecord>();
    for (const t of [...apiMarketplaceTasks, ...publishedTasks]) {
      if (
        !t ||
        t.applicationsPaused ||
        t.applicationsClosed ||
        t.status === 'paused' ||
        t.status === 'closed_for_applications' ||
        t.status === 'cancelled' ||
        t.status === 'completed' ||
        t.status === 'assigned'
      ) {
        continue;
      }
      if (t.deadline) {
        const ms = Date.parse(t.deadline);
        if (Number.isFinite(ms) && ms + 86400000 < Date.now()) continue;
      }
      map.set(t.taskId, t);
    }
    return Array.from(map.values());
  }, [apiMarketplaceTasks, publishedTasks]);

  const filteredTasks = useMemo(() => {
    const q = taskSearch.trim().toLowerCase();
    const skillQ = skillFilter.trim().toLowerCase();
    const minB = minBudgetFilter ? Number(minBudgetFilter) : null;
    const maxB = maxBudgetFilter ? Number(maxBudgetFilter) : null;
    return [...openMarketplaceTasks]
      .filter((t) => {
        if (taskCategoryFilter && t.category.toLowerCase() !== taskCategoryFilter.toLowerCase()) {
          return false;
        }
        if (minB !== null && Number.isFinite(minB) && Number(t.budgetKes || 0) < minB) {
          return false;
        }
        if (maxB !== null && Number.isFinite(maxB) && Number(t.budgetKes || 0) > maxB) {
          return false;
        }
        if (deadlineBeforeFilter && t.deadline && t.deadline.slice(0, 10) > deadlineBeforeFilter) {
          return false;
        }
        if (skillQ) {
          const hasMatchingSkill = (t.skills || []).some((s) => s.toLowerCase().includes(skillQ));
          if (!hasMatchingSkill && !(t.description || '').toLowerCase().includes(skillQ)) {
            return false;
          }
        }
        if (recommendedOnly && workerSkillsLower.length > 0) {
          const matchesSkill = (t.skills || []).some((s) =>
            workerSkillsLower.includes(s.toLowerCase())
          );
          const matchesCat = workerSkillsLower.some((s) => t.category.toLowerCase().includes(s));
          if (!matchesSkill && !matchesCat) return false;
        }
        if (!q) return true;
        return (
          t.title.toLowerCase().includes(q) ||
          (t.description || '').toLowerCase().includes(q) ||
          t.category.toLowerCase().includes(q) ||
          (t.skills || []).some((s) => s.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        if (taskSort === 'budget_desc') return Number(b.budgetKes || 0) - Number(a.budgetKes || 0);
        if (taskSort === 'budget_asc') return Number(a.budgetKes || 0) - Number(b.budgetKes || 0);
        if (taskSort === 'deadline_asc') return (a.deadline || '9999').localeCompare(b.deadline || '9999');
        return b.createdAt.localeCompare(a.createdAt);
      });
  }, [
    openMarketplaceTasks,
    taskSearch,
    taskCategoryFilter,
    minBudgetFilter,
    maxBudgetFilter,
    skillFilter,
    deadlineBeforeFilter,
    taskSort,
    recommendedOnly,
    workerSkillsLower,
  ]);

  const savedTasksList = useMemo(
    () => openMarketplaceTasks.filter((t) => savedTaskIds.includes(t.taskId)),
    [openMarketplaceTasks, savedTaskIds]
  );

  const sortedBids = useMemo(
    () => [...bids].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [bids]
  );

  const sortedAssignments = useMemo(
    () => [...assignments].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [assignments]
  );

  const acceptedProposalsAwaitingStart = useMemo(
    () =>
      sortedAssignments.filter(
        (a) =>
          a.status !== 'completed' &&
          a.status !== 'cancelled' &&
          !a.startedAt &&
          (a.status === 'active' || a.supervisionStatus === 'pending_start')
      ),
    [sortedAssignments]
  );

  const activeJobsList = useMemo(
    () =>
      sortedAssignments.filter(
        (a) =>
          a.status !== 'completed' &&
          a.status !== 'cancelled' &&
          (a.status === 'in_progress' ||
            a.status === 'submitted' ||
            a.status === 'revision_requested' ||
            Boolean(a.startedAt))
      ),
    [sortedAssignments]
  );

  const activeAssignments = useMemo(
    () => sortedAssignments.filter((a) => a.status !== 'completed' && a.status !== 'cancelled'),
    [sortedAssignments]
  );

  const revisionRequestsList = useMemo(
    () =>
      sortedAssignments.filter(
        (a) =>
          a.status === 'revision_requested' || a.supervisionStatus === 'corrections_requested'
      ),
    [sortedAssignments]
  );

  const completedAssignments = useMemo(
    () => sortedAssignments.filter((a) => a.status === 'completed'),
    [sortedAssignments]
  );

  const sortedSubmissions = useMemo(
    () => [...submissions].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [submissions]
  );

  const submittableAssignments = useMemo(
    () =>
      sortedAssignments.filter((a) => {
        if (['completed', 'cancelled', 'approved'].includes(a.status)) return false;
        const latestForAsg = sortedSubmissions.find((s) => s.assignmentId === a.assignmentId);
        const lockedByPending =
          Boolean(
            latestForAsg &&
              ['submitted', 'under_admin_review'].includes(String(latestForAsg.status).toLowerCase())
          ) &&
          a.status !== 'revision_requested' &&
          a.supervisionStatus !== 'corrections_requested';
        return !lockedByPending;
      }),
    [sortedAssignments, sortedSubmissions]
  );

  useEffect(() => {
    if (!selectedSubmitAssignmentId && submittableAssignments.length > 0) {
      setSelectedSubmitAssignmentId(submittableAssignments[0].assignmentId);
    }
  }, [selectedSubmitAssignmentId, submittableAssignments]);

  useEffect(() => {
    if (!selectedSubmitAssignmentId) {
      setDeliverableDocs([]);
      return;
    }
    let active = true;
    fetchMarketplaceDocuments({ assignmentId: selectedSubmitAssignmentId })
      .then((docs) => {
        if (active) setDeliverableDocs(docs.filter((d) => d.category !== 'task_reference'));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [selectedSubmitAssignmentId]);

  const sortedTransactions = useMemo(
    () => [...transactions].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [transactions]
  );

  const sortedWithdrawals = useMemo(
    () => [...withdrawals].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [withdrawals]
  );

  const toggleSaveTask = (taskId: string) => {
    setSavedTaskIds((prev) => {
      const next = prev.includes(taskId) ? prev.filter((id) => id !== taskId) : [...prev, taskId];
      if (uid) {
        try {
          localStorage.setItem(`swas_saved_tasks_${uid}`, JSON.stringify(next));
        } catch {
          // ignore
        }
      }
      return next;
    });
  };

  const switchTab = (tab: WorkerTab) => {
    setActiveTab(tab);
    setActiveWorkspaceAssignmentId(null);
    setMobileMenuOpen(false);
    setProfileMenuOpen(false);
    const navMatch = WORKER_SIDEBAR_GROUPS.flatMap((g) => g.items).find((i) => i.id === tab);
    if (navMatch) {
      window.history.pushState({}, '', navMatch.path);
    }
  };

  const openTaskDetailsModal = async (task: TaskRecord) => {
    setDetailTask(task);
    setDetailTaskDocs([]);
    try {
      const docs = await fetchMarketplaceDocuments({ taskId: task.taskId });
      setDetailTaskDocs(docs.filter((d) => d.category === 'task_reference'));
    } catch {
      // ignore initial doc load error
    }
  };

  const loadProposalDocs = async (proposalId: string) => {
    try {
      const docs = await fetchMarketplaceDocuments({ proposalId });
      setProposalDocsMap((prev) => ({ ...prev, [proposalId]: docs }));
    } catch {
      // ignore
    }
  };

  const openPolicySlug = async (slug: string | null) => {
    if (!slug) {
      onNavigate('/policies');
      return;
    }
    try {
      const { POLICIES, findPolicyBySlug } = await import('../../data/policies');
      const found = findPolicyBySlug(POLICIES, slug);
      if (found) setPolicyModalDoc(found);
    } catch {
      onNavigate(`/policies/${slug}`);
    }
  };

  const handleSignOut = async () => {
    await logout();
    onNavigate('/');
  };

  const handleSubmitBid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction || (!bidTask && !editingProposal)) return;
    if (bidTask && (bidTask.clientId === uid || bidTask.createdByUid === uid)) {
      setFeedback({ type: 'err', text: 'You cannot submit a proposal to your own posted job.' });
      return;
    }
    const amountKes = Number(bidAmount);
    if (!Number.isFinite(amountKes) || amountKes < 50 || bidProposal.trim().length < 15) {
      setFeedback({
        type: 'err',
        text: 'Enter a valid KES amount (min 50) and proposed approach (at least 15 characters).',
      });
      return;
    }
    if (!bidDeliveryTime.trim()) {
      setFeedback({ type: 'err', text: 'Specify your estimated delivery timeline.' });
      return;
    }
    setBusyAction(true);
    setFeedback(null);
    try {
      const matchingSkills = bidSkillsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const parsedDays = parseInt(bidDeliveryTime, 10);
      const estimatedDeliveryDays =
        Number.isFinite(parsedDays) && parsedDays >= 1 && parsedDays <= 365 ? parsedDays : undefined;

      if (editingProposal) {
        await updateStructuredProposal(editingProposal.proposalId, {
          amountKes,
          proposedApproach: bidProposal.trim(),
          relevantExperience: bidExperience.trim(),
          matchingSkills,
          estimatedDeliveryTime: bidDeliveryTime.trim(),
          estimatedDeliveryDays,
          comments: bidComments.trim(),
        });
        setEditingProposal(null);
        setFeedback({ type: 'ok', text: 'Structured proposal updated successfully.' });
      } else if (bidTask) {
        const res = await submitStructuredProposal({
          taskId: bidTask.taskId,
          amountKes,
          proposedApproach: bidProposal.trim(),
          relevantExperience: bidExperience.trim() || undefined,
          matchingSkills,
          estimatedDeliveryTime: bidDeliveryTime.trim(),
          estimatedDeliveryDays,
          comments: bidComments.trim() || undefined,
        });
        setBidTask(null);
        setFeedback({
          type: 'ok',
          text: 'Structured proposal submitted! You can attach supporting files from My Proposals.',
        });
        void loadProposalDocs(res.proposal.proposalId);
      }
      setBidAmount('');
      setBidProposal('');
      setBidExperience('');
      setBidSkillsText('');
      setBidDeliveryTime('3 days');
      setBidComments('');
      reloadProposals();
      switchTab('my_bids');
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to save proposal.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleReplyClarification = async (proposalId: string) => {
    const reply = (clarificationDrafts[proposalId] || '').trim();
    if (reply.length < 2) {
      setFeedback({ type: 'err', text: 'Enter your clarification response before sending.' });
      return;
    }
    setBusyAction(true);
    setFeedback(null);
    try {
      await updateStructuredProposal(proposalId, { clarificationResponse: reply });
      setClarificationDrafts((prev) => ({ ...prev, [proposalId]: '' }));
      reloadProposals();
      setFeedback({ type: 'ok', text: 'Clarification response sent to client/reviewer.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to send clarification response.',
      });
    } finally {
      setBusyAction(false);
    }
  };

  const handleStartAssignmentWork = async (assignmentId: string) => {
    if (busyAction) return;
    setBusyAction(true);
    setFeedback(null);
    try {
      await startAssignmentWork(assignmentId);
      setFeedback({
        type: 'ok',
        text: 'Work started! Assignment is now active and your start timestamp is recorded.',
      });
      switchTab('active_jobs');
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to start work on this assignment.',
      });
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveAssignmentProgress = async (assignment: AssignmentRecord) => {
    if (busyAction) return;
    const draft = progressDrafts[assignment.assignmentId] || {
      percent: Number(assignment.progressPercent ?? 0),
      note: assignment.progressNote || '',
    };
    setBusyAction(true);
    setFeedback(null);
    try {
      await updateAssignmentWorkspaceStatus(
        assignment.assignmentId,
        'in_progress',
        undefined,
        draft.percent,
        draft.note.trim() || undefined
      );
      setFeedback({ type: 'ok', text: `Progress updated to ${draft.percent}%.` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to update assignment progress.',
      });
    } finally {
      setBusyAction(false);
    }
  };

  const handleWithdrawBid = async (bidId: string) => {
    setBusyAction(true);
    setFeedback(null);
    try {
      if (proposalMetaMap.has(bidId)) {
        await updateStructuredProposal(bidId, { withdraw: true });
      } else {
        await respondToBid(bidId, 'withdraw');
      }
      reloadProposals();
      setFeedback({ type: 'ok', text: 'Proposal withdrawn.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to withdraw bid.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleSubmitDeliverable = async (e: React.FormEvent, explicitAssignment?: AssignmentRecord | null) => {
    e.preventDefault();
    const targetAssignment =
      explicitAssignment ||
      submitAssignment ||
      assignments.find((a) => a.assignmentId === selectedSubmitAssignmentId) ||
      null;
    if (!targetAssignment || deliverableSummary.trim().length < 5) {
      setFeedback({
        type: 'err',
        text: 'Select an active assignment and enter a work summary (at least 5 characters).',
      });
      return;
    }
    setBusyAction(true);
    setFeedback(null);
    try {
      const docIds = deliverableDocs
        .filter((d) => d.assignmentId === targetAssignment.assignmentId && !d.isSuperseded)
        .map((d) => d.docId);
      await submitAssignmentWork({
        assignmentId: targetAssignment.assignmentId,
        ...(deliverableTitle.trim() ? { title: deliverableTitle.trim() } : {}),
        summary: deliverableSummary.trim(),
        ...(deliverableUrl.trim() ? { deliverableUrl: deliverableUrl.trim() } : {}),
        ...(docIds.length > 0 ? { documentIds: docIds } : {}),
      });
      setSubmitAssignment(null);
      setDeliverableTitle('');
      setDeliverableSummary('');
      setDeliverableUrl('');
      setDeliverableDocs([]);
      setFeedback({
        type: 'ok',
        text: 'Deliverable submitted cleanly! Client notification & review workflow triggered.',
      });
      switchTab('submissions');
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to submit work.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleOpenDispute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disputeAssignment || disputeReason.trim().length < 5) return;
    setBusyAction(true);
    setFeedback(null);
    try {
      await openMarketplaceDispute({
        assignmentId: disputeAssignment.assignmentId,
        reason: disputeReason.trim(),
        evidenceUrl: disputeEvidenceUrl.trim() || undefined,
      });
      setDisputeAssignment(null);
      setDisputeReason('');
      setDisputeEvidenceUrl('');
      setFeedback({ type: 'ok', text: 'Dispute opened for Control Centre arbitration.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to open dispute.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleRequestWithdrawal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction) return;
    const amountKes = Number(withdrawAmount);
    const avail = wallet?.availableBalanceKes || 0;
    if (!Number.isFinite(amountKes) || amountKes < minWithdrawalKes) {
      setFeedback({
        type: 'err',
        text: `Minimum withdrawal is ${formatKes(minWithdrawalKes)}.`,
      });
      return;
    }
    if (amountKes > avail) {
      setFeedback({
        type: 'err',
        text: `Requested amount exceeds available wallet balance (${formatKes(avail)}).`,
      });
      return;
    }
    if (withdrawDestMasked.trim().length < 4) {
      setFeedback({ type: 'err', text: 'Enter your payout phone number or account reference.' });
      return;
    }
    setBusyAction(true);
    setFeedback(null);
    try {
      await requestWorkerWithdrawal({
        amountKes,
        destinationType: withdrawDestType,
        destinationMasked: withdrawDestMasked.trim(),
      });
      setWithdrawAmount('');
      setWithdrawDestMasked('');
      setFeedback({ type: 'ok', text: 'KES withdrawal request submitted to Finance Control.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to request withdrawal.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAssignmentId || !messageBody.trim()) return;
    setBusyAction(true);
    setFeedback(null);
    try {
      await sendMarketplaceMessage(selectedAssignmentId, messageBody.trim());
      setMessageBody('');
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to send message.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleSubmitTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ticketSubject.trim() || !ticketDesc.trim()) return;
    setBusyAction(true);
    setFeedback(null);
    try {
      await submitMarketplaceTicket({
        subject: ticketSubject.trim(),
        description: ticketDesc.trim(),
        priority: ticketPriority,
      });
      setTicketSubject('');
      setTicketDesc('');
      setFeedback({ type: 'ok', text: 'Support ticket submitted successfully.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to submit ticket.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction(true);
    setFeedback(null);
    try {
      const normalized = normalizeInternationalPhone(profPhone, profDialCode || '+254');
      if (!normalized.ok) {
        setFeedback({ type: 'err', text: normalized.error || 'Enter a valid international phone number.' });
        setBusyAction(false);
        return;
      }
      const skills = profSkills
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await updatePublicProfile({
        professionalTitle: profTitle.trim(),
        specialization: profSpec.trim(),
        experience: profExp.trim(),
        skills,
        portfolioUrl: profPortfolio.trim(),
        phone: normalized.e164,
        phoneNumber: normalized.e164,
        countryCode: normalized.countryCode,
        town: profTown.trim(),
      });
      await refreshProfile();
      setFeedback({ type: 'ok', text: 'Worker profile and portfolio updated.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to save profile.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleSendPasswordReset = async () => {
    const emailTarget = firebaseUser?.email || userProfile?.email;
    if (!emailTarget) return;
    setResetSentMsg(null);
    try {
      await sendResetEmail(emailTarget);
      setResetSentMsg(
        `Password reset link sent to ${emailTarget}. Follow the SWAS TASKS verification link to set your new password.`
      );
    } catch (err) {
      setResetSentMsg(err instanceof Error ? err.message : 'Unable to send password reset email.');
    }
  };

  const handleRequestEmailChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEmailInput.trim()) return;
    setEmailChangeBusy(true);
    setEmailChangeMsg(null);
    try {
      const targetEmail = newEmailInput.trim().toLowerCase();
      await requestEmailChange(targetEmail, currentPasswordInput || undefined);
      setEmailChangeMsg({
        type: 'ok',
        text: `Verification link sent to ${targetEmail}. Confirm that email to complete the update.`,
      });
      setNewEmailInput('');
      setCurrentPasswordInput('');
    } catch (err) {
      setEmailChangeMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to initiate email address change.',
      });
    } finally {
      setEmailChangeBusy(false);
    }
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (taskSearch.trim() && activeTab !== 'find_tasks') {
      switchTab('find_tasks');
    }
  };

  const displayName = userProfile?.fullName || 'Worker';
  const avatarInitial = displayName.charAt(0).toUpperCase();
  const tabMeta = TAB_META[activeTab] || TAB_META.overview;
  const revisionCount = revisionRequestsList.length;

  const MOBILE_BOTTOM_NAV: Array<{
    id: WorkerTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'overview', label: 'Home', icon: Home },
    { id: 'find_tasks', label: 'Jobs', icon: Search },
    { id: 'active_jobs', label: 'Active', icon: Play },
    { id: 'wallet', label: 'Wallet', icon: Wallet },
    { id: 'portfolio', label: 'Profile', icon: Settings },
  ];

  const getBadgeCount = (id: WorkerTab): number => {
    if (id === 'messages') return unreadMessageCount;
    if (id === 'notifications') return unreadNotificationCount;
    if (id === 'accepted_proposals') return acceptedProposalsAwaitingStart.length;
    if (id === 'assignments') return activeAssignments.length;
    if (id === 'active_jobs') return activeJobsList.length;
    if (id === 'revision_requests') return revisionRequestsList.length;
    if (id === 'saved_tasks') return savedTasksList.length;
    return 0;
  };

  const renderSidebarNav = (collapsed: boolean) => (
    <nav className="flex-1 overflow-y-auto swas-sidebar-scroll py-4 px-3 space-y-5">
      {WORKER_SIDEBAR_GROUPS.map((group) => (
        <div key={group.heading}>
          {!collapsed ? (
            <p className="px-3 mb-1.5 text-[11px] font-semibold tracking-[0.08em] text-[#8faac9] uppercase">
              {group.heading}
            </p>
          ) : null}
          <div className="space-y-1">
            {group.items.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              const badge = getBadgeCount(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  title={collapsed ? item.label : undefined}
                  onClick={() => switchTab(item.id)}
                  className={`group relative w-full flex items-center rounded-[10px] text-[13px] lg:text-[14px] font-medium transition-colors cursor-pointer ${
                    collapsed ? 'justify-center p-2.5' : 'justify-between px-3 py-2.5'
                  } ${
                    isActive
                      ? 'bg-[#1265c8] text-white shadow-[0_4px_14px_rgba(18,101,200,0.35)]'
                      : 'text-[#dce7f5] hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <Icon
                      className={`w-[19px] h-[19px] shrink-0 ${
                        isActive ? 'text-white' : 'text-[#d5e4f5] group-hover:text-white'
                      }`}
                    />
                    {!collapsed ? <span className="truncate">{item.label}</span> : null}
                  </span>
                  {!collapsed && badge > 0 ? (
                    <span
                      className={`ml-2 px-1.5 py-0.5 text-[11px] font-medium rounded-md tabular-nums ${
                        isActive ? 'bg-white/20 text-white' : 'bg-white/12 text-[#dce7f5]'
                      }`}
                    >
                      {badge}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ))}

      <div className="pt-2 border-t border-white/10 space-y-1">
        {isHybridAccount ? (
          <button
            type="button"
            title={collapsed ? 'Switch to Client Workplace' : undefined}
            onClick={() => onNavigate('/client/dashboard')}
            className={`group w-full flex items-center rounded-[10px] text-[13px] lg:text-[14px] font-semibold bg-white/10 text-white hover:bg-[#1265c8] transition-colors cursor-pointer ${
              collapsed ? 'justify-center p-2.5' : 'gap-3 px-3 py-2.5'
            }`}
          >
            <ArrowRightLeft className="w-[19px] h-[19px] text-[#dce7f5] shrink-0" />
            {!collapsed ? <span>Client Workplace</span> : null}
          </button>
        ) : null}

        <button
          type="button"
          title={collapsed ? 'Public Homepage' : undefined}
          onClick={() => onNavigate('/')}
          className={`group w-full flex items-center rounded-[10px] text-[13px] lg:text-[14px] font-medium text-[#dce7f5] hover:bg-white/10 hover:text-white transition-colors cursor-pointer ${
            collapsed ? 'justify-center p-2.5' : 'gap-3 px-3 py-2.5'
          }`}
        >
          <Home className="w-[19px] h-[19px] text-[#d5e4f5] shrink-0" />
          {!collapsed ? <span>Public Homepage</span> : null}
        </button>

        <button
          type="button"
          title={collapsed ? 'Policy Centre' : undefined}
          onClick={() => onNavigate('/policies')}
          className={`group w-full flex items-center rounded-[10px] text-[13px] lg:text-[14px] font-medium text-[#dce7f5] hover:bg-white/10 hover:text-white transition-colors cursor-pointer ${
            collapsed ? 'justify-center p-2.5' : 'gap-3 px-3 py-2.5'
          }`}
        >
          <ShieldCheck className="w-[19px] h-[19px] text-[#d5e4f5] shrink-0" />
          {!collapsed ? <span>Policy Centre</span> : null}
        </button>

        <button
          type="button"
          title={collapsed ? 'Sign Out' : undefined}
          onClick={() => void handleSignOut()}
          className={`group w-full flex items-center rounded-[10px] text-[13px] lg:text-[14px] font-medium text-[#dce7f5] hover:bg-[#d34552]/20 hover:text-white transition-colors cursor-pointer ${
            collapsed ? 'justify-center p-2.5' : 'gap-3 px-3 py-2.5'
          }`}
        >
          <LogOut className="w-[19px] h-[19px] text-[#d5e4f5] shrink-0" />
          {!collapsed ? <span>Sign Out</span> : null}
        </button>
      </div>
    </nav>
  );

  return (
    <div className="min-h-screen bg-[#f3f6fa] text-[#172b46] flex">
      {/* Desktop Sidebar */}
      <aside
        className={`hidden lg:flex flex-col fixed inset-y-0 left-0 z-30 swas-sidebar text-[#dce7f5] transition-[width] duration-200 ease-out ${
          sidebarCollapsed ? 'w-[76px]' : 'w-64'
        }`}
        aria-label="Worker Workspace Navigation"
      >
        <div
          className={`h-[68px] flex items-center border-b border-white/10 shrink-0 ${
            sidebarCollapsed ? 'justify-center px-2' : 'justify-between px-5'
          }`}
        >
          <button
            type="button"
            onClick={() => onNavigate('/')}
            title="SWAS TASKS Home"
            className="font-display text-[18px] font-bold tracking-tight text-white whitespace-nowrap cursor-pointer"
          >
            {sidebarCollapsed ? 'ST' : 'SWAS TASKS'}
          </button>
          {!sidebarCollapsed ? (
            <span className="text-[11px] font-medium uppercase tracking-wider text-[#a9bcd3]">
              worker
            </span>
          ) : null}
        </div>
        {renderSidebarNav(sidebarCollapsed)}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen ? (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-[#0b203d]/55"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-72 max-w-[85vw] swas-sidebar text-[#dce7f5] flex flex-col z-10 h-full">
            <div className="h-[56px] md:h-[68px] flex items-center justify-between px-4 sm:px-5 border-b border-white/10 shrink-0">
              <span className="font-display text-[18px] font-bold text-white">SWAS TASKS</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-[8px] text-[#dce7f5] hover:bg-white/10 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {renderSidebarNav(false)}
          </aside>
        </div>
      ) : null}

      {/* Main Column */}
      <div
        className={`flex-1 flex flex-col min-w-0 pb-20 lg:pb-0 transition-[padding-left] duration-200 ease-out ${
          sidebarCollapsed ? 'lg:pl-[76px]' : 'lg:pl-64'
        }`}
      >
        {/* Top Header */}
        <header className="sticky top-0 z-20 h-[56px] md:h-[68px] bg-white border-b border-[#dce5f0] px-3 sm:px-4 md:px-6 flex items-center justify-between gap-3 sm:gap-4 shadow-[0_2px_12px_rgba(16,43,80,0.04)]">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarCollapsed((c) => !c)}
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="hidden lg:inline-flex items-center justify-center w-9 h-9 rounded-[9px] border border-[#dce5f0] text-[#42556f] hover:bg-[#e9f2ff] hover:text-[#1265c8] cursor-pointer"
            >
              {sidebarCollapsed ? (
                <ChevronRight className="w-[18px] h-[18px]" />
              ) : (
                <ChevronLeft className="w-[18px] h-[18px]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open workspace menu"
              aria-expanded={mobileMenuOpen}
              className="lg:hidden inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-[9px] border border-[#dce5f0] text-[#172b46] bg-white cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>

            <div className="min-w-0">
              <div className="hidden sm:flex items-center gap-1.5 swas-meta">
                <span>SWAS TASKS</span>
                <span>/</span>
                <span>{tabMeta.section}</span>
                <span>/</span>
                <span className="text-[#1265c8] font-medium">{tabMeta.title}</span>
              </div>
              <h1 className="swas-heading-page truncate">{tabMeta.title}</h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 md:gap-3 shrink-0">
            <form onSubmit={handleSearchSubmit} className="hidden md:block relative w-56 lg:w-64">
              <Search className="w-4 h-4 text-[#75869d] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={taskSearch}
                onChange={(e) => setTaskSearch(e.target.value)}
                placeholder="Search tasks..."
                className="w-full pl-9 pr-3 py-1.5 swas-input bg-[#f3f6fa] border border-[#dce5f0] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
              />
            </form>

            <button
              type="button"
              onClick={() => switchTab('notifications')}
              aria-label="Notifications"
              className="relative inline-flex items-center justify-center w-9 h-9 rounded-[9px] border border-[#dce5f0] text-[#42556f] hover:bg-[#e9f2ff] hover:text-[#1265c8] cursor-pointer"
            >
              <Bell className="w-[18px] h-[18px]" />
              {unreadNotificationCount > 0 ? (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#d34552] text-white text-[11px] font-semibold flex items-center justify-center tabular-nums">
                  {unreadNotificationCount}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              onClick={() => switchTab('messages')}
              aria-label="Messages"
              className="relative inline-flex items-center justify-center w-9 h-9 rounded-[9px] border border-[#dce5f0] text-[#42556f] hover:bg-[#e9f2ff] hover:text-[#1265c8] cursor-pointer"
            >
              <MessageSquare className="w-[18px] h-[18px]" />
              {unreadMessageCount > 0 ? (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#1265c8] text-white text-[11px] font-semibold flex items-center justify-center tabular-nums">
                  {unreadMessageCount}
                </span>
              ) : null}
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setProfileMenuOpen((o) => !o)}
                className="flex items-center gap-2 pl-1.5 pr-2.5 py-1 rounded-[10px] border border-[#dce5f0] hover:bg-[#f3f6fa] cursor-pointer"
              >
                <span className="w-7 h-7 rounded-full bg-[#102b50] text-white text-[12px] font-semibold flex items-center justify-center">
                  {avatarInitial}
                </span>
                <span className="hidden sm:inline text-[13px] font-medium text-[#172b46] max-w-[120px] truncate">
                  {displayName}
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-[#75869d]" />
              </button>

              {profileMenuOpen ? (
                <div className="absolute right-0 mt-2 w-56 bg-white border border-[#dce5f0] rounded-[12px] shadow-[0_14px_32px_rgba(16,43,80,0.14)] py-1.5 z-40">
                  <div className="px-3.5 py-2 border-b border-[#e1e8f2]">
                    <p className="text-[13px] font-semibold text-[#172b46] truncate">{displayName}</p>
                    <p className="swas-meta">
                      {isHybridAccount ? 'Hybrid (Worker + Client)' : 'Worker Account'}
                    </p>
                  </div>
                  {isHybridAccount ? (
                    <button
                      type="button"
                      onClick={() => onNavigate('/client/dashboard')}
                      className="w-full text-left px-3.5 py-2 text-[13px] font-semibold text-[#1265c8] hover:bg-[#e9f2ff] cursor-pointer"
                    >
                      Switch to Client Workplace
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => switchTab('portfolio')}
                    className="w-full text-left px-3.5 py-2 text-[13px] font-medium text-[#42556f] hover:bg-[#e9f2ff] hover:text-[#1265c8] cursor-pointer"
                  >
                    My Profile &amp; Portfolio
                  </button>
                  <button
                    type="button"
                    onClick={() => switchTab('wallet')}
                    className="w-full text-left px-3.5 py-2 text-[13px] font-medium text-[#42556f] hover:bg-[#e9f2ff] hover:text-[#1265c8] cursor-pointer"
                  >
                    Wallet &amp; Transactions
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('/policies')}
                    className="w-full text-left px-3.5 py-2 text-[13px] font-medium text-[#42556f] hover:bg-[#e9f2ff] hover:text-[#1265c8] cursor-pointer"
                  >
                    Policy Centre
                  </button>
                  <div className="my-1 border-t border-[#e1e8f2]" />
                  <button
                    type="button"
                    onClick={() => void handleSignOut()}
                    className="w-full text-left px-3.5 py-2 text-[13px] font-medium text-[#d34552] hover:bg-[#fff0f0] cursor-pointer"
                  >
                    Sign Out
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </header>

        {/* Workspace Main */}
        <main id="main-content" className="flex-1 p-3 sm:p-4 md:p-6 max-w-7xl w-full mx-auto space-y-6">
          {feedback ? (
            <div
              className={`rounded-[10px] p-3.5 text-[13px] border flex items-center justify-between gap-3 ${
                feedback.type === 'ok'
                  ? 'bg-[#eaf8f2] border-[#bce8d4] text-[#15966b]'
                  : 'bg-[#fff0f0] border-[#f1c7c7] text-[#d34552]'
              }`}
            >
              <span className="flex items-center gap-2 font-medium">
                {feedback.type === 'ok' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0" />
                )}
                {feedback.text}
              </span>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                className="p-1 opacity-75 hover:opacity-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ) : null}

          {/* 0. TASK DELIVERY WORKSPACE */}
          {activeWorkspaceAssignmentId ? (
            <TaskWorkspaceView
              assignmentId={activeWorkspaceAssignmentId}
              viewerRoleOverride="worker"
              onBack={() => setActiveWorkspaceAssignmentId(null)}
              onNavigate={onNavigate}
            />
          ) : (
            <>
          {/* 1. OVERVIEW */}
          {activeTab === 'overview' ? (
            <div className="space-y-6">
              <div className="swas-card rounded-[14px] p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <p className="text-[12px] font-medium text-[#1265c8]">Worker Workspace</p>
                  <h2 className="swas-heading-main mt-0.5">Welcome back, {displayName}</h2>
                  <p className="swas-body mt-1">
                    Browse live open briefs, track your KES proposals, and submit completed deliverables.
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[#5b6d85]">
                    <span>Governance:</span>
                    <button
                      type="button"
                      onClick={() => openPolicySlug('workplace-operating-rules')}
                      className="text-[#1265c8] hover:underline font-medium cursor-pointer"
                    >
                      Workplace Operating Rules
                    </button>
                    <span aria-hidden="true">&middot;</span>
                    <button
                      type="button"
                      onClick={() => openPolicySlug('earnings')}
                      className="text-[#1265c8] hover:underline font-medium cursor-pointer"
                    >
                      Earnings Policy
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => switchTab('find_tasks')}
                    className="px-4 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Browse Tasks
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      switchTab(acceptedProposalsAwaitingStart.length > 0 ? 'accepted_proposals' : 'active_jobs')
                    }
                    className="px-4 py-2.5 bg-[#e9f2ff] text-[#1265c8] hover:text-[#0d4fa5] swas-btn-text rounded-[9px] hover:bg-[#dcebff] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {acceptedProposalsAwaitingStart.length > 0
                      ? `Accepted (${acceptedProposalsAwaitingStart.length} Ready to Start)`
                      : `Active Jobs (${activeJobsList.length})`}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
                {[
                  {
                    label: 'Available Jobs',
                    value: String(openMarketplaceTasks.length),
                    sub: 'Open marketplace briefs',
                    icon: Briefcase,
                    tone: 'text-[#172b46]',
                    tab: 'find_tasks' as WorkerTab,
                  },
                  {
                    label: 'Submitted Proposals',
                    value: String(bids.length),
                    sub: `${bids.filter((b) => ['pending', 'submitted', 'under_review', 'clarification_requested'].includes(b.status)).length} active under review`,
                    icon: Gavel,
                    tone: 'text-[#172b46]',
                    tab: 'my_bids' as WorkerTab,
                  },
                  {
                    label: 'Active Assignments',
                    value: String(activeAssignments.length),
                    sub: `${activeJobsList.length} in progress · ${revisionRequestsList.length} revisions`,
                    icon: ClipboardList,
                    tone: 'text-[#2877d5]',
                    tab: (acceptedProposalsAwaitingStart.length > 0 ? 'accepted_proposals' : 'active_jobs') as WorkerTab,
                  },
                  {
                    label: 'Completed Tasks',
                    value: String(completedAssignments.length),
                    sub: 'Approved deliverables',
                    icon: FileCheck2,
                    tone: 'text-[#15966b]',
                    tab: 'completed' as WorkerTab,
                  },
                  {
                    label: 'Available Balance',
                    value: formatKes(wallet?.availableBalanceKes),
                    sub: `Total earned ${formatKes(wallet?.totalEarnedKes)}`,
                    icon: Wallet,
                    tone: 'text-[#15966b]',
                    tab: 'wallet' as WorkerTab,
                  },
                  {
                    label: 'Pending Escrow',
                    value: formatKes(wallet?.pendingEscrowKes),
                    sub: 'Awaiting client & admin verification',
                    icon: Award,
                    tone: 'text-[#d99527]',
                    tab: 'wallet' as WorkerTab,
                  },
                ].map((kpi) => {
                  const Icon = kpi.icon;
                  return (
                    <button
                      key={kpi.label}
                      type="button"
                      onClick={() => switchTab(kpi.tab)}
                      className="text-left swas-card-hover rounded-[13px] p-5 cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="swas-heading-card">{kpi.label}</span>
                        <Icon className="w-[18px] h-[18px] text-[#2877d5]" />
                      </div>
                      <div className={`mt-2 swas-stat ${kpi.tone}`}>{kpi.value}</div>
                      <div className="mt-1 swas-meta">{kpi.sub}</div>
                    </button>
                  );
                })}
              </div>

              {workerAnnouncements.length > 0 ? (
                <div className="swas-card rounded-[13px] p-5 space-y-3">
                  <div className="flex items-center gap-2">
                    <Megaphone className="w-4 h-4 text-[#1265c8]" />
                    <h3 className="swas-heading-card">Platform Announcements</h3>
                  </div>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {workerAnnouncements.slice(0, 4).map((ann) => (
                      <div key={ann.announcementId} className="rounded-[10px] bg-[#f9fbfe] border border-[#dce5f0] p-3.5">
                        <p className="text-[13px] font-semibold text-[#102b50]">{ann.title}</p>
                        <p className="mt-1 text-[12px] text-[#42556f]">{ann.body}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 2. BROWSE TASKS & SAVED TASKS */}
          {activeTab === 'find_tasks' || activeTab === 'saved_tasks' ? (
            <div className="space-y-5">
              {activeTab === 'find_tasks' ? (
                <div className="swas-card rounded-[13px] p-4 space-y-3">
                  <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 items-center">
                    <div className="sm:col-span-2 relative">
                      <Search className="w-4 h-4 text-[#75869d] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="search"
                        value={taskSearch}
                        onChange={(e) => setTaskSearch(e.target.value)}
                        placeholder="Filter by title, skills, or brief keywords..."
                        className="w-full pl-9 pr-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                      />
                    </div>
                    <select
                      value={taskCategoryFilter}
                      onChange={(e) => setTaskCategoryFilter(e.target.value)}
                      className="px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    >
                      <option value="">All Categories</option>
                      {availableCategories.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                    <select
                      value={taskSort}
                      onChange={(e) =>
                        setTaskSort(
                          e.target.value as 'newest' | 'budget_desc' | 'budget_asc' | 'deadline_asc'
                        )
                      }
                      className="px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    >
                      <option value="newest">Sort: Newest</option>
                      <option value="budget_desc">Budget: High to Low</option>
                      <option value="budget_asc">Budget: Low to High</option>
                      <option value="deadline_asc">Deadline: Soonest</option>
                    </select>
                  </div>
                  <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-3 items-center">
                    <input
                      type="number"
                      min={0}
                      value={minBudgetFilter}
                      onChange={(e) => setMinBudgetFilter(e.target.value)}
                      placeholder="Min KES"
                      className="px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    />
                    <input
                      type="number"
                      min={0}
                      value={maxBudgetFilter}
                      onChange={(e) => setMaxBudgetFilter(e.target.value)}
                      placeholder="Max KES"
                      className="px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    />
                    <input
                      type="text"
                      value={skillFilter}
                      onChange={(e) => setSkillFilter(e.target.value)}
                      placeholder="Filter by skill..."
                      className="px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    />
                    <input
                      type="date"
                      value={deadlineBeforeFilter}
                      onChange={(e) => setDeadlineBeforeFilter(e.target.value)}
                      title="Deadline on or before"
                      className="px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    />
                    <label className="inline-flex items-center gap-2 text-[13px] font-medium text-[#42556f] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={recommendedOnly}
                        onChange={(e) => setRecommendedOnly(e.target.checked)}
                        className="rounded border-[#d7e2ef] text-[#1265c8]"
                      />
                      <span>Match My Skills</span>
                    </label>
                  </div>
                </div>
              ) : null}

              <div className="grid md:grid-cols-2 gap-4">
                {(activeTab === 'saved_tasks' ? savedTasksList : filteredTasks).map((task) => {
                  const alreadyBid = bids.some((b) => b.taskId === task.taskId && b.status !== 'withdrawn');
                  const isOwnPostedJob = Boolean(uid && (task.clientId === uid || task.createdByUid === uid));
                  const isSaved = savedTaskIds.includes(task.taskId);
                  return (
                    <div key={task.taskId} className="swas-card rounded-[13px] p-5 flex flex-col justify-between">
                      <div>
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[12px] font-semibold text-[#1265c8]">{task.category}</span>
                            <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold capitalize ${statusPillClass(task.status)}`}>
                              {task.status.replace(/_/g, ' ')}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[15px] font-bold text-[#102b50]">
                              {formatKes(task.budgetKes)}
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleSaveTask(task.taskId)}
                              aria-label={isSaved ? 'Remove bookmark' : 'Save task'}
                              className={`p-1.5 rounded-[8px] border cursor-pointer ${
                                isSaved
                                  ? 'bg-[#e9f2ff] border-[#b7cff0] text-[#1265c8]'
                                  : 'bg-white border-[#dce5f0] text-[#75869d] hover:text-[#1265c8]'
                              }`}
                            >
                              <Bookmark className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                        <h3 className="swas-heading-card mt-1.5">{task.title}</h3>
                        <p className="swas-desc mt-2 line-clamp-3">{task.description}</p>
                        <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-[#42556f]">
                          {task.expectedCompletionPeriod ? (
                            <span>
                              <strong className="text-[#172b46]">Timeline:</strong> {task.expectedCompletionPeriod}
                            </span>
                          ) : null}
                          {task.deadline ? (
                            <span>
                              <strong className="text-[#172b46]">Deadline:</strong> {formatDate(task.deadline)}
                            </span>
                          ) : null}
                          {task.expectedDeliveryFormat ? (
                            <span>
                              <strong className="text-[#172b46]">Format:</strong> {task.expectedDeliveryFormat}
                            </span>
                          ) : null}
                        </div>
                        {task.requiredQualifications ? (
                          <p className="mt-1.5 text-[12px] text-[#42556f]">
                            <strong className="text-[#172b46]">Requirements:</strong> {task.requiredQualifications}
                          </p>
                        ) : null}
                        {task.skills && task.skills.length > 0 ? (
                          <p className="mt-2 text-[12px] text-[#5b6d85]">
                            Skills: <span className="text-[#172b46]">{task.skills.join(' · ')}</span>
                          </p>
                        ) : null}
                        <div className="mt-3 rounded-[9px] bg-[#f9fbfe] border border-[#dce5f0] px-3 py-2 text-[12px] text-[#42556f] flex flex-wrap items-center justify-between gap-2">
                          <span>
                            Terms:{' '}
                            <strong className="text-[#172b46]">
                              {formatPaymentArrangement(task.paymentArrangement)}
                            </strong>
                            {(task.advanceAmountKes ?? 0) > 0
                              ? ` · Advance ${formatKes(task.advanceAmountKes)}`
                              : ''}
                          </span>
                          {task.fundingStatus && task.fundingStatus !== 'unfunded' ? (
                            <span
                              className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                                task.fundingStatus
                              )}`}
                            >
                              {task.fundingStatus.replace(/_/g, ' ')}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="mt-4 pt-3 border-t border-[#e1e8f2] flex flex-wrap items-center justify-between gap-2">
                        <span className="swas-meta">
                          {task.clientName || 'Verified Client'} &middot; Published {formatDate(task.publishedAt || task.createdAt)}
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void openTaskDetailsModal(task)}
                            className="px-2.5 py-1.5 rounded-[8px] border border-[#dce5f0] text-[#42556f] text-[12px] font-semibold hover:bg-[#f3f6fa] cursor-pointer"
                          >
                            Details &amp; Files
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void copyUniversalLinkToClipboard(buildPublicTaskUrl(task.taskId)).then((ok) => {
                                if (ok) {
                                  setCopiedTaskId(task.taskId);
                                  window.setTimeout(() => setCopiedTaskId(null), 2000);
                                }
                              });
                            }}
                            title="Copy Universal Task Link"
                            className="p-1.5 rounded-[8px] border border-[#dce5f0] text-[#5b6d85] hover:text-[#1265c8] cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          {copiedTaskId === task.taskId ? (
                            <span className="text-[11px] text-[#15966b] font-semibold">Copied</span>
                          ) : null}
                          {isOwnPostedJob ? (
                            <span className="px-3 py-1.5 rounded-[8px] bg-[#f3f6fa] border border-[#dce5f0] text-[#5b6d85] text-[12px] font-semibold">
                              Your Posted Job
                            </span>
                          ) : alreadyBid ? (
                            <span className="px-3 py-1.5 rounded-[8px] bg-[#eaf8f2] text-[#15966b] text-[12px] font-semibold">
                              Proposal Sent
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingProposal(null);
                                setBidTask(task);
                                setBidAmount(String(task.budgetKes));
                                setBidProposal('');
                                setBidExperience('');
                                setBidSkillsText((task.skills || []).join(', '));
                                setBidDeliveryTime(task.expectedCompletionPeriod || '3 days');
                                setBidComments('');
                              }}
                              className="px-3.5 py-1.5 swas-btn-primary swas-btn-text rounded-[8px] cursor-pointer"
                            >
                              Submit Proposal
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
                {(activeTab === 'saved_tasks' ? savedTasksList : filteredTasks).length === 0 ? (
                  <div className="md:col-span-2 swas-card rounded-[13px] p-10 text-center swas-desc">
                    {activeTab === 'saved_tasks'
                      ? 'No saved tasks yet. Bookmark tasks from Browse Tasks to keep them handy.'
                      : 'No open tasks match your current filters.'}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* 3. MY BIDS & STRUCTURED PROPOSALS */}
          {activeTab === 'my_bids' ? (
            <div className="space-y-4">
              {sortedBids.length === 0 ? (
                <div className="swas-card rounded-[13px] p-10 text-center swas-desc">
                  You have not submitted any bids yet.
                </div>
              ) : (
                sortedBids.map((b) => {
                  const meta = proposalMetaMap.get(b.bidId);
                  const proposalStatus = meta?.status || b.status;
                  const canEditProposal = [
                    'pending',
                    'submitted',
                    'under_review',
                    'shortlisted',
                    'clarification_requested',
                  ].includes(proposalStatus);
                  const loadedDocs = proposalDocsMap[b.bidId];
                  const showClarificationBox =
                    Boolean(meta?.clarificationNote) || proposalStatus === 'clarification_requested';
                  return (
                    <div key={b.bidId} className="swas-card rounded-[13px] p-5 space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="swas-heading-section">{b.taskTitle}</h3>
                            <span
                              className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                                proposalStatus
                              )}`}
                            >
                              {proposalStatus.replace(/_/g, ' ')}
                            </span>
                          </div>
                          <p className="swas-meta mt-1">
                            Submitted {formatDate(b.createdAt)}
                            {meta?.estimatedDeliveryTime ? ` · Est. Delivery: ${meta.estimatedDeliveryTime}` : ''}
                          </p>
                        </div>
                        <p className="font-mono text-[16px] font-bold text-[#1265c8]">{formatKes(b.amountKes)}</p>
                      </div>
                      <p className="text-[14px] text-[#42556f] bg-[#f9fbfe] border border-[#e1e8f2] rounded-[9px] p-3.5 whitespace-pre-line">
                        {meta?.proposedApproach || b.proposal}
                      </p>
                      {showClarificationBox ? (
                        <div className="rounded-[10px] bg-[#fff8e6] border border-[#f0d590] p-3.5 space-y-2.5 text-[12px]">
                          <p className="text-[#9a6700] font-semibold">
                            Clarification Request: {meta?.clarificationNote || 'Please provide additional clarification details for your proposal.'}
                          </p>
                          {meta?.clarificationResponse ? (
                            <p className="text-[#172b46] bg-white/80 border border-[#f0d590] rounded-[8px] p-2.5">
                              <strong>Your Response:</strong> {meta.clarificationResponse}
                            </p>
                          ) : null}
                          <div className="flex flex-col sm:flex-row gap-2">
                            <input
                              type="text"
                              value={clarificationDrafts[b.bidId] || ''}
                              onChange={(e) =>
                                setClarificationDrafts((prev) => ({ ...prev, [b.bidId]: e.target.value }))
                              }
                              placeholder="Type your clarification response to client/reviewer..."
                              className="flex-1 px-3 py-2 bg-white border border-[#d7e2ef] rounded-[8px] text-[13px] text-[#172b46]"
                            />
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={() => void handleReplyClarification(b.bidId)}
                              className="px-3.5 py-2 swas-btn-primary text-[12px] font-semibold rounded-[8px] whitespace-nowrap cursor-pointer"
                            >
                              Send Clarification
                            </button>
                          </div>
                        </div>
                      ) : null}
                      {meta?.adminNote ? (
                        <p className="text-[12px] text-[#9a6700] bg-[#fff8e6] border border-[#f0d590] rounded-[8px] p-2.5">
                          <strong>Reviewer Note:</strong> {meta.adminNote}
                        </p>
                      ) : null}

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void loadProposalDocs(b.bidId)}
                          className="px-3 py-1.5 rounded-[8px] bg-[#e9f2ff] text-[#1265c8] text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Paperclip className="w-3.5 h-3.5" />
                          <span>
                            {loadedDocs
                              ? `Attachments (${loadedDocs.length})`
                              : `Manage Attachments${meta?.attachmentIds?.length ? ` (${meta.attachmentIds.length})` : ''}`}
                          </span>
                        </button>
                        {canEditProposal && meta ? (
                          <button
                            type="button"
                            onClick={() => {
                              setBidTask(null);
                              setEditingProposal(meta);
                              setBidAmount(String(meta.amountKes));
                              setBidProposal(meta.proposedApproach || '');
                              setBidExperience(meta.relevantExperience || '');
                              setBidSkillsText((meta.matchingSkills || []).join(', '));
                              setBidDeliveryTime(meta.estimatedDeliveryTime || '3 days');
                              setBidComments(meta.comments || '');
                            }}
                            className="px-3 py-1.5 rounded-[8px] border border-[#dce5f0] text-[#172b46] text-[12px] font-semibold inline-flex items-center gap-1.5 hover:bg-[#f3f6fa] cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Edit Proposal</span>
                          </button>
                        ) : null}
                        {canEditProposal ? (
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => void handleWithdrawBid(b.bidId)}
                            className="px-3.5 py-1.5 bg-white border border-[#f1c7c7] text-[#d34552] rounded-[8px] text-[12px] font-semibold hover:bg-[#fff0f0] cursor-pointer"
                          >
                            Withdraw Proposal
                          </button>
                        ) : null}
                      </div>

                      {loadedDocs ? (
                        <DocumentManagerPanel
                          taskId={b.taskId}
                          proposalId={b.bidId}
                          category="proposal_attachment"
                          documents={loadedDocs}
                          canUpload={canEditProposal}
                          canReplace={canEditProposal}
                          title="Proposal Supporting Files"
                          subtitle="Attach portfolio samples, workplan docs, or certifications"
                          emptyLabel="No files attached to this proposal yet."
                          onDocumentsChange={(nextDocs) => {
                            setProposalDocsMap((prev) => ({ ...prev, [b.bidId]: nextDocs }));
                            if (canEditProposal && meta) {
                              void updateStructuredProposal(b.bidId, {
                                attachmentIds: nextDocs.filter((d) => !d.isSuperseded).map((d) => d.docId),
                              }).catch(() => undefined);
                            }
                          }}
                        />
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          ) : null}

          {/* 3B. ACCEPTED PROPOSALS (AWAITING START WORK HANDSHAKE) */}
          {activeTab === 'accepted_proposals' ? (
            <div className="space-y-4">
              {acceptedProposalsAwaitingStart.length === 0 ? (
                <div className="swas-card rounded-[13px] p-10 text-center space-y-3">
                  <p className="swas-desc">
                    No accepted proposals waiting to start. Once a client or administrator accepts your proposal, it appears here for you to confirm and start work.
                  </p>
                  <div className="flex flex-wrap justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => switchTab('active_jobs')}
                      className="px-4 py-2 bg-[#e9f2ff] text-[#1265c8] rounded-[9px] text-[13px] font-semibold cursor-pointer"
                    >
                      View Active Jobs ({activeJobsList.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => switchTab('find_tasks')}
                      className="px-4 py-2 swas-btn-primary text-[13px] font-semibold rounded-[9px] cursor-pointer"
                    >
                      Browse Open Jobs
                    </button>
                  </div>
                </div>
              ) : (
                acceptedProposalsAwaitingStart.map((a) => {
                  const brief =
                    openMarketplaceTasks.find((t) => t.taskId === a.taskId) ||
                    publishedTasks.find((t) => t.taskId === a.taskId);
                  return (
                    <div key={a.assignmentId} className="swas-card rounded-[13px] p-5 space-y-3.5 border-l-4 border-l-[#15966b]">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="swas-heading-section">{a.taskTitle}</h3>
                            <span className="px-2 py-0.5 rounded border text-[11px] font-semibold text-[#15966b] bg-[#eaf8f2] border-[#bce8d4]">
                              Proposal Accepted · Ready to Start
                            </span>
                          </div>
                          <p className="swas-meta mt-1">
                            Client: <strong className="text-[#172b46]">{a.clientName || brief?.clientName || 'SWAS TASKS Client'}</strong>
                            {' · '}Agreed: <strong className="font-mono text-[#102b50]">{formatKes(a.agreedAmountKes)}</strong>
                            {a.deadline ? ` · Due ${formatDate(a.deadline)}` : ''}
                            {' · '}Accepted {formatDateTime(a.allocatedAt || a.createdAt)}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => void handleStartAssignmentWork(a.assignmentId)}
                            className="px-4 py-2 swas-btn-primary swas-btn-text rounded-[9px] inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Play className="w-4 h-4" />
                            <span>Confirm &amp; Start Work</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setActiveWorkspaceAssignmentId(a.assignmentId)}
                            className="px-3.5 py-2 rounded-[9px] border border-[#dce5f0] text-[#172b46] text-[12px] font-semibold hover:bg-[#f3f6fa] cursor-pointer"
                          >
                            Open Workspace
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedAssignmentId(a.assignmentId);
                              switchTab('messages');
                            }}
                            className="px-3.5 py-2 rounded-[9px] bg-[#e9f2ff] text-[#1265c8] text-[12px] font-semibold cursor-pointer"
                          >
                            SWAS CONNECT
                          </button>
                        </div>
                      </div>
                      {brief?.description ? (
                        <p className="text-[13px] text-[#42556f] bg-[#f9fbfe] border border-[#e1e8f2] rounded-[9px] p-3">
                          {brief.description}
                        </p>
                      ) : null}
                      <div className="grid sm:grid-cols-3 gap-3 text-[12px] bg-[#f9fbfe] border border-[#dce5f0] rounded-[9px] p-3">
                        <div>
                          <p className="text-[#5b6d85]">Payment Terms</p>
                          <p className="font-semibold text-[#172b46]">{formatPaymentArrangement(a.paymentArrangement)}</p>
                        </div>
                        <div>
                          <p className="text-[#5b6d85]">Delivery Format</p>
                          <p className="font-semibold text-[#172b46]">{brief?.expectedDeliveryFormat || 'Standard Deliverables'}</p>
                        </div>
                        <div>
                          <p className="text-[#5b6d85]">Requirements</p>
                          <p className="font-semibold text-[#172b46]">{brief?.requiredQualifications || 'As agreed in proposal'}</p>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ) : null}

          {/* 3C. ACTIVE JOBS (EXECUTION, PROGRESS UPDATES, DEADLINE COUNTDOWN) */}
          {activeTab === 'active_jobs' ? (
            <div className="space-y-4">
              {activeJobsList.length === 0 ? (
                <div className="swas-card rounded-[13px] p-10 text-center space-y-3">
                  <p className="swas-desc">No jobs currently in active execution.</p>
                  {acceptedProposalsAwaitingStart.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => switchTab('accepted_proposals')}
                      className="px-4 py-2 swas-btn-primary text-[13px] font-semibold rounded-[9px] cursor-pointer"
                    >
                      Start Accepted Proposals ({acceptedProposalsAwaitingStart.length})
                    </button>
                  ) : null}
                </div>
              ) : (
                activeJobsList.map((a) => {
                  const draft = progressDrafts[a.assignmentId] || {
                    percent: Number(a.progressPercent ?? 0),
                    note: a.progressNote || '',
                  };
                  const deadlineMs = a.deadline ? new Date(a.deadline).getTime() : NaN;
                  const diffMs = Number.isFinite(deadlineMs) ? deadlineMs - Date.now() : NaN;
                  const countdownLabel = Number.isNaN(diffMs)
                    ? 'Flexible deadline'
                    : diffMs <= 0
                    ? 'Past deadline'
                    : diffMs < 86400000
                    ? `${Math.max(1, Math.ceil(diffMs / 3600000))}h remaining`
                    : `${Math.ceil(diffMs / 86400000)}d remaining`;
                  const isSubmitBlocked = !submittableAssignments.some((s) => s.assignmentId === a.assignmentId);
                  return (
                    <div key={a.assignmentId} className="swas-card rounded-[13px] p-5 space-y-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="swas-heading-section">{a.taskTitle}</h3>
                            <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(a.status)}`}>
                              {a.status.replace(/_/g, ' ')}
                            </span>
                            <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold inline-flex items-center gap-1 ${Number.isFinite(diffMs) && diffMs <= 0 ? 'text-[#d34552] bg-[#fff0f0] border-[#f1c7c7]' : 'text-[#1265c8] bg-[#e9f2ff] border-[#b7cff0]'}`}>
                              <Clock className="w-3 h-3" />
                              {countdownLabel}
                            </span>
                          </div>
                          <p className="swas-meta mt-1">
                            Client: <strong className="text-[#172b46]">{a.clientName || 'SWAS TASKS Client'}</strong>
                            {' · '}Agreed <strong className="font-mono text-[#102b50]">{formatKes(a.agreedAmountKes)}</strong>
                            {a.startedAt ? ` · Started ${formatDateTime(a.startedAt)}` : ''}
                            {a.deadline ? ` · Due ${formatDate(a.deadline)}` : ''}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => setActiveWorkspaceAssignmentId(a.assignmentId)}
                            className="px-3.5 py-1.5 rounded-[8px] swas-btn-primary text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <ClipboardList className="w-3.5 h-3.5" />
                            <span>Open Task Workspace</span>
                          </button>
                          {!isSubmitBlocked ? (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedSubmitAssignmentId(a.assignmentId);
                                switchTab('submissions');
                              }}
                              className="px-3.5 py-1.5 rounded-[8px] bg-[#eaf8f2] border border-[#bce8d4] text-[#15966b] text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <Upload className="w-3.5 h-3.5" />
                              <span>Submit Work</span>
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedAssignmentId(a.assignmentId);
                              switchTab('messages');
                            }}
                            className="px-3.5 py-1.5 rounded-[8px] bg-[#e9f2ff] text-[#1265c8] text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                            <span>SWAS CONNECT</span>
                          </button>
                        </div>
                      </div>

                      <div className="rounded-[10px] bg-[#f9fbfe] border border-[#dce5f0] p-4 space-y-3">
                        <div className="flex items-center justify-between text-[12px]">
                          <span className="font-semibold text-[#172b46]">Working Progress</span>
                          <span className="font-mono font-bold text-[#1265c8]">{draft.percent}%</span>
                        </div>
                        <div className="h-2 w-full rounded-full bg-[#e3eaf3] overflow-hidden">
                          <div
                            className="h-full bg-[#1265c8] transition-all"
                            style={{ width: `${Math.min(100, Math.max(0, draft.percent))}%` }}
                          />
                        </div>
                        <div className="grid sm:grid-cols-12 gap-3 items-center pt-1">
                          <div className="sm:col-span-4">
                            <input
                              type="range"
                              min={0}
                              max={100}
                              step={5}
                              value={draft.percent}
                              onChange={(e) =>
                                setProgressDrafts((prev) => ({
                                  ...prev,
                                  [a.assignmentId]: { ...draft, percent: Number(e.target.value) },
                                }))
                              }
                              className="w-full accent-[#1265c8] cursor-pointer"
                            />
                          </div>
                          <div className="sm:col-span-5">
                            <input
                              type="text"
                              value={draft.note}
                              onChange={(e) =>
                                setProgressDrafts((prev) => ({
                                  ...prev,
                                  [a.assignmentId]: { ...draft, note: e.target.value },
                                }))
                              }
                              placeholder="Milestone update or working note..."
                              className="w-full px-3 py-1.5 bg-white border border-[#d7e2ef] rounded-[8px] text-[12px] text-[#172b46]"
                            />
                          </div>
                          <div className="sm:col-span-3 flex justify-end">
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={() => void handleSaveAssignmentProgress(a)}
                              className="w-full sm:w-auto px-3.5 py-1.5 rounded-[8px] bg-[#e9f2ff] text-[#1265c8] text-[12px] font-semibold hover:bg-[#dcebff] cursor-pointer"
                            >
                              Update Progress
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ) : null}

          {/* 4. ASSIGNMENTS & COMPLETED WORK */}
          {activeTab === 'assignments' || activeTab === 'completed' ? (
            <div className="space-y-4">
              {(activeTab === 'completed' ? completedAssignments : sortedAssignments).length === 0 ? (
                <div className="swas-card rounded-[13px] p-10 text-center swas-desc">
                  {activeTab === 'completed' ? 'No completed tasks yet.' : 'No active assignments yet.'}
                </div>
              ) : (
                (activeTab === 'completed' ? completedAssignments : sortedAssignments).map((a) => {
                  const advTarget = a.advanceAmountKes ?? 0;
                  const balTarget = a.remainingBalanceKes ?? Math.max(0, a.agreedAmountKes - advTarget);
                  const advPaid = a.advancePaidKes ?? 0;
                  const balPaid = a.finalPaidKes ?? 0;
                  const myMember = a.teamMembers?.find((m) => m.uid === uid);
                  const clientDisplay =
                    a.clientName ||
                    publishedTasks.find((t) => t.taskId === a.taskId)?.clientName ||
                    'SWAS TASKS Client';
                  const canStart = !a.startedAt && a.status !== 'completed' && a.status !== 'cancelled';
                  const canSubmitNow = submittableAssignments.some((s) => s.assignmentId === a.assignmentId);
                  return (
                    <div key={a.assignmentId} className="swas-card rounded-[13px] p-5 space-y-3.5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="swas-heading-section">{a.taskTitle}</h3>
                            <span
                              className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                                a.status
                              )}`}
                            >
                              {a.status.replace(/_/g, ' ')}
                            </span>
                            {a.supervisionStatus ? (
                              <span
                                className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                                  a.supervisionStatus
                                )}`}
                              >
                                Review: {a.supervisionStatus.replace(/_/g, ' ')}
                              </span>
                            ) : null}
                            {a.fundingStatus ? (
                              <span
                                className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                                  a.fundingStatus
                                )}`}
                              >
                                {a.fundingStatus.replace(/_/g, ' ')}
                              </span>
                            ) : null}
                          </div>
                          <p className="swas-meta mt-1">
                            Client: <strong className="text-[#172b46]">{clientDisplay}</strong> &middot; Agreed{' '}
                            <strong className="font-mono text-[#172b46]">{formatKes(a.agreedAmountKes)}</strong>
                            {a.deadline ? ` · Due ${formatDate(a.deadline)}` : ''}
                            {a.startedAt ? ` · Started ${formatDate(a.startedAt)}` : ''}
                            {a.allocationType === 'team' ? (
                              <>
                                {' '}
                                &middot; Team:{' '}
                                <strong className="text-[#1265c8]">{a.teamName || 'Assigned Team'}</strong>
                                {myMember ? ` (Your share: ${myMember.sharePercent}%)` : ''}
                              </>
                            ) : null}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {canStart ? (
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={() => void handleStartAssignmentWork(a.assignmentId)}
                              className="px-3.5 py-1.5 rounded-[8px] bg-[#eaf8f2] border border-[#bce8d4] text-[#15966b] text-[12px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                            >
                              <Play className="w-3.5 h-3.5" />
                              <span>Start Work</span>
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => setActiveWorkspaceAssignmentId(a.assignmentId)}
                            className="px-3.5 py-1.5 rounded-[8px] swas-btn-primary text-[12px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                          >
                            <ClipboardList className="w-3.5 h-3.5" />
                            <span>Open Task Workspace</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedAssignmentId(a.assignmentId);
                              switchTab('messages');
                            }}
                            className="px-3.5 py-1.5 rounded-[8px] bg-[#e9f2ff] text-[#1265c8] text-[12px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                            <span>Message Client</span>
                          </button>
                          {canSubmitNow ? (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedSubmitAssignmentId(a.assignmentId);
                                switchTab('submissions');
                              }}
                              className="px-3.5 py-1.5 rounded-[8px] swas-btn-primary text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <Upload className="w-3.5 h-3.5" />
                              <span>Submit Deliverable</span>
                            </button>
                          ) : null}
                          {a.status !== 'completed' && a.status !== 'disputed' ? (
                            <button
                              type="button"
                              onClick={() => setDisputeAssignment(a)}
                              className="px-3.5 py-1.5 rounded-[8px] bg-white border border-[#f1c7c7] text-[#d34552] text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              <span>Dispute</span>
                            </button>
                          ) : null}
                        </div>
                      </div>

                      {typeof a.progressPercent === 'number' ? (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[11px] text-[#5b6d85]">
                            <span>Execution Progress{a.progressNote ? ` · ${a.progressNote}` : ''}</span>
                            <span className="font-mono font-semibold text-[#1265c8]">{a.progressPercent}%</span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-[#e3eaf3] overflow-hidden">
                            <div
                              className="h-full bg-[#1265c8]"
                              style={{ width: `${Math.min(100, Math.max(0, a.progressPercent))}%` }}
                            />
                          </div>
                        </div>
                      ) : null}

                      <div className="rounded-[10px] bg-[#f9fbfe] border border-[#dce5f0] p-3.5 grid sm:grid-cols-2 lg:grid-cols-4 gap-3 text-[12px]">
                        <div>
                          <p className="text-[#5b6d85]">Payment Arrangement</p>
                          <p className="font-semibold text-[#172b46] mt-0.5">
                            {formatPaymentArrangement(a.paymentArrangement)}
                          </p>
                        </div>
                        <div>
                          <p className="text-[#5b6d85]">Advance Allocation</p>
                          <p className="font-mono font-semibold text-[#102b50] mt-0.5">
                            {formatKes(advTarget)} <span className="text-[#15966b]">(Paid {formatKes(advPaid)})</span>
                          </p>
                          {a.advancePaidAt ? (
                            <p className="text-[11px] text-[#15966b]">Released {formatDate(a.advancePaidAt)}</p>
                          ) : null}
                        </div>
                        <div>
                          <p className="text-[#5b6d85]">Post-Approval Balance</p>
                          <p className="font-mono font-semibold text-[#102b50] mt-0.5">
                            {formatKes(balTarget)} <span className="text-[#15966b]">(Paid {formatKes(balPaid)})</span>
                          </p>
                          {a.finalPaidAt ? (
                            <p className="text-[11px] text-[#15966b]">Released {formatDate(a.finalPaidAt)}</p>
                          ) : null}
                        </div>
                        <div>
                          <p className="text-[#5b6d85]">Funding &amp; Approval Gate</p>
                          <p className="font-semibold text-[#172b46] mt-0.5">
                            <span className="font-mono">{formatKes(a.fundedAmountKes ?? 0)}</span> funded &middot;{' '}
                            {a.approvalRequired === false ? 'Approval optional' : 'Approval required'}
                          </p>
                        </div>
                        {a.teamMembers && a.teamMembers.length > 0 ? (
                          <div className="sm:col-span-2 lg:col-span-4 border-t border-[#e8eef7] pt-2 text-[#42556f]">
                            <span className="font-semibold text-[#172b46]">Team Members &amp; Split:</span>{' '}
                            {a.teamMembers
                              .map((m) => `${m.name} (${m.sharePercent ?? 0}%${m.role ? ` · ${m.role}` : ''})`)
                              .join(', ')}
                          </div>
                        ) : null}
                        {a.paymentConditions ? (
                          <div className="sm:col-span-2 lg:col-span-4 border-t border-[#e8eef7] pt-2 text-[#42556f]">
                            <span className="font-semibold text-[#172b46]">Payment Conditions:</span>{' '}
                            {a.paymentConditions}
                          </div>
                        ) : null}
                      </div>

                      {a.correctionNotes ? (
                        <div className="rounded-[9px] bg-[#fff8e6] border border-[#f0d590] p-3 text-[12px] text-[#9a6700]">
                          <strong>Supervision / Correction Feedback:</strong> {a.correctionNotes}
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          ) : null}

          {/* 5. SUBMIT WORK & DELIVERABLE HISTORY */}
          {activeTab === 'submissions' ? (
            <div className="space-y-6">
              {submittableAssignments.length > 0 ? (
                (() => {
                  const selectedAsg =
                    submittableAssignments.find((a) => a.assignmentId === selectedSubmitAssignmentId) ||
                    submittableAssignments[0];
                  const priorSubsCount = sortedSubmissions.filter(
                    (s) => s.assignmentId === selectedAsg.assignmentId
                  ).length;
                  const nextVersion = priorSubsCount + 1;
                  return (
                    <form
                      onSubmit={(e) => void handleSubmitDeliverable(e, selectedAsg)}
                      className="swas-card rounded-[14px] p-5 space-y-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e1e8f2] pb-3">
                        <div>
                          <h3 className="swas-heading-section">Submit Completed Work</h3>
                          <p className="swas-meta">
                            Upload final files or deliverable links for client review and 90-minute administrative quality verification.
                          </p>
                        </div>
                        <span className="px-2.5 py-1 rounded-[7px] bg-[#e9f2ff] border border-[#b7cff0] font-mono text-[12px] font-bold text-[#1265c8]">
                          Version v{nextVersion}
                        </span>
                      </div>

                      <div className="grid sm:grid-cols-2 gap-4">
                        <div>
                          <label className="block swas-label mb-1">Assignment *</label>
                          <select
                            value={selectedAsg.assignmentId}
                            onChange={(e) => setSelectedSubmitAssignmentId(e.target.value)}
                            className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                          >
                            {submittableAssignments.map((a) => (
                              <option key={a.assignmentId} value={a.assignmentId}>
                                {a.taskTitle} ({formatKes(a.agreedAmountKes)})
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block swas-label mb-1">Deliverable Title</label>
                          <input
                            type="text"
                            value={deliverableTitle}
                            onChange={(e) => setDeliverableTitle(e.target.value)}
                            placeholder={`e.g. Final Deliverable Package v${nextVersion}`}
                            className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block swas-label mb-1">Work Summary &amp; Notes *</label>
                        <textarea
                          rows={4}
                          required
                          value={deliverableSummary}
                          onChange={(e) => setDeliverableSummary(e.target.value)}
                          placeholder="Summarize deliverables, methods used, and what files are attached..."
                          className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                        />
                      </div>

                      <div>
                        <label className="block swas-label mb-1">External Deliverable Link (Optional)</label>
                        <input
                          type="url"
                          value={deliverableUrl}
                          onChange={(e) => setDeliverableUrl(e.target.value)}
                          placeholder="https://..."
                          className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                        />
                      </div>

                      <DocumentManagerPanel
                        taskId={selectedAsg.taskId}
                        assignmentId={selectedAsg.assignmentId}
                        category="deliverable_submission"
                        documents={deliverableDocs}
                        canUpload
                        canReplace
                        title="Upload Deliverable Files (PDF, DOCX, XLSX, PPTX, ZIP, Images)"
                        subtitle="Files are securely uploaded to SWAS TASKS Storage and attached to this submission"
                        emptyLabel="No files uploaded yet. Add attachments above or paste an external URL."
                        onDocumentsChange={setDeliverableDocs}
                      />

                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={busyAction}
                          className="px-5 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] inline-flex items-center gap-2 cursor-pointer"
                        >
                          <Upload className="w-4 h-4" />
                          <span>{busyAction ? 'Submitting...' : `Submit Deliverable v${nextVersion} for Review`}</span>
                        </button>
                      </div>
                    </form>
                  );
                })()
              ) : activeAssignments.length > 0 ? (
                <div className="swas-card rounded-[13px] p-4 bg-[#f7faff] border-[#b7cff0] text-[13px] text-[#1265c8]">
                  Your active deliverables are currently awaiting client or administrative review. New submissions unlock automatically if revisions are requested.
                </div>
              ) : null}

              <div className="space-y-4">
                <h3 className="swas-heading-section">Submission History</h3>
                {sortedSubmissions.length === 0 ? (
                  <div className="swas-card rounded-[13px] p-10 text-center swas-desc">
                    No deliverables submitted yet.
                  </div>
                ) : (
                  sortedSubmissions.map((s) => (
                    <div key={s.submissionId} className="swas-card rounded-[13px] p-5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="swas-heading-card">{s.title || s.taskTitle}</h4>
                          <span className="px-2 py-0.5 rounded bg-[#f3f6fa] border border-[#dce5f0] font-mono text-[11px] font-bold text-[#172b46]">
                            v{s.version || s.revisionCount || 1}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                              s.status
                            )}`}
                          >
                            {s.status.replace(/_/g, ' ')}
                          </span>
                          {s.clientApprovedAt ? (
                            <span className="px-2 py-0.5 rounded border text-[11px] font-semibold text-[#15966b] bg-[#eaf8f2] border-[#bce8d4]">
                              Client Approved {formatDate(s.clientApprovedAt)}
                            </span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          onClick={() => setActiveWorkspaceAssignmentId(s.assignmentId)}
                          className="px-3 py-1 rounded-[8px] border border-[#dce5f0] text-[#1265c8] text-[12px] font-semibold hover:bg-[#f3f6fa] cursor-pointer"
                        >
                          Open Workspace
                        </button>
                      </div>
                      <p className="swas-meta">
                        Task: {s.taskTitle} &middot; Submitted {formatDateTime(s.createdAt)}
                        {s.status === 'under_admin_review' && s.reviewDeadlineAt
                          ? ` · Admin QA SLA Target: ${formatDateTime(s.reviewDeadlineAt)}`
                          : ''}
                      </p>
                      <p className="text-[14px] text-[#42556f] whitespace-pre-line">{s.summary}</p>
                      {s.deliverableUrl ? (
                        <a
                          href={s.deliverableUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#1265c8] hover:underline"
                        >
                          <span>View Deliverable Link</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      ) : null}
                      {s.reviewerNote ? (
                        <p className="text-[12px] text-[#9a6700] bg-[#fff8e6] border border-[#f0d590] rounded-[8px] p-2.5">
                          <strong>Reviewer Feedback:</strong> {s.reviewerNote}
                        </p>
                      ) : null}
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : null}

          {/* 5B. REVISION REQUESTS */}
          {activeTab === 'revision_requests' ? (
            <div className="space-y-4">
              {revisionRequestsList.length === 0 ? (
                <div className="swas-card rounded-[13px] p-10 text-center swas-desc">
                  No active revision requests. Any corrections requested by clients or administrators will appear here.
                </div>
              ) : (
                revisionRequestsList.map((a) => {
                  const latestSub = sortedSubmissions.find((s) => s.assignmentId === a.assignmentId);
                  return (
                    <div key={a.assignmentId} className="swas-card rounded-[13px] p-5 space-y-3 border-l-4 border-l-[#d99527]">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="swas-heading-section">{a.taskTitle}</h3>
                            <span className="px-2 py-0.5 rounded border text-[11px] font-semibold text-[#9a6700] bg-[#fff8e6] border-[#f0d590]">
                              Corrections Requested
                            </span>
                          </div>
                          <p className="swas-meta mt-1">
                            Client: {a.clientName || 'SWAS TASKS Client'} &middot; Agreed {formatKes(a.agreedAmountKes)}
                            {a.deadline ? ` · Due ${formatDate(a.deadline)}` : ''}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedSubmitAssignmentId(a.assignmentId);
                              switchTab('submissions');
                            }}
                            className="px-4 py-2 swas-btn-primary text-[12px] font-semibold rounded-[8px] inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            <span>Resubmit Updated Version</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setActiveWorkspaceAssignmentId(a.assignmentId)}
                            className="px-3.5 py-2 rounded-[8px] border border-[#dce5f0] text-[#172b46] text-[12px] font-semibold hover:bg-[#f3f6fa] cursor-pointer"
                          >
                            Open Workspace
                          </button>
                        </div>
                      </div>
                      <div className="rounded-[9px] bg-[#fff8e6] border border-[#f0d590] p-3.5 text-[13px] text-[#9a6700] space-y-1">
                        <p className="font-semibold">Requested Changes / Notes:</p>
                        <p>{a.correctionNotes || latestSub?.reviewerNote || 'Please review feedback in the workspace and upload a revised version.'}</p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ) : null}

          {/* 6. FINANCIAL CENTRE */}
          {activeTab === 'wallet' ? (
            <div className="space-y-6">
              <div className="grid sm:grid-cols-3 gap-4">
                <div className="swas-card rounded-[13px] p-5">
                  <p className="swas-meta">Available Balance</p>
                  <p className="mt-1.5 swas-stat text-[#15966b]">{formatKes(wallet?.availableBalanceKes)}</p>
                  <p className="mt-1 swas-meta">Eligible for KES payout request</p>
                </div>
                <div className="swas-card rounded-[13px] p-5">
                  <p className="swas-meta">Pending Escrow</p>
                  <p className="mt-1.5 swas-stat text-[#d99527]">{formatKes(wallet?.pendingEscrowKes)}</p>
                  <p className="mt-1 swas-meta">Releases after client sign-off</p>
                </div>
                <div className="swas-card rounded-[13px] p-5">
                  <p className="swas-meta">Lifetime Earned</p>
                  <p className="mt-1.5 swas-stat text-[#102b50]">{formatKes(wallet?.totalEarnedKes)}</p>
                  <p className="mt-1 swas-meta">Min withdrawal: {formatKes(minWithdrawalKes)}</p>
                </div>
              </div>

              <div className="grid lg:grid-cols-12 gap-6">
                <form onSubmit={handleRequestWithdrawal} className="lg:col-span-5 swas-card rounded-[13px] p-6 space-y-4">
                  <h2 className="swas-heading-section">Request KES Withdrawal</h2>
                  <p className="swas-desc">
                    {gatewayStatus?.paymentGateway?.mpesaConfigured
                      ? `Payouts route via M-Pesa (${gatewayStatus.paymentGateway.mpesaEnvironment || 'live'}).`
                      : 'Withdrawals are reviewed and settled by SWAS TASKS Finance Control. Live automated M-Pesa B2C awaits gateway credentials.'}
                  </p>
                  <div>
                    <label className="block swas-label mb-1">Amount (KES) *</label>
                    <input
                      type="number"
                      min={minWithdrawalKes}
                      required
                      value={withdrawAmount}
                      onChange={(e) => setWithdrawAmount(e.target.value)}
                      placeholder={String(minWithdrawalKes)}
                      className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    />
                  </div>
                  <div>
                    <label className="block swas-label mb-1">Destination Channel *</label>
                    <select
                      value={withdrawDestType}
                      onChange={(e) => setWithdrawDestType(e.target.value as 'mpesa' | 'bank')}
                      className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    >
                      <option value="mpesa">M-Pesa Mobile Money</option>
                      <option value="bank">Kenyan Bank Account</option>
                    </select>
                  </div>
                  <div>
                    <label className="block swas-label mb-1">Phone / Account Reference *</label>
                    <input
                      type="text"
                      required
                      value={withdrawDestMasked}
                      onChange={(e) => setWithdrawDestMasked(e.target.value)}
                      placeholder="+2547... or Bank Ref"
                      className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busyAction}
                    className="w-full py-2.5 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer"
                  >
                    Submit Withdrawal Request
                  </button>
                </form>

                <div className="lg:col-span-7 swas-card rounded-[13px] overflow-hidden">
                  <div className="p-5 border-b border-[#e1e8f2]">
                    <h3 className="swas-heading-section">Withdrawal &amp; Transaction History</h3>
                  </div>
                  {sortedWithdrawals.length === 0 && sortedTransactions.length === 0 ? (
                    <p className="p-10 text-center swas-desc">No financial records yet.</p>
                  ) : (
                    <div className="divide-y divide-[#e1e8f2]">
                      {sortedWithdrawals.map((w) => (
                        <div key={w.withdrawalId} className="p-4 flex items-center justify-between gap-3">
                          <div>
                            <p className="text-[14px] font-semibold text-[#172b46]">
                              Withdrawal ({w.destinationType.toUpperCase()}) &middot; {w.destinationMasked}
                            </p>
                            <p className="swas-meta">{formatDateTime(w.createdAt)}</p>
                          </div>
                          <div className="text-right">
                            <p className="font-mono font-bold text-[#102b50]">{formatKes(w.amountKes)}</p>
                            <span
                              className={`inline-block mt-1 px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                                w.status
                              )}`}
                            >
                              {w.status}
                            </span>
                          </div>
                        </div>
                      ))}
                      {sortedTransactions.map((tx) => (
                        <div key={tx.transactionId} className="p-4 flex items-center justify-between gap-3">
                          <div>
                            <p className="text-[14px] font-semibold text-[#172b46] capitalize">
                              {formatTxType(tx.type)}
                            </p>
                            <p className="swas-meta">
                              {formatDateTime(tx.createdAt)}
                              {tx.note ? ` · ${tx.note}` : ''}
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="font-mono font-bold text-[#15966b]">{formatKes(tx.amountKes)}</p>
                            <span
                              className={`inline-block mt-1 px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                                tx.status
                              )}`}
                            >
                              {tx.status}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : null}

          {/* 7. MESSAGES */}
          {activeTab === 'messages' ? (
            <div className="swas-card rounded-[14px] overflow-hidden grid grid-cols-1 lg:grid-cols-12 min-h-[520px]">
              <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-[#e1e8f2] divide-y divide-[#e1e8f2]">
                <div className="px-4 py-3 bg-[#f9fbfe] text-[12px] font-semibold uppercase tracking-wide text-[#5b6d85]">
                  Assignment Threads ({assignments.length})
                </div>
                {assignments.length === 0 ? (
                  <p className="p-6 swas-desc">Win an assignment to message the client directly.</p>
                ) : (
                  assignments.map((a) => (
                    <button
                      key={a.assignmentId}
                      type="button"
                      onClick={() => setSelectedAssignmentId(a.assignmentId)}
                      className={`w-full text-left p-4 transition cursor-pointer ${
                        selectedAssignmentId === a.assignmentId ? 'bg-[#e9f2ff]' : 'hover:bg-[#f9fbfe]'
                      }`}
                    >
                      <p className="text-[14px] font-semibold text-[#172b46] truncate">
                        {a.clientName ||
                          publishedTasks.find((t) => t.taskId === a.taskId)?.clientName ||
                          'Client'}
                      </p>
                      <p className="text-[12px] font-medium text-[#1265c8] truncate mt-0.5">{a.taskTitle}</p>
                    </button>
                  ))
                )}
              </div>

              <div className="lg:col-span-8 flex flex-col justify-between bg-[#f9fbfe]">
                {selectedAssignmentId ? (
                  <>
                    <div className="flex-1 p-5 space-y-3 overflow-y-auto max-h-[380px]">
                      {messages
                        .filter((m) => m.assignmentId === selectedAssignmentId)
                        .map((m) => {
                          const isOwn = m.senderUid === uid;
                          return (
                            <div key={m.messageId} className={`flex flex-col ${isOwn ? 'items-end' : 'items-start'}`}>
                              <div
                                className={`max-w-[82%] rounded-[12px] px-4 py-2.5 text-[14px] ${
                                  isOwn
                                    ? 'bg-[#1265c8] text-white'
                                    : 'bg-white border border-[#dce5f0] text-[#42556f]'
                                }`}
                              >
                                <p className="whitespace-pre-line">{m.body}</p>
                              </div>
                              <span className="swas-meta mt-1">{formatDateTime(m.createdAt)}</span>
                            </div>
                          );
                        })}
                    </div>
                    <form onSubmit={handleSendMessage} className="p-4 bg-white border-t border-[#e1e8f2] flex gap-2.5">
                      <input
                        type="text"
                        value={messageBody}
                        onChange={(e) => setMessageBody(e.target.value)}
                        placeholder="Write a message to the client..."
                        className="flex-1 px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                      />
                      <button
                        type="submit"
                        disabled={busyAction || !messageBody.trim()}
                        className="px-4 py-2 swas-btn-primary swas-btn-text rounded-[9px] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Send className="w-4 h-4" />
                        <span>Send</span>
                      </button>
                    </form>
                  </>
                ) : (
                  <div className="flex-1 flex items-center justify-center p-8 swas-desc">
                    Select an assignment conversation.
                  </div>
                )}
              </div>
            </div>
          ) : null}

          {/* 8. NOTIFICATIONS */}
          {activeTab === 'notifications' ? (
            <div className="swas-card rounded-[13px] divide-y divide-[#e1e8f2]">
              {sortedNotifications.length === 0 ? (
                <p className="p-10 text-center swas-desc">No notifications yet.</p>
              ) : (
                sortedNotifications.map((n) => (
                  <div key={n.notificationId} className="p-4 flex items-start justify-between gap-4">
                    <div>
                      <p className="text-[14px] font-semibold text-[#172b46]">{n.title}</p>
                      <p className="swas-body mt-0.5">{n.message}</p>
                      <p className="swas-meta mt-1">{formatDateTime(n.createdAt)}</p>
                    </div>
                    {!n.read ? (
                      <button
                        type="button"
                        onClick={() => void markNotificationRead(n.notificationId)}
                        className="px-3 py-1 rounded-[8px] bg-[#e9f2ff] text-[#1265c8] text-[12px] font-semibold shrink-0 cursor-pointer"
                      >
                        Mark read
                      </button>
                    ) : (
                      <span className="swas-meta shrink-0">Read</span>
                    )}
                  </div>
                ))
              )}
            </div>
          ) : null}

          {/* 9. HELP & SUPPORT */}
          {activeTab === 'support' ? (
            <div className="space-y-6">
              <WhatsAppSupportWidget
                variant="inline"
                category="Worker Workspace Support"
                title="Primary Support Desk — Chat on WhatsApp"
                description={`Need quick assistance with assignments, submissions, or payouts? Chat directly with SWAS TASKS Customer Support on WhatsApp. Account verification and security notices continue via ${OFFICIAL_PLATFORM_EMAIL}.`}
                showAgentRoster
                onNavigate={onNavigate}
              />

              <div className="grid lg:grid-cols-12 gap-6">
                <div className="lg:col-span-5 swas-card rounded-[13px] p-6">
                  <h2 className="swas-heading-section">Open a Support Ticket</h2>
                  <p className="swas-desc mt-1">
                    Submit a structured case ticket for assignment, verification, or payout inquiries.
                  </p>
                  <form onSubmit={handleSubmitTicket} className="mt-5 space-y-4">
                    <div>
                      <label className="block swas-label mb-1">Subject *</label>
                      <input
                        type="text"
                        required
                        value={ticketSubject}
                        onChange={(e) => setTicketSubject(e.target.value)}
                        className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                      />
                    </div>
                    <div>
                      <label className="block swas-label mb-1">Priority</label>
                      <select
                        value={ticketPriority}
                        onChange={(e) =>
                          setTicketPriority(e.target.value as 'low' | 'medium' | 'high' | 'urgent')
                        }
                        className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                      >
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                        <option value="urgent">Urgent</option>
                      </select>
                    </div>
                    <div>
                      <label className="block swas-label mb-1">Description *</label>
                      <textarea
                        rows={4}
                        required
                        value={ticketDesc}
                        onChange={(e) => setTicketDesc(e.target.value)}
                        className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                      />
                    </div>
                    <button type="submit" disabled={busyAction} className="w-full py-2.5 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer">
                      Submit Ticket
                    </button>
                  </form>
                </div>
                <div className="lg:col-span-7 swas-card rounded-[13px] p-6">
                  <h3 className="swas-heading-section mb-4">Your Support Tickets ({tickets.length})</h3>
                  {tickets.length === 0 ? (
                    <p className="swas-desc py-8 text-center">No support tickets submitted.</p>
                  ) : (
                    <div className="space-y-3">
                      {tickets.map((t) => (
                        <div key={t.ticketId} className="p-4 rounded-[10px] bg-[#f9fbfe] border border-[#dce5f0]">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-[14px] font-semibold text-[#172b46]">{t.subject}</p>
                            <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(t.status)}`}>
                              {t.status.replace(/_/g, ' ')}
                            </span>
                          </div>
                          <p className="swas-desc mt-1">{t.description}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : null}

          {/* 10. PROFILE & SETTINGS */}
          {activeTab === 'portfolio' ? (
            <div className="grid lg:grid-cols-12 gap-6">
              <form onSubmit={handleSaveProfile} className="lg:col-span-7 swas-card rounded-[13px] p-6 space-y-4">
                <h2 className="swas-heading-section">Worker Profile &amp; Skills</h2>
                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block swas-label mb-1">Professional Title</label>
                    <input
                      type="text"
                      value={profTitle}
                      onChange={(e) => setProfTitle(e.target.value)}
                      className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    />
                  </div>
                  <div>
                    <label className="block swas-label mb-1">Specialization</label>
                    <input
                      type="text"
                      value={profSpec}
                      onChange={(e) => setProfSpec(e.target.value)}
                      className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    />
                  </div>
                  <div>
                    <label className="block swas-label mb-1">Skills (comma-separated)</label>
                    <input
                      type="text"
                      value={profSkills}
                      onChange={(e) => setProfSkills(e.target.value)}
                      className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    />
                  </div>
                  <div>
                    <label className="block swas-label mb-1">Experience</label>
                    <input
                      type="text"
                      value={profExp}
                      onChange={(e) => setProfExp(e.target.value)}
                      className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block swas-label mb-1">Phone Number (International E.164)</label>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <select
                        value={profDialCode}
                        onChange={(e) => setProfDialCode(e.target.value)}
                        className="px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                      >
                        {COUNTRY_DIAL_OPTIONS.map((opt) => (
                          <option key={opt.iso} value={opt.dialCode}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <input
                        type="tel"
                        value={profPhone}
                        onChange={(e) => setProfPhone(e.target.value)}
                        placeholder="0712345678 or +254712345678"
                        className="sm:col-span-2 px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                      />
                    </div>
                    {profPhone.trim() ? (
                      <p className="mt-1 text-[11px] text-[#5b6d85]">
                        {(() => {
                          const res = normalizeInternationalPhone(profPhone, profDialCode || '+254');
                          return res.ok
                            ? `Normalized WhatsApp / SMS number: ${res.e164}`
                            : res.error;
                        })()}
                      </p>
                    ) : null}
                  </div>
                  <div>
                    <label className="block swas-label mb-1">Town / City</label>
                    <input
                      type="text"
                      value={profTown}
                      onChange={(e) => setProfTown(e.target.value)}
                      className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block swas-label mb-1">Portfolio URL</label>
                    <input
                      type="url"
                      value={profPortfolio}
                      onChange={(e) => setProfPortfolio(e.target.value)}
                      className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    />
                  </div>
                </div>
                <button type="submit" disabled={busyAction} className="px-5 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer">
                  Save Worker Profile
                </button>
              </form>

              <div className="lg:col-span-5 space-y-5">
                <div className="swas-card rounded-[13px] p-6 space-y-3">
                  <h3 className="swas-heading-card flex items-center gap-2">
                    <Lock className="w-4 h-4 text-[#1265c8]" />
                    <span>Account Security</span>
                  </h3>
                  <p className="swas-desc">
                    Signed in as <strong className="text-[#172b46]">{firebaseUser?.email || userProfile?.email}</strong>
                  </p>
                  {resetSentMsg ? (
                    <div className="p-3 rounded-[9px] bg-[#eaf8f2] border border-[#bce8d4] text-[12px] text-[#15966b]">
                      {resetSentMsg}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => void handleSendPasswordReset()}
                    className="px-4 py-2 bg-white border border-[#dce5f0] text-[#172b46] swas-btn-text rounded-[9px] hover:bg-[#f3f6fa] cursor-pointer whitespace-nowrap"
                  >
                    Send Password Reset Email
                  </button>

                  <form
                    onSubmit={handleRequestEmailChange}
                    className="pt-4 mt-2 border-t border-[#e5edf6] space-y-3"
                  >
                    <p className="text-[13px] font-semibold text-[#172b46]">
                      Update Account Email Address
                    </p>
                    <p className="text-[12px] text-[#5b6d85]">
                      A verification link is sent to your new address before the change takes effect.
                    </p>
                    {emailChangeMsg ? (
                      <div
                        className={`p-3 rounded-[9px] border text-[12px] ${
                          emailChangeMsg.type === 'ok'
                            ? 'bg-[#eaf8f2] border-[#bce8d4] text-[#15966b]'
                            : 'bg-[#fff2f2] border-[#f2c6c6] text-[#b42318]'
                        }`}
                      >
                        {emailChangeMsg.text}
                      </div>
                    ) : null}
                    <div className="space-y-2">
                      <input
                        type="email"
                        required
                        value={newEmailInput}
                        onChange={(e) => setNewEmailInput(e.target.value)}
                        placeholder="New email address"
                        className="w-full px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] text-[13px]"
                      />
                      <input
                        type="password"
                        value={currentPasswordInput}
                        onChange={(e) => setCurrentPasswordInput(e.target.value)}
                        placeholder="Current password (required for password accounts)"
                        className="w-full px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] text-[13px]"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={emailChangeBusy || !newEmailInput.trim()}
                      className="px-4 py-2 bg-[#1265c8] hover:bg-[#0d52a7] text-white swas-btn-text rounded-[9px] cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    >
                      {emailChangeBusy ? 'Sending Verification Link...' : 'Verify & Change Email'}
                    </button>
                  </form>
                </div>

                <NotificationPreferencesCard role="worker" />

                <div className="swas-card rounded-[13px] p-6 space-y-3">
                  <h3 className="swas-heading-card">Governance &amp; Policies</h3>
                  <div className="flex flex-wrap gap-2">
                    {['workplace-operating-rules', 'earnings', 'withdrawal-governance', 'user-conduct'].map((slug) => (
                      <button
                        key={slug}
                        type="button"
                        onClick={() => openPolicySlug(slug)}
                        className="px-3 py-1.5 rounded-[8px] bg-[#e9f2ff] text-[#1265c8] text-[12px] font-semibold hover:bg-[#dcebff] cursor-pointer"
                      >
                        {WORKER_POLICY_TITLES[slug] || slug}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ) : null}
            </>
          )}
        </main>
      </div>

      {/* Mobile Bottom 5-Button Bar */}
      <nav
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white border-t border-[#dce5f0] grid grid-cols-5 h-14 pb-safe box-content"
        aria-label="Mobile Worker Navigation"
      >
        {MOBILE_BOTTOM_NAV.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => switchTab(item.id)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
                active ? 'text-[#1265c8]' : 'text-[#5b6d85]'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Structured Proposal Modal (Create / Edit) */}
      {bidTask || editingProposal ? (
        <div className="fixed inset-0 z-50 bg-[#0b203d]/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-xl bg-white border border-[#dce5f0] rounded-[14px] p-6 shadow-2xl space-y-4 my-8">
            <div className="flex items-center justify-between">
              <h3 className="swas-heading-section">
                {editingProposal ? 'Edit Structured Proposal' : 'Submit Structured Proposal'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setBidTask(null);
                  setEditingProposal(null);
                }}
                className="p-1.5 text-[#5b6d85] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="swas-desc">
              Task: <strong>{bidTask?.title || editingProposal?.taskTitle || 'Task'}</strong>
              {bidTask ? (
                <>
                  {' '}
                  (Budget {formatKes(bidTask.budgetKes)}) &middot; Payment:{' '}
                  <strong>{formatPaymentArrangement(bidTask.paymentArrangement)}</strong>
                </>
              ) : null}
            </p>
            <form onSubmit={handleSubmitBid} className="space-y-4">
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block swas-label mb-1">Proposed Rate (KES) *</label>
                  <input
                    type="number"
                    min={50}
                    required
                    value={bidAmount}
                    onChange={(e) => setBidAmount(e.target.value)}
                    className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                  />
                </div>
                <div>
                  <label className="block swas-label mb-1">Estimated Delivery Timeline *</label>
                  <input
                    type="text"
                    required
                    value={bidDeliveryTime}
                    onChange={(e) => setBidDeliveryTime(e.target.value)}
                    placeholder="e.g. 3 days / 48 hours"
                    className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                  />
                </div>
              </div>
              <div>
                <label className="block swas-label mb-1">Proposed Approach &amp; Execution Plan *</label>
                <textarea
                  rows={4}
                  required
                  minLength={15}
                  value={bidProposal}
                  onChange={(e) => setBidProposal(e.target.value)}
                  placeholder="Describe your step-by-step methodology, tools, and quality assurance..."
                  className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                />
              </div>
              <div>
                <label className="block swas-label mb-1">Relevant Experience</label>
                <textarea
                  rows={2}
                  value={bidExperience}
                  onChange={(e) => setBidExperience(e.target.value)}
                  placeholder="Highlight similar delivered briefs..."
                  className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                />
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block swas-label mb-1">Matching Skills (comma-separated)</label>
                  <input
                    type="text"
                    value={bidSkillsText}
                    onChange={(e) => setBidSkillsText(e.target.value)}
                    placeholder="Excel, Verification, Research"
                    className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                  />
                </div>
                <div>
                  <label className="block swas-label mb-1">Additional Notes</label>
                  <input
                    type="text"
                    value={bidComments}
                    onChange={(e) => setBidComments(e.target.value)}
                    placeholder="Optional questions or clarifications"
                    className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setBidTask(null);
                    setEditingProposal(null);
                  }}
                  className="px-4 py-2 bg-white border border-[#dce5f0] text-[#42556f] rounded-[9px] text-[13px] font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction}
                  className="px-4 py-2 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer"
                >
                  {busyAction ? 'Saving...' : editingProposal ? 'Update Proposal' : 'Submit Proposal'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* Task Details & Reference Documents Modal */}
      {detailTask ? (
        <div className="fixed inset-0 z-50 bg-[#0b203d]/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-2xl bg-white border border-[#dce5f0] rounded-[14px] p-6 shadow-2xl space-y-4 my-8">
            <div className="flex items-start justify-between gap-3 border-b border-[#e1e8f2] pb-3">
              <div>
                <span className="text-[12px] font-semibold text-[#1265c8]">{detailTask.category}</span>
                <h3 className="swas-heading-section mt-0.5">{detailTask.title}</h3>
              </div>
              <button type="button" onClick={() => setDetailTask(null)} className="p-1.5 text-[#5b6d85] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 text-[12px] bg-[#f9fbfe] border border-[#dce5f0] rounded-[10px] p-3">
              <div>
                <p className="text-[#5b6d85]">Budget</p>
                <p className="font-mono font-bold text-[#102b50]">{formatKes(detailTask.budgetKes)}</p>
              </div>
              <div>
                <p className="text-[#5b6d85]">Expected Timeline</p>
                <p className="font-semibold text-[#172b46]">{detailTask.expectedCompletionPeriod || 'As agreed'}</p>
              </div>
              <div>
                <p className="text-[#5b6d85]">Deadline</p>
                <p className="font-semibold text-[#172b46]">{formatDate(detailTask.deadline)}</p>
              </div>
              <div>
                <p className="text-[#5b6d85]">Expected Format</p>
                <p className="font-semibold text-[#172b46]">{detailTask.expectedDeliveryFormat || 'As specified'}</p>
              </div>
            </div>
            <p className="text-[14px] text-[#42556f] whitespace-pre-line">{detailTask.description}</p>
            {detailTask.requiredQualifications ? (
              <div className="rounded-[9px] bg-[#f9fbfe] border border-[#dce5f0] p-3 text-[12px] text-[#42556f]">
                <strong className="text-[#172b46]">Required Qualifications:</strong> {detailTask.requiredQualifications}
              </div>
            ) : null}
            {detailTask.additionalInstructions ? (
              <div className="rounded-[9px] bg-[#f7faff] border border-[#dce5f0] p-3 text-[12px] text-[#42556f]">
                <strong className="text-[#172b46]">Additional Instructions:</strong> {detailTask.additionalInstructions}
              </div>
            ) : null}
            <DocumentManagerPanel
              taskId={detailTask.taskId}
              category="task_reference"
              documents={detailTaskDocs}
              canUpload={false}
              title="Task Reference Attachments"
              emptyLabel="No reference files attached to this brief."
            />
            <div className="flex justify-end gap-2.5 pt-2 border-t border-[#e1e8f2]">
              <button
                type="button"
                onClick={() => setDetailTask(null)}
                className="px-4 py-2 bg-white border border-[#dce5f0] text-[#42556f] rounded-[9px] text-[13px] font-semibold cursor-pointer"
              >
                Close
              </button>
              {uid && (detailTask.clientId === uid || detailTask.createdByUid === uid) ? (
                <span className="px-3.5 py-2 rounded-[9px] bg-[#f3f6fa] border border-[#dce5f0] text-[#5b6d85] text-[12px] font-semibold">
                  Your Posted Job
                </span>
              ) : !bids.some((b) => b.taskId === detailTask.taskId && b.status !== 'withdrawn') ? (
                <button
                  type="button"
                  onClick={() => {
                    const target = detailTask;
                    setDetailTask(null);
                    setEditingProposal(null);
                    setBidTask(target);
                    setBidAmount(String(target.budgetKes));
                    setBidProposal('');
                    setBidExperience('');
                    setBidSkillsText((target.skills || []).join(', '));
                    setBidDeliveryTime(target.expectedCompletionPeriod || '3 days');
                    setBidComments('');
                  }}
                  className="px-4 py-2 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer"
                >
                  Submit Proposal
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {/* Deliverable Submit Modal */}
      {submitAssignment ? (
        <div className="fixed inset-0 z-50 bg-[#0b203d]/60 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-[#dce5f0] rounded-[14px] p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="swas-heading-section">Submit Deliverable</h3>
              <button type="button" onClick={() => setSubmitAssignment(null)} className="p-1.5 text-[#5b6d85] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitDeliverable} className="space-y-4">
              <div>
                <label className="block swas-label mb-1">Deliverable Title</label>
                <input
                  type="text"
                  value={deliverableTitle}
                  onChange={(e) => setDeliverableTitle(e.target.value)}
                  placeholder="e.g. Completed Report & Source Files"
                  className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                />
              </div>
              <div>
                <label className="block swas-label mb-1">Work Summary *</label>
                <textarea
                  rows={4}
                  required
                  value={deliverableSummary}
                  onChange={(e) => setDeliverableSummary(e.target.value)}
                  placeholder="Describe completed deliverables..."
                  className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                />
              </div>
              <div>
                <label className="block swas-label mb-1">Deliverable Link (Google Drive / Document URL)</label>
                <input
                  type="url"
                  value={deliverableUrl}
                  onChange={(e) => setDeliverableUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                />
              </div>
              <div className="flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setSubmitAssignment(null)}
                  className="px-4 py-2 bg-white border border-[#dce5f0] text-[#42556f] rounded-[9px] text-[13px] font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction}
                  className="px-4 py-2 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer"
                >
                  Submit for Client Review
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* Dispute Modal */}
      {disputeAssignment ? (
        <div className="fixed inset-0 z-50 bg-[#0b203d]/60 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-[#dce5f0] rounded-[14px] p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="swas-heading-section">Open Assignment Dispute</h3>
              <button type="button" onClick={() => setDisputeAssignment(null)} className="p-1.5 text-[#5b6d85] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleOpenDispute} className="space-y-4">
              <div>
                <label className="block swas-label mb-1">Dispute Reason *</label>
                <textarea
                  rows={3}
                  required
                  value={disputeReason}
                  onChange={(e) => setDisputeReason(e.target.value)}
                  className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                />
              </div>
              <div>
                <label className="block swas-label mb-1">Evidence URL (Optional)</label>
                <input
                  type="url"
                  value={disputeEvidenceUrl}
                  onChange={(e) => setDisputeEvidenceUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                />
              </div>
              <div className="flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setDisputeAssignment(null)}
                  className="px-4 py-2 bg-white border border-[#dce5f0] text-[#42556f] rounded-[9px] text-[13px] font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction}
                  className="px-4 py-2 bg-[#d34552] hover:bg-[#b83743] text-white rounded-[9px] text-[13px] font-semibold cursor-pointer"
                >
                  Submit Dispute
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      <QuickPolicyModal
        policy={policyModalDoc}
        onClose={() => setPolicyModalDoc(null)}
        onViewFullCentre={(slug) => {
          setPolicyModalDoc(null);
          onNavigate(`/policies/${slug}`);
        }}
      />

      <WhatsAppSupportWidget
        variant="floating"
        category="Worker Workspace"
        fallbackPath="/worker/support"
        onNavigate={onNavigate}
      />
    </div>
  );
}
