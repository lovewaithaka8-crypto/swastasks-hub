import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowRight,
  Award,
  Bell,
  Briefcase,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Copy,
  CreditCard,
  Edit3,
  ExternalLink,
  Eye,
  FileCheck2,
  FilePlus2,
  FileText,
  FolderKanban,
  Gavel,
  Gift,
  HelpCircle,
  History,
  Home,
  Landmark,
  LayoutDashboard,
  Lock,
  LogOut,
  Megaphone,
  Menu,
  MessageSquare,
  Paperclip,
  PauseCircle,
  PlayCircle,
  Printer,
  Receipt,
  RotateCcw,
  Save,
  Search,
  Send,
  Settings,
  ShieldCheck,
  UserCheck,
  Wallet,
  X,
  XCircle,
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
import { SupportPortalView } from '../common/SupportPortalView';

const CLIENT_POLICY_TITLES: Record<string, string> = {
  'terms-and-conditions': 'Terms & Conditions',
  privacy: 'Privacy Policy',
  'platform-rules': 'Platform Operating Rules',
  refund: 'Refund Policy',
};
import {
  createClientTask,
  fetchMarketplaceDocuments,
  fetchMarketplaceProposals,
  markNotificationRead,
  openMarketplaceDispute,
  respondToBid,
  respondToProposal,
  resubmitClientTaskBid,
  sendMarketplaceMessage,
  submitMarketplaceTicket,
  submitWorkspaceReview,
  subscribeFilteredCollection,
  updateClientTask,
  updatePublicProfile,
} from '../../services/firestoreService';
import { getBidStatusBadgeClass, resolveUnifiedBidStatus } from '../../lib/bidWorkflow';
import { ClientPendingVerifications } from './ClientPendingVerifications';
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
  WorkSubmission,
} from '../../types/admin';
import { ClientReferralsView } from '../client/ClientReferralsView';
import { NavIconTile } from '../common/NavIconTile';
import { NotificationPreferencesCard } from '../common/NotificationPreferencesCard';
import { CLIENT_NAV_COLORS } from '../../config/navigationTheme';
import { WhatsAppSupportWidget } from '../common/WhatsAppSupportWidget';
import { ClientPayoutHub } from '../finance/ClientPayoutHub';
import { QuickPolicyModal } from '../public/PolicyModalsAndLibrary';
import { DocumentManagerPanel } from './DocumentManagerPanel';
import { TaskWorkspaceView } from './TaskWorkspaceView';
import { ClientMarketplaceWorkflow } from './ClientMarketplaceWorkflow';

export type ClientTab =
  | 'overview'
  | 'activate'
  | 'jobs'
  | 'my_bids'
  | 'approved_tasks'
  | 'active_tasks'
  | 'my_submissions'
  | 'post_task'
  | 'my_tasks'
  | 'bids'
  | 'assignments'
  | 'deliverables'
  | 'revision_requests'
  | 'completed'
  | 'task_center'
  | 'finance_overview'
  | 'wallet'
  | 'payout_methods'
  | 'withdraw'
  | 'withdrawal_history'
  | 'receipts'
  | 'payments'
  | 'referrals'
  | 'audit'
  | 'messages'
  | 'notifications'
  | 'support'
  | 'profile';

interface ClientDashboardProps {
  initialTab?: ClientTab;
  onNavigate: (path: string) => void;
}

interface GatewayStatusData {
  messaging?: { emailProvider?: string; smsConfigured?: boolean };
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
    maintenanceMode?: boolean;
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

const CLIENT_SIDEBAR_GROUPS: Array<{
  heading: string;
  items: Array<{
    id: ClientTab;
    label: string;
    path: string;
    icon: React.ComponentType<{ className?: string }>;
  }>;
}> = [
  {
    heading: 'DASHBOARD',
    items: [
      { id: 'overview', label: 'Dashboard', path: '/client/dashboard', icon: LayoutDashboard },
      { id: 'activate', label: 'Activate Account', path: '/client/activate', icon: ShieldCheck },
    ],
  },
  {
    heading: 'MARKETPLACE & JOBS',
    items: [
      { id: 'jobs', label: 'Client Marketplace', path: '/client/marketplace', icon: Briefcase },
      { id: 'my_bids', label: 'My Bids', path: '/client/my-bids', icon: Gavel },
      { id: 'approved_tasks', label: 'Approved Tasks', path: '/client/approved-tasks', icon: CheckCircle2 },
      { id: 'active_tasks', label: 'Active Tasks', path: '/client/active-tasks', icon: PlayCircle },
      { id: 'my_submissions', label: 'Task Submissions', path: '/client/submissions', icon: Send },
      { id: 'post_task', label: 'Post a Job', path: '/client/post-job', icon: FilePlus2 },
      { id: 'my_tasks', label: 'My Posted Jobs', path: '/client/posted-jobs', icon: FolderKanban },
      { id: 'bids', label: 'Received Proposals', path: '/client/received-proposals', icon: UserCheck },
      { id: 'assignments', label: 'Assigned Workers', path: '/client/assigned-workers', icon: ClipboardCheck },
      { id: 'deliverables', label: 'Work Under Review', path: '/client/work-under-review', icon: FileText },
      { id: 'revision_requests', label: 'Revision Requests', path: '/client/revision-requests', icon: RotateCcw },
      { id: 'completed', label: 'Completed Tasks', path: '/client/completed-jobs', icon: FileCheck2 },
      { id: 'task_center', label: 'Task Center', path: '/client/task-center', icon: Award },
    ],
  },
  {
    heading: 'FINANCE & PAYMENTS',
    items: [
      { id: 'finance_overview', label: 'Payments', path: '/client/finance', icon: CreditCard },
      { id: 'wallet', label: 'My Wallet', path: '/client/wallet', icon: Wallet },
      { id: 'payout_methods', label: 'Payout Methods', path: '/client/payout-methods', icon: Landmark },
      { id: 'withdraw', label: 'Withdraw Funds', path: '/client/withdraw', icon: ArrowDownToLine },
      { id: 'withdrawal_history', label: 'Withdrawal History', path: '/client/withdrawals', icon: History },
      { id: 'receipts', label: 'Payment Receipts', path: '/client/receipts', icon: FileText },
      { id: 'payments', label: 'Transactions', path: '/client/transactions', icon: Receipt },
      { id: 'referrals', label: 'Referrals', path: '/client/referrals', icon: Gift },
    ],
  },
  {
    heading: 'COMMUNICATION & SUPPORT',
    items: [
      { id: 'messages', label: 'SWAS CONNECT', path: '/client/swas-connect', icon: MessageSquare },
      { id: 'notifications', label: 'Notifications', path: '/client/notifications', icon: Bell },
      { id: 'support', label: 'WhatsApp Support', path: '/client/support', icon: HelpCircle },
    ],
  },
  {
    heading: 'ACCOUNT & SETTINGS',
    items: [
      { id: 'audit', label: 'Audit Activity', path: '/client/audit', icon: History },
      { id: 'profile', label: 'Settings', path: '/client/settings', icon: Settings },
    ],
  },
];

const TAB_META: Record<ClientTab, { section: string; title: string }> = {
  overview: { section: 'Dashboard', title: 'Client Dashboard' },
  activate: { section: 'Dashboard', title: 'Activate Account' },
  jobs: { section: 'Marketplace', title: 'Client Marketplace' },
  my_bids: { section: 'Marketplace', title: 'My Bids' },
  approved_tasks: { section: 'Marketplace', title: 'Approved Tasks' },
  active_tasks: { section: 'Marketplace', title: 'Active Tasks' },
  my_submissions: { section: 'Marketplace', title: 'Task Submissions' },
  post_task: { section: 'Jobs', title: 'Post a Job' },
  my_tasks: { section: 'Jobs', title: 'My Posted Jobs' },
  task_center: { section: 'Jobs', title: 'Task Center' },
  bids: { section: 'Proposals', title: 'Received Proposals' },
  assignments: { section: 'Assignments', title: 'Assigned Workers' },
  deliverables: { section: 'Review', title: 'Work Under Review' },
  revision_requests: { section: 'Review', title: 'Revision Requests' },
  completed: { section: 'Completed', title: 'Completed Tasks' },
  finance_overview: { section: 'Finance & Payments', title: 'Payments' },
  wallet: { section: 'Finance & Payments', title: 'My Wallet' },
  payout_methods: { section: 'Finance & Payments', title: 'Payout Methods' },
  withdraw: { section: 'Finance & Payments', title: 'Withdraw Funds' },
  withdrawal_history: { section: 'Finance & Payments', title: 'Withdrawal History' },
  receipts: { section: 'Finance & Payments', title: 'Payment Receipts' },
  payments: { section: 'Finance & Payments', title: 'Transactions' },
  referrals: { section: 'Finance & Payments', title: 'Referrals & $5 USD Bonus' },
  messages: { section: 'Communication', title: 'SWAS CONNECT' },
  notifications: { section: 'Communication', title: 'Notifications' },
  support: { section: 'Support', title: 'WhatsApp Support' },
  audit: { section: 'Governance', title: 'Audit Activity' },
  profile: { section: 'Account', title: 'Settings' },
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
      'open_for_proposals',
      'active',
      'approved',
      'completed',
      'verified',
      'settled',
      'accepted',
      'shortlisted',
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
      'under_admin_review',
      'client_approved',
      'clarification_requested',
      'revision_requested',
      'paused',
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
  if (
    ['rejected', 'disputed', 'suspended', 'banned', 'failed', 'cancelled', 'withdrawn', 'closed_for_applications'].includes(
      s
    )
  ) {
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

export function ClientDashboard({ initialTab = 'overview', onNavigate }: ClientDashboardProps) {
  const {
    firebaseUser,
    userProfile,
    clientProfile,
    isHybridAccount,
    refreshProfile,
    sendResetEmail,
    requestEmailChange,
    logout,
  } = useAuth();
  const uid = firebaseUser?.uid || '';

  const [activeTab, setActiveTab] = useState<ClientTab>(initialTab);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [headerSearch, setHeaderSearch] = useState('');

  // Real-time Firestore state
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [publishedOpenTasks, setPublishedOpenTasks] = useState<TaskRecord[]>([]);
  const [publicMarketplaceTasks, setPublicMarketplaceTasks] = useState<TaskRecord[]>([]);
  const [categories, setCategories] = useState<TaskCategory[]>([]);
  const [bids, setBids] = useState<BidRecord[]>([]);
  const [myPlacedBids, setMyPlacedBids] = useState<BidRecord[]>([]);
  const [myPlacedProposals, setMyPlacedProposals] = useState<TaskProposal[]>([]);
  const [assignments, setAssignments] = useState<AssignmentRecord[]>([]);
  const [myAwardedAssignments, setMyAwardedAssignments] = useState<AssignmentRecord[]>([]);
  const [submissions, setSubmissions] = useState<WorkSubmission[]>([]);
  const [myTaskSubmissions, setMyTaskSubmissions] = useState<WorkSubmission[]>([]);
  const [wallets, setWallets] = useState<WalletRecord[]>([]);
  const [transactions, setTransactions] = useState<TransactionRecord[]>([]);
  const [disputesOpened, setDisputesOpened] = useState<DisputeRecord[]>([]);
  const [disputesAgainst, setDisputesAgainst] = useState<DisputeRecord[]>([]);
  const [sentMsgs, setSentMsgs] = useState<MarketplaceMessage[]>([]);
  const [recvMsgs, setRecvMsgs] = useState<MarketplaceMessage[]>([]);
  const [notifications, setNotifications] = useState<AdminNotification[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);

  // Gateway & Public Config
  const [gatewayStatus, setGatewayStatus] = useState<GatewayStatusData | null>(null);
  const [publicConfig, setPublicConfig] = useState<PublicConfigSummary | null>(null);

  // Policy Modal
  const [policyModalDoc, setPolicyModalDoc] = useState<PolicyDocument | null>(null);

  // Feedback banner
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  // Jobs & Openings sub-tab
  const [jobsSubTab, setJobsSubTab] = useState<'find_jobs' | 'applications' | 'assigned' | 'completed'>('find_jobs');

  // Post / Edit task form
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskCategory, setTaskCategory] = useState('');
  const [taskBudget, setTaskBudget] = useState('');
  const [taskDeadline, setTaskDeadline] = useState('');
  const [taskCompletionPeriod, setTaskCompletionPeriod] = useState('');
  const [taskQualifications, setTaskQualifications] = useState('');
  const [taskArrangement, setTaskArrangement] = useState<PaymentArrangement>('post_approval');
  const [taskAdvanceKes, setTaskAdvanceKes] = useState('0');
  const [taskPaymentConditions, setTaskPaymentConditions] = useState('');
  const [taskSkills, setTaskSkills] = useState('');
  const [taskDesc, setTaskDesc] = useState('');
  const [taskExpectedFormat, setTaskExpectedFormat] = useState('');
  const [taskAdditionalInstructions, setTaskAdditionalInstructions] = useState('');
  const [taskRefDocs, setTaskRefDocs] = useState<TaskDocumentRecord[]>([]);
  const [copiedTaskId, setCopiedTaskId] = useState<string | null>(null);

  // Structured proposals & delivery workspace
  const [structuredProposals, setStructuredProposals] = useState<TaskProposal[]>([]);
  const [proposalDocsMap, setProposalDocsMap] = useState<Record<string, TaskDocumentRecord[]>>({});
  const [submissionDocsMap, setSubmissionDocsMap] = useState<Record<string, TaskDocumentRecord[]>>({});
  const [inspectProposal, setInspectProposal] = useState<TaskProposal | null>(null);
  const [proposalDecisionModal, setProposalDecisionModal] = useState<{
    proposalId: string;
    workerName: string;
    taskTitle: string;
    action: 'reject' | 'request_clarification';
  } | null>(null);
  const [proposalDecisionReason, setProposalDecisionReason] = useState('');
  const [activeWorkspaceAssignmentId, setActiveWorkspaceAssignmentId] = useState<string | null>(null);
  const [resubmitTarget, setResubmitTarget] = useState<TaskRecord | null>(null);
  const [resubmitTitle, setResubmitTitle] = useState('');
  const [resubmitDesc, setResubmitDesc] = useState('');
  const [resubmitBudget, setResubmitBudget] = useState('');
  const [resubmitDeadline, setResubmitDeadline] = useState('');
  const [resubmitMessage, setResubmitMessage] = useState('');
  const [resubmitBusy, setResubmitBusy] = useState(false);

  // Filters
  const [taskStatusFilter, setTaskStatusFilter] = useState<
    | 'all'
    | 'draft'
    | 'published'
    | 'open_for_proposals'
    | 'paused'
    | 'closed_for_applications'
    | 'pending'
    | 'active'
    | 'completed'
    | 'cancelled'
  >('all');

  // Review / Dispute modals
  const [reviewTarget, setReviewTarget] = useState<{
    submission: WorkSubmission;
    decision: 'approved' | 'revision_requested' | 'rejected';
  } | null>(null);
  const [reviewNote, setReviewNote] = useState('');

  const [disputeAssignment, setDisputeAssignment] = useState<AssignmentRecord | null>(null);
  const [disputeReason, setDisputeReason] = useState('');
  const [disputeEvidenceUrl, setDisputeEvidenceUrl] = useState('');

  // Messaging
  const [selectedAssignmentId, setSelectedAssignmentId] = useState('');
  const [messageBody, setMessageBody] = useState('');

  // Transaction receipt detail
  const [receiptTx, setReceiptTx] = useState<TransactionRecord | null>(null);

  // Support ticket form
  const [ticketSubject, setTicketSubject] = useState('');
  const [ticketPriority, setTicketPriority] = useState<'low' | 'medium' | 'high' | 'urgent'>('medium');
  const [ticketDesc, setTicketDesc] = useState('');

  // Profile & security form
  const [profDialCode, setProfDialCode] = useState(
    sanitizeDialCode(userProfile?.countryCode || '+254') || '+254'
  );
  const [profPhone, setProfPhone] = useState(userProfile?.phoneNumber || userProfile?.phone || '');
  const [profCountry, setProfCountry] = useState(userProfile?.country || 'Kenya');
  const [profRegion, setProfRegion] = useState(userProfile?.region || '');
  const [profTown, setProfTown] = useState(userProfile?.town || '');
  const [profBusinessName, setProfBusinessName] = useState(
    clientProfile?.companyName || userProfile?.businessName || ''
  );
  const [profBusinessDesc, setProfBusinessDesc] = useState(clientProfile?.businessDescription || '');
  const [resetSentMsg, setResetSentMsg] = useState<string | null>(null);
  const [newEmailInput, setNewEmailInput] = useState('');
  const [currentPasswordInput, setCurrentPasswordInput] = useState('');
  const [emailChangeBusy, setEmailChangeBusy] = useState(false);
  const [emailChangeMsg, setEmailChangeMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (!mobileMenuOpen && !profileMenuOpen && !reviewTarget && !disputeAssignment && !receiptTx) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
        setProfileMenuOpen(false);
        setReviewTarget(null);
        setDisputeAssignment(null);
        setReceiptTx(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen, profileMenuOpen, reviewTarget, disputeAssignment, receiptTx]);

  useEffect(() => {
    setProfDialCode(sanitizeDialCode(userProfile?.countryCode || '+254') || '+254');
    setProfPhone(userProfile?.phoneNumber || userProfile?.phone || '');
    setProfCountry(userProfile?.country || 'Kenya');
    setProfRegion(userProfile?.region || '');
    setProfTown(userProfile?.town || '');
    setProfBusinessName(clientProfile?.companyName || userProfile?.businessName || '');
    setProfBusinessDesc(clientProfile?.businessDescription || '');
  }, [userProfile, clientProfile]);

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
        if (d && Array.isArray(d.tasks)) setPublicMarketplaceTasks(d.tasks);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!uid) return;
    const warn = (col: string) => (err: Error) => console.warn(`Client listener [${col}]:`, err.message);
    const unsubs = [
      subscribeFilteredCollection<TaskRecord>('tasks', [{ field: 'clientId', op: '==', value: uid }], setTasks, warn('tasks')),
      subscribeFilteredCollection<TaskRecord>('tasks', [{ field: 'status', op: 'in', value: ['published', 'open_for_proposals'] }], setPublishedOpenTasks, warn('tasks_published')),
      subscribeFilteredCollection<TaskCategory>('task_categories', [{ field: 'active', op: '==', value: true }], setCategories, warn('task_categories')),
      subscribeFilteredCollection<BidRecord>('bids', [{ field: 'clientId', op: '==', value: uid }], setBids, warn('bids')),
      subscribeFilteredCollection<BidRecord>('bids', [{ field: 'workerUid', op: '==', value: uid }], setMyPlacedBids, warn('my_bids')),
      subscribeFilteredCollection<TaskProposal>(
        'task_proposals',
        [{ field: 'clientId', op: '==', value: uid }],
        (rows) => {
          setStructuredProposals([...rows].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))));
        },
        warn('task_proposals')
      ),
      subscribeFilteredCollection<TaskProposal>(
        'task_proposals',
        [{ field: 'workerUid', op: '==', value: uid }],
        (rows) => {
          setMyPlacedProposals([...rows].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))));
        },
        warn('my_task_proposals')
      ),
      subscribeFilteredCollection<AssignmentRecord>('assignments', [{ field: 'clientId', op: '==', value: uid }], setAssignments, warn('assignments')),
      subscribeFilteredCollection<AssignmentRecord>('assignments', [{ field: 'workerUid', op: '==', value: uid }], setMyAwardedAssignments, warn('my_assignments')),
      subscribeFilteredCollection<WorkSubmission>('work_submissions', [{ field: 'clientId', op: '==', value: uid }], setSubmissions, warn('work_submissions')),
      subscribeFilteredCollection<WorkSubmission>('work_submissions', [{ field: 'workerUid', op: '==', value: uid }], setMyTaskSubmissions, warn('my_submissions')),
      subscribeFilteredCollection<WalletRecord>('wallets', [{ field: 'ownerUid', op: '==', value: uid }], setWallets, warn('wallets')),
      subscribeFilteredCollection<TransactionRecord>('transactions', [{ field: 'userId', op: '==', value: uid }], setTransactions, warn('transactions')),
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

  useEffect(() => {
    if (!uid) return;
    fetchMarketplaceProposals(undefined, 'client')
      .then((list) => setStructuredProposals(list))
      .catch(() => undefined);
  }, [uid]);

  const proposalMetaMap = useMemo(() => {
    const map = new Map<string, TaskProposal>();
    for (const p of structuredProposals) {
      const key = p.bidId || p.proposalId;
      if (key) map.set(key, p);
    }
    return map;
  }, [structuredProposals]);

  const availableCategories = useMemo(() => {
    const dynamic = categories.map((c) => c.name).filter(Boolean);
    const merged = Array.from(new Set([...dynamic, ...CORE_CATEGORIES]));
    return merged;
  }, [categories]);

  useEffect(() => {
    if (!taskCategory && availableCategories.length > 0) {
      setTaskCategory(availableCategories[0]);
    }
  }, [availableCategories, taskCategory]);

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

  const clientAnnouncements = useMemo(
    () => announcements.filter((a) => a.audience === 'all' || a.audience === 'clients'),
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
  const searchLower = headerSearch.trim().toLowerCase();

  const filteredTasks = useMemo(() => {
    const sorted = [...tasks].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return sorted.filter((t) => {
      if (taskStatusFilter !== 'all' && t.status !== taskStatusFilter) return false;
      if (!searchLower) return true;
      return (
        t.title.toLowerCase().includes(searchLower) ||
        t.category.toLowerCase().includes(searchLower) ||
        (t.description || '').toLowerCase().includes(searchLower)
      );
    });
  }, [tasks, taskStatusFilter, searchLower]);

  const sortedBids = useMemo(() => {
    return [...bids]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .filter((b) => {
        if (!searchLower) return true;
        return (
          (b.taskTitle || '').toLowerCase().includes(searchLower) ||
          (b.workerName || '').toLowerCase().includes(searchLower) ||
          (b.proposal || '').toLowerCase().includes(searchLower)
        );
      });
  }, [bids, searchLower]);

  const sortedAssignments = useMemo(
    () => [...assignments].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [assignments]
  );

  const activeAssignments = useMemo(
    () => sortedAssignments.filter((a) => a.status !== 'completed'),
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

  const revisionSubmissions = useMemo(
    () => sortedSubmissions.filter((s) => s.status === 'revision_requested'),
    [sortedSubmissions]
  );

  const revisionAssignments = useMemo(
    () =>
      sortedAssignments.filter(
        (a) => a.status === 'revision_requested' || a.supervisionStatus === 'corrections_requested'
      ),
    [sortedAssignments]
  );

  const marketplaceFeedTasks = useMemo(() => {
    const map = new Map<string, TaskRecord>();
    for (const t of publicMarketplaceTasks) map.set(t.taskId, t);
    for (const t of publishedOpenTasks) {
      if (!t.applicationsPaused && !t.applicationsClosed && !map.has(t.taskId)) {
        map.set(t.taskId, t);
      }
    }
    return Array.from(map.values()).sort((a, b) => (b.publishedAt || b.createdAt).localeCompare(a.publishedAt || a.createdAt));
  }, [publicMarketplaceTasks, publishedOpenTasks]);

  const sortedTransactions = useMemo(
    () => [...transactions].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [transactions]
  );

  const auditTimeline = useMemo(() => {
    const events: Array<{ id: string; when: string; category: string; title: string; detail: string; status: string }> = [];
    for (const t of tasks) {
      events.push({
        id: `task_${t.taskId}`,
        when: t.updatedAt || t.createdAt,
        category: 'Task Brief',
        title: t.title,
        detail: `${t.category} · Budget ${formatKes(t.budgetKes)}`,
        status: t.status,
      });
    }
    for (const b of bids) {
      events.push({
        id: `bid_${b.bidId}`,
        when: b.updatedAt || b.createdAt,
        category: 'Bid Proposal',
        title: `Bid from ${b.workerName} on "${b.taskTitle}"`,
        detail: `Proposed ${formatKes(b.amountKes)}`,
        status: b.status,
      });
    }
    for (const a of assignments) {
      events.push({
        id: `asg_${a.assignmentId}`,
        when: a.updatedAt || a.createdAt,
        category: 'Assignment',
        title: a.taskTitle || 'Assignment',
        detail: `Assigned to ${a.workerName || 'Worker'} (${formatKes(a.agreedAmountKes)})`,
        status: a.status,
      });
    }
    for (const s of submissions) {
      events.push({
        id: `sub_${s.submissionId}`,
        when: s.updatedAt || s.createdAt,
        category: 'Deliverable',
        title: `Submission from ${s.workerName || 'Worker'} (${s.taskTitle || 'Task'})`,
        detail: (s.summary || '').slice(0, 100),
        status: s.status,
      });
    }
    for (const tx of transactions) {
      events.push({
        id: `tx_${tx.transactionId}`,
        when: tx.createdAt,
        category: 'KES Ledger',
        title: `${tx.type.replace(/_/g, ' ')}`,
        detail: formatKes(tx.amountKes),
        status: tx.status,
      });
    }
    for (const d of disputes) {
      events.push({
        id: `dsp_${d.disputeId}`,
        when: d.updatedAt || d.createdAt,
        category: 'Dispute',
        title: `Dispute on ${d.taskTitle}`,
        detail: d.reason.slice(0, 100),
        status: d.status,
      });
    }
    return events.sort((a, b) => b.when.localeCompare(a.when));
  }, [tasks, bids, assignments, submissions, transactions, disputes]);

  const switchTab = (tab: ClientTab) => {
    setActiveTab(tab);
    setActiveWorkspaceAssignmentId(null);
    setMobileMenuOpen(false);
    setProfileMenuOpen(false);
    const navMatch = CLIENT_SIDEBAR_GROUPS.flatMap((g) => g.items).find((i) => i.id === tab);
    if (navMatch) {
      window.history.pushState({}, '', navMatch.path);
    }
  };

  const resetTaskComposer = () => {
    setEditingTaskId(null);
    setTaskTitle('');
    setTaskBudget('');
    setTaskDeadline('');
    setTaskCompletionPeriod('');
    setTaskQualifications('');
    setTaskArrangement('post_approval');
    setTaskAdvanceKes('0');
    setTaskPaymentConditions('');
    setTaskSkills('');
    setTaskDesc('');
    setTaskExpectedFormat('');
    setTaskAdditionalInstructions('');
    setTaskRefDocs([]);
  };

  const openTaskForEditing = async (task: TaskRecord) => {
    setEditingTaskId(task.taskId);
    setTaskTitle(task.title);
    setTaskCategory(task.category || availableCategories[0] || 'Data & Research');
    setTaskBudget(String(task.budgetKes || ''));
    setTaskDeadline(task.deadline ? task.deadline.slice(0, 10) : '');
    setTaskCompletionPeriod(task.expectedCompletionPeriod || '');
    setTaskQualifications(
      Array.isArray(task.requiredQualifications)
        ? task.requiredQualifications.join(', ')
        : task.requiredQualifications || ''
    );
    setTaskArrangement(task.paymentArrangement || 'post_approval');
    setTaskAdvanceKes(String(task.advanceAmountKes ?? 0));
    setTaskPaymentConditions(task.paymentConditions || '');
    setTaskSkills((task.skills || []).join(', '));
    setTaskDesc(task.description || '');
    setTaskExpectedFormat(task.expectedDeliveryFormat || '');
    setTaskAdditionalInstructions(task.additionalInstructions || '');
    setTaskRefDocs([]);
    switchTab('post_task');
    try {
      const docs = await fetchMarketplaceDocuments({ taskId: task.taskId });
      setTaskRefDocs(docs.filter((d) => d.category === 'task_reference'));
    } catch {
      // ignore initial doc fetch error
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

  const submitTaskBrief = async (saveAsDraft: boolean) => {
    if (busyAction) return;
    setFeedback(null);
    const budgetKes = Number(taskBudget);
    if (!taskTitle.trim() || !taskDesc.trim() || !Number.isFinite(budgetKes) || budgetKes < 100) {
      setFeedback({ type: 'err', text: 'Enter a valid title, description, and minimum budget of KES 100.' });
      return;
    }
    setBusyAction(true);
    try {
      const skills = taskSkills
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const attachmentMeta = taskRefDocs
        .filter((d) => d.isSuperseded !== true)
        .map((d) => ({
          docId: d.docId,
          fileName: d.fileName,
          extension: d.extension || d.fileName.split('.').pop() || 'file',
          sizeBytes: d.sizeBytes,
          mimeType: d.mimeType,
          category: d.category,
        }));
      const advanceKes =
        taskArrangement === 'post_approval'
          ? 0
          : taskArrangement === 'advance_before_work'
          ? Math.round(budgetKes)
          : Math.min(Math.round(budgetKes), Math.max(0, Math.round(Number(taskAdvanceKes || 0))));

      if (editingTaskId) {
        const res = await updateClientTask(editingTaskId, {
          title: taskTitle.trim(),
          description: taskDesc.trim(),
          category: taskCategory || availableCategories[0] || 'Data & Research',
          skills,
          budgetKes,
          deadline: taskDeadline || undefined,
          expectedCompletionPeriod: taskCompletionPeriod.trim() || undefined,
          requiredQualifications: taskQualifications.trim() || undefined,
          paymentArrangement: taskArrangement,
          advanceAmountKes: advanceKes,
          paymentConditions: taskPaymentConditions.trim() || undefined,
          expectedDeliveryFormat: taskExpectedFormat.trim() || undefined,
          additionalInstructions: taskAdditionalInstructions.trim() || undefined,
          referenceAttachments: attachmentMeta.length > 0 ? attachmentMeta : undefined,
          status: saveAsDraft ? 'draft' : 'published',
        });
        if (saveAsDraft) {
          setFeedback({
            type: 'ok',
            text: `Draft "${res.task.title}" saved. Upload reference files below or click Publish when ready.`,
          });
        } else {
          resetTaskComposer();
          setFeedback({ type: 'ok', text: 'Job brief updated and published successfully.' });
          switchTab('my_tasks');
        }
      } else {
        const res = await createClientTask({
          title: taskTitle.trim(),
          description: taskDesc.trim(),
          category: taskCategory || availableCategories[0] || 'Data & Research',
          skills,
          budgetKes,
          deadline: taskDeadline || undefined,
          expectedCompletionPeriod: taskCompletionPeriod.trim() || undefined,
          requiredQualifications: taskQualifications.trim() || undefined,
          paymentArrangement: taskArrangement,
          advanceAmountKes: advanceKes,
          paymentConditions: taskPaymentConditions.trim() || undefined,
          expectedDeliveryFormat: taskExpectedFormat.trim() || undefined,
          additionalInstructions: taskAdditionalInstructions.trim() || undefined,
          saveAsDraft,
        });
        if (saveAsDraft) {
          setEditingTaskId(res.task.taskId);
          setFeedback({
            type: 'ok',
            text: 'Draft saved! You can now attach reference files below and publish when ready.',
          });
        } else {
          resetTaskComposer();
          setFeedback({ type: 'ok', text: 'Job brief posted and published to SWAS TASKS.' });
          switchTab('my_tasks');
        }
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to save job.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handlePostTask = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitTaskBrief(false);
  };

  const handleCancelClientTask = async (task: TaskRecord) => {
    if (busyAction) return;
    setBusyAction(true);
    setFeedback(null);
    try {
      await updateClientTask(task.taskId, { status: 'cancelled' });
      setFeedback({ type: 'ok', text: `Job "${task.title}" cancelled.` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to cancel job.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handlePublishDraftTask = async (task: TaskRecord) => {
    if (busyAction) return;
    setBusyAction(true);
    setFeedback(null);
    try {
      await updateClientTask(task.taskId, {
        status: 'published',
        applicationsPaused: false,
        applicationsClosed: false,
      });
      setFeedback({ type: 'ok', text: `Job "${task.title}" published to marketplace.` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to publish job.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleTogglePauseTask = async (task: TaskRecord) => {
    if (busyAction) return;
    const isPaused = task.status === 'paused' || task.applicationsPaused === true;
    setBusyAction(true);
    setFeedback(null);
    try {
      await updateClientTask(task.taskId, {
        applicationsPaused: !isPaused,
        applicationsClosed: false,
        status: isPaused ? 'published' : 'paused',
      });
      setFeedback({
        type: 'ok',
        text: isPaused
          ? `Applications resumed for "${task.title}".`
          : `Applications paused for "${task.title}". Workers cannot apply while paused.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to update application pause state.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleToggleCloseTask = async (task: TaskRecord) => {
    if (busyAction) return;
    const isClosed = task.status === 'closed_for_applications' || task.applicationsClosed === true;
    setBusyAction(true);
    setFeedback(null);
    try {
      await updateClientTask(task.taskId, {
        applicationsClosed: !isClosed,
        applicationsPaused: false,
        status: isClosed ? 'published' : 'closed_for_applications',
      });
      setFeedback({
        type: 'ok',
        text: isClosed
          ? `Job "${task.title}" reopened for applications.`
          : `Job "${task.title}" closed for applications.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to close/reopen job.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleLoadProposalDocs = async (proposalId: string) => {
    try {
      const docs = await fetchMarketplaceDocuments({ proposalId });
      setProposalDocsMap((prev) => ({ ...prev, [proposalId]: docs }));
    } catch {
      // ignore load failure
    }
  };

  const handleLoadSubmissionDocs = async (submissionId: string, assignmentId: string) => {
    try {
      const docs = await fetchMarketplaceDocuments({ assignmentId });
      const matching = docs.filter((d) => !d.submissionId || d.submissionId === submissionId);
      setSubmissionDocsMap((prev) => ({ ...prev, [submissionId]: matching }));
    } catch {
      // ignore load failure
    }
  };

  const handleProposalAction = async (
    proposalId: string,
    action: 'accept' | 'shortlist' | 'reject' | 'request_clarification',
    reasonOrMsg?: string
  ) => {
    if (busyAction) return;
    setFeedback(null);
    setBusyAction(true);
    try {
      const isStructured = structuredProposals.some((p) => p.proposalId === proposalId || p.bidId === proposalId);
      if (isStructured) {
        const res = await respondToProposal(proposalId, {
          action,
          ...(action === 'reject' ? { reason: reasonOrMsg } : {}),
          ...(action === 'request_clarification' ? { clarificationMessage: reasonOrMsg } : {}),
        });
        setFeedback({
          type: 'ok',
          text:
            action === 'accept'
              ? `Proposal accepted and worker assigned (${res.assignment?.assignmentId || 'Assigned'}). Competing proposals closed automatically.`
              : action === 'shortlist'
              ? 'Proposal shortlisted.'
              : action === 'request_clarification'
              ? 'Clarification request sent to the worker.'
              : 'Proposal declined with feedback.',
        });
      } else {
        await respondToBid(proposalId, action === 'accept' ? 'accept' : 'reject');
        setFeedback({
          type: 'ok',
          text:
            action === 'accept'
              ? 'Proposal accepted and assignment created.'
              : 'Proposal declined.',
        });
      }
      setProposalDecisionModal(null);
      setProposalDecisionReason('');
      setInspectProposal(null);
      const refreshed = await fetchMarketplaceProposals(undefined, 'client').catch(() => null);
      if (refreshed) setStructuredProposals(refreshed);
      if (action === 'accept') {
        switchTab('assignments');
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to update proposal.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleReviewSubmission = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewTarget) return;
    if (
      (reviewTarget.decision === 'revision_requested' || reviewTarget.decision === 'rejected') &&
      !reviewNote.trim()
    ) {
      setFeedback({ type: 'err', text: 'Please enter clear feedback explaining the requested corrections or rejection.' });
      return;
    }
    setBusyAction(true);
    setFeedback(null);
    try {
      const apiDecision =
        reviewTarget.decision === 'approved'
          ? 'approve'
          : reviewTarget.decision === 'revision_requested'
          ? 'corrections_requested'
          : 'reject';
      const res = await submitWorkspaceReview({
        assignmentId: reviewTarget.submission.assignmentId,
        submissionId: reviewTarget.submission.submissionId,
        decision: apiDecision,
        notes: reviewNote.trim(),
      });
      setFeedback({
        type: 'ok',
        text:
          reviewTarget.decision === 'approved'
            ? res.pendingAdminReview
              ? 'Work approved by you and routed to SWAS TASKS Administrative Verification (90-minute SLA) before completion & payout release.'
              : 'Deliverable approved.'
            : `Submission updated (${reviewTarget.decision.replace(/_/g, ' ')}). Worker notified with your explanation.`,
      });
      setReviewTarget(null);
      setReviewNote('');
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to review submission.' });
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
      setFeedback({ type: 'ok', text: 'Dispute opened for Control Centre review.' });
      setDisputeAssignment(null);
      setDisputeReason('');
      setDisputeEvidenceUrl('');
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to open dispute.' });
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
      setFeedback({ type: 'ok', text: 'Support ticket submitted to the SWAS TASKS team.' });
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
      await updatePublicProfile({
        phone: normalized.e164,
        phoneNumber: normalized.e164,
        countryCode: normalized.countryCode,
        country: profCountry.trim(),
        region: profRegion.trim(),
        town: profTown.trim(),
        businessName: profBusinessName.trim(),
        businessDescription: profBusinessDesc.trim(),
      });
      await refreshProfile();
      setFeedback({ type: 'ok', text: 'Client profile settings updated.' });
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
    if (headerSearch.trim() && activeTab !== 'my_tasks' && activeTab !== 'bids') {
      switchTab('my_tasks');
    }
  };

  const pendingBids = sortedBids.filter((b) => {
    const st = (proposalMetaMap.get(b.bidId)?.status || b.status).toLowerCase();
    return ['pending', 'submitted', 'under_review', 'shortlisted', 'clarification_requested'].includes(st);
  });
  const readySubmissions = sortedSubmissions.filter((s) => s.status === 'submitted');
  const displayName = userProfile?.fullName || clientProfile?.name || 'Client';
  const avatarInitial = displayName.charAt(0).toUpperCase();
  const tabMeta = TAB_META[activeTab] || TAB_META.overview;

  const totalSettledKes = sortedTransactions
    .filter((tx) => tx.status === 'verified' && tx.amountKes > 0)
    .reduce((sum, tx) => sum + tx.amountKes, 0);
  const pendingTxKes = sortedTransactions
    .filter((tx) => tx.status === 'pending' && tx.amountKes > 0)
    .reduce((sum, tx) => sum + tx.amountKes, 0);

  const MOBILE_BOTTOM_NAV: Array<{
    id: ClientTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'overview', label: 'Home', icon: Home },
    { id: 'post_task', label: 'Post Job', icon: FilePlus2 },
    { id: 'assignments', label: 'Assigned', icon: ClipboardCheck },
    { id: 'bids', label: 'Proposals', icon: UserCheck },
    { id: 'profile', label: 'Settings', icon: Settings },
  ];

  const getBadgeCount = (id: ClientTab): number => {
    if (id === 'messages') return unreadMessageCount;
    if (id === 'notifications') return unreadNotificationCount;
    if (id === 'bids') return pendingBids.length;
    if (id === 'deliverables') return readySubmissions.length;
    if (id === 'revision_requests') return revisionSubmissions.length;
    return 0;
  };

  const renderSidebarNav = (collapsed: boolean) => (
    <nav className="flex-1 overflow-y-auto swas-sidebar-scroll py-4 px-3 space-y-5">
      {CLIENT_SIDEBAR_GROUPS.map((group) => (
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
                    collapsed ? 'justify-center p-2' : 'justify-between px-2.5 py-2'
                  } ${
                    isActive
                      ? 'bg-white/12 text-white ring-1 ring-white/15 shadow-[0_4px_14px_rgba(11,27,50,0.35)]'
                      : 'text-[#dce7f5] hover:bg-white/8 hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <NavIconTile icon={Icon} color={CLIENT_NAV_COLORS[item.id]} active={isActive} />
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
            title={collapsed ? 'Switch to Worker Workplace' : undefined}
            onClick={() => onNavigate('/worker/dashboard')}
            className={`group w-full flex items-center rounded-[10px] text-[13px] lg:text-[14px] font-semibold bg-white/10 text-white hover:bg-[#1265c8] transition-colors cursor-pointer ${
              collapsed ? 'justify-center p-2.5' : 'gap-3 px-3 py-2.5'
            }`}
          >
            <ArrowLeftRight className="w-[19px] h-[19px] text-white shrink-0" />
            {!collapsed ? <span>Worker Workplace</span> : null}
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
        aria-label="Client Workspace Navigation"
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
              client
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
                value={headerSearch}
                onChange={(e) => setHeaderSearch(e.target.value)}
                placeholder="Search tasks or bids..."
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
                    <p className="swas-meta">Client Account</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => switchTab('profile')}
                    className="w-full text-left px-3.5 py-2 text-[13px] font-medium text-[#42556f] hover:bg-[#e9f2ff] hover:text-[#1265c8] cursor-pointer"
                  >
                    Profile & Security
                  </button>
                  <button
                    type="button"
                    onClick={() => switchTab('activate')}
                    className="w-full text-left px-3.5 py-2 text-[13px] font-medium text-[#42556f] hover:bg-[#e9f2ff] hover:text-[#1265c8] cursor-pointer"
                  >
                    Activate Account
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

        {/* Main Workspace Body */}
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

          {/* 0. DELIVERY WORKSPACE OVERLAY */}
          {activeWorkspaceAssignmentId ? (
            <TaskWorkspaceView
              assignmentId={activeWorkspaceAssignmentId}
              viewerRoleOverride="client"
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
                  <p className="text-[12px] font-medium text-[#1265c8]">Client Workspace</p>
                  <h2 className="swas-heading-main mt-0.5">Welcome back, {displayName}</h2>
                  <p className="swas-body mt-1">
                    Publish structured task briefs, review worker proposals, and oversee project deliverables.
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[#5b6d85]">
                    <span>Governance:</span>
                    <button
                      type="button"
                      onClick={() => openPolicySlug('platform-rules')}
                      className="text-[#1265c8] hover:underline font-medium cursor-pointer"
                    >
                      Platform Rules
                    </button>
                    <span aria-hidden="true">&middot;</span>
                    <button
                      type="button"
                      onClick={() => openPolicySlug('refund')}
                      className="text-[#1265c8] hover:underline font-medium cursor-pointer"
                    >
                      Refund Policy
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => switchTab('post_task')}
                    className="inline-flex items-center gap-2 px-4 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <FilePlus2 className="w-4 h-4" />
                    <span>Post a Task</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => switchTab('bids')}
                    className="px-4 py-2.5 bg-[#e9f2ff] text-[#1265c8] hover:text-[#0d4fa5] swas-btn-text rounded-[9px] hover:bg-[#dcebff] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Received Bids ({pendingBids.length})
                  </button>
                </div>
              </div>

              <ClientPendingVerifications
                compactWhenEmpty
                onActionComplete={(text) => setFeedback({ type: 'ok', text })}
              />

              {/* 6 KPI Summary Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
                {[
                  {
                    label: 'Published Tasks',
                    value: String(tasks.length),
                    sub: `${tasks.filter((t) => t.status === 'published').length} currently published`,
                    icon: FolderKanban,
                    tone: 'text-[#172b46]',
                    tab: 'my_tasks' as ClientTab,
                  },
                  {
                    label: 'Received Bids',
                    value: String(bids.length),
                    sub: `${pendingBids.length} awaiting decision`,
                    icon: Gavel,
                    tone: 'text-[#172b46]',
                    tab: 'bids' as ClientTab,
                  },
                  {
                    label: 'Active Projects',
                    value: String(activeAssignments.length),
                    sub: `${readySubmissions.length} deliverables ready for review`,
                    icon: ClipboardCheck,
                    tone: 'text-[#2877d5]',
                    tab: 'assignments' as ClientTab,
                  },
                  {
                    label: 'Completed Projects',
                    value: String(completedAssignments.length),
                    sub: 'Approved & verified',
                    icon: CheckCircle2,
                    tone: 'text-[#15966b]',
                    tab: 'completed' as ClientTab,
                  },
                  {
                    label: 'Wallet Available',
                    value: formatKes(wallet?.availableBalanceKes),
                    sub: `Pending escrow ${formatKes(wallet?.pendingEscrowKes)}`,
                    icon: Wallet,
                    tone: 'text-[#172b46]',
                    tab: 'wallet' as ClientTab,
                  },
                  {
                    label: 'Settled Spend',
                    value: formatKes(totalSettledKes),
                    sub: `${formatKes(pendingTxKes)} pending confirmation`,
                    icon: Receipt,
                    tone: 'text-[#d99527]',
                    tab: 'payments' as ClientTab,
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

              {/* Announcements */}
              {clientAnnouncements.length > 0 ? (
                <div className="swas-card rounded-[13px] p-5 space-y-3">
                  <div className="flex items-center gap-2">
                    <Megaphone className="w-4 h-4 text-[#1265c8]" />
                    <h3 className="swas-heading-card">Platform Announcements</h3>
                  </div>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {clientAnnouncements.slice(0, 4).map((ann) => (
                      <div key={ann.announcementId} className="rounded-[10px] bg-[#f9fbfe] border border-[#dce5f0] p-3.5">
                        <p className="text-[13px] font-semibold text-[#102b50]">{ann.title}</p>
                        <p className="mt-1 text-[12px] text-[#42556f]">{ann.body}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Recent Bids & Active Assignments Split */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="swas-card rounded-[13px] p-5">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="swas-heading-section">Pending Worker Proposals</h3>
                    <button
                      type="button"
                      onClick={() => switchTab('bids')}
                      className="text-[13px] font-semibold text-[#1265c8] hover:underline cursor-pointer"
                    >
                      View all
                    </button>
                  </div>
                  {pendingBids.length === 0 ? (
                    <p className="swas-desc py-6 text-center">No pending worker proposals at this moment.</p>
                  ) : (
                    <div className="space-y-3">
                      {pendingBids.slice(0, 4).map((b) => (
                        <div
                          key={b.bidId}
                          className="rounded-[10px] bg-[#f9fbfe] border border-[#dce5f0] p-3.5 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <p className="text-[14px] font-semibold text-[#172b46] truncate">{b.taskTitle}</p>
                            <p className="swas-meta">
                              {b.workerName} &middot; {formatKes(b.amountKes)}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => switchTab('bids')}
                            className="px-3 py-1.5 rounded-[8px] bg-[#e9f2ff] text-[#1265c8] text-[12px] font-semibold hover:bg-[#dcebff] shrink-0 cursor-pointer"
                          >
                            Review
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="swas-card rounded-[13px] p-5">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="swas-heading-section">Deliverables Ready for Review</h3>
                    <button
                      type="button"
                      onClick={() => switchTab('deliverables')}
                      className="text-[13px] font-semibold text-[#1265c8] hover:underline cursor-pointer"
                    >
                      Open review queue
                    </button>
                  </div>
                  {readySubmissions.length === 0 ? (
                    <p className="swas-desc py-6 text-center">No pending deliverables waiting for review.</p>
                  ) : (
                    <div className="space-y-3">
                      {readySubmissions.slice(0, 4).map((sub) => (
                        <div
                          key={sub.submissionId}
                          className="rounded-[10px] bg-[#f9fbfe] border border-[#dce5f0] p-3.5 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <p className="text-[14px] font-semibold text-[#172b46] truncate">{sub.taskTitle}</p>
                            <p className="swas-meta">
                              By {sub.workerName} &middot; {formatDate(sub.createdAt)}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setReviewTarget({ submission: sub, decision: 'approved' })}
                            className="px-3 py-1.5 rounded-[8px] swas-btn-primary text-[12px] font-semibold shrink-0 cursor-pointer"
                          >
                            Review
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : null}

          {/* 2. ACTIVATE ACCOUNT */}
          {activeTab === 'activate' ? (
            <div className="space-y-6">
              <div className="swas-card rounded-[14px] p-6">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <h2 className="swas-heading-section">Client Account Activation & Verification</h2>
                    <p className="swas-desc mt-1">
                      Live verification, tier status, and payment gateway availability retrieved directly from SWAS TASKS Control Centre.
                    </p>
                  </div>
                  <span
                    className={`px-3 py-1 rounded-md border text-[12px] font-semibold capitalize ${statusPillClass(
                      clientProfile?.verificationStatus || userProfile?.verificationStatus || 'pending'
                    )}`}
                  >
                    Verification: {clientProfile?.verificationStatus || userProfile?.verificationStatus || 'unverified'}
                  </span>
                </div>

                <div className="mt-6 grid sm:grid-cols-3 gap-4">
                  <div className="rounded-[10px] bg-[#f9fbfe] border border-[#dce5f0] p-4">
                    <p className="swas-meta">Account Status</p>
                    <p className="mt-1 text-[16px] font-bold text-[#102b50] capitalize">
                      {clientProfile?.status || userProfile?.status || 'active'}
                    </p>
                  </div>
                  <div className="rounded-[10px] bg-[#f9fbfe] border border-[#dce5f0] p-4">
                    <p className="swas-meta">Account Tier</p>
                    <p className="mt-1 text-[16px] font-bold text-[#102b50] capitalize">
                      {clientProfile?.accountTier || 'individual'}
                    </p>
                  </div>
                  <div className="rounded-[10px] bg-[#f9fbfe] border border-[#dce5f0] p-4">
                    <p className="swas-meta">M-Pesa Gateway Status</p>
                    <p className="mt-1 text-[16px] font-bold text-[#102b50]">
                      {gatewayStatus?.paymentGateway?.mpesaConfigured
                        ? `Configured (${gatewayStatus.paymentGateway.mpesaEnvironment || 'live'})`
                        : 'Pending Admin Credentials'}
                    </p>
                  </div>
                </div>

                <div className="mt-6 p-4 rounded-[10px] bg-[#f7faff] border border-[#dce5f0] text-[13px] text-[#42556f] leading-relaxed">
                  {gatewayStatus?.paymentGateway?.mpesaConfigured ? (
                    <p>
                      The M-Pesa payment gateway ({gatewayStatus.paymentGateway.mpesaProvider || 'Daraja'}) is active in{' '}
                      <strong>{gatewayStatus.paymentGateway.mpesaEnvironment}</strong> mode for{' '}
                      {gatewayStatus.paymentGateway.currency || 'KES'} settlement.
                    </p>
                  ) : (
                    <p>
                      Automated M-Pesa STK Push activation is currently disabled until Daraja API credentials are provisioned on the backend server. Your client workspace and task publishing remain governed by Compliance &amp; Client Management verification. Contact our customer support team via WhatsApp below for live onboarding assistance ({OFFICIAL_PLATFORM_EMAIL} handles account verification &amp; security notices).
                    </p>
                  )}
                </div>

                <div className="mt-5 flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => switchTab('support')}
                    className="px-4 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer"
                  >
                    Open Support &amp; WhatsApp Desk
                  </button>
                  <button
                    type="button"
                    onClick={() => switchTab('post_task')}
                    className="px-4 py-2.5 bg-white border border-[#dce5f0] text-[#172b46] swas-btn-text rounded-[9px] hover:bg-[#f3f6fa] cursor-pointer"
                  >
                    Continue to Post a Task
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {/* 3. POST / EDIT TASK */}
          {activeTab === 'post_task' ? (
            <div className="max-w-3xl space-y-5">
              <div className="swas-card rounded-[14px] p-6 md:p-8">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="swas-heading-section">
                      {editingTaskId ? 'Edit Task Brief & Attachments' : 'Publish a New Task Brief'}
                    </h2>
                    <p className="swas-desc mt-1">
                      Define clear acceptance criteria, delivery format, and attach reference files for qualified workers.
                    </p>
                  </div>
                  {editingTaskId ? (
                    <button
                      type="button"
                      onClick={resetTaskComposer}
                      className="px-3 py-1.5 rounded-[8px] border border-[#dce5f0] text-[12px] font-semibold text-[#42556f] hover:bg-[#f3f6fa] cursor-pointer"
                    >
                      New Brief Instead
                    </button>
                  ) : null}
                </div>

                <form onSubmit={handlePostTask} className="mt-6 space-y-5">
                  <div>
                    <label htmlFor="task-title" className="block swas-label mb-1.5">
                      Task Title *
                    </label>
                    <input
                      id="task-title"
                      type="text"
                      required
                      value={taskTitle}
                      onChange={(e) => setTaskTitle(e.target.value)}
                      placeholder="e.g. Clean and enrich 500 Nairobi B2B leads in Google Sheets"
                      className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                    />
                  </div>

                  <div className="grid sm:grid-cols-3 gap-4">
                    <div>
                      <label htmlFor="task-category" className="block swas-label mb-1.5">
                        Category *
                      </label>
                      <select
                        id="task-category"
                        value={taskCategory}
                        onChange={(e) => setTaskCategory(e.target.value)}
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      >
                        {availableCategories.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label htmlFor="task-budget" className="block swas-label mb-1.5">
                        Budget (KES) *
                      </label>
                      <input
                        id="task-budget"
                        type="number"
                        min={100}
                        required
                        value={taskBudget}
                        onChange={(e) => setTaskBudget(e.target.value)}
                        placeholder="3500"
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>

                    <div>
                      <label htmlFor="task-deadline" className="block swas-label mb-1.5">
                        Target Deadline
                      </label>
                      <input
                        id="task-deadline"
                        type="date"
                        value={taskDeadline}
                        onChange={(e) => setTaskDeadline(e.target.value)}
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>
                  </div>

                  <div className="grid sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="task-completion-period" className="block swas-label mb-1.5">
                        Expected Completion Period
                      </label>
                      <input
                        id="task-completion-period"
                        type="text"
                        value={taskCompletionPeriod}
                        onChange={(e) => setTaskCompletionPeriod(e.target.value)}
                        placeholder="e.g. 5 business days / 72 hours"
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>

                    <div>
                      <label htmlFor="task-qualifications" className="block swas-label mb-1.5">
                        Required Documents / Qualifications
                      </label>
                      <input
                        id="task-qualifications"
                        type="text"
                        value={taskQualifications}
                        onChange={(e) => setTaskQualifications(e.target.value)}
                        placeholder="e.g. Portfolio samples, Data verification experience"
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>
                  </div>

                  <div className="grid sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="task-skills" className="block swas-label mb-1.5">
                        Required Skills (comma-separated)
                      </label>
                      <input
                        id="task-skills"
                        type="text"
                        value={taskSkills}
                        onChange={(e) => setTaskSkills(e.target.value)}
                        placeholder="Spreadsheets, Data Verification, Research"
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>

                    <div>
                      <label htmlFor="task-format" className="block swas-label mb-1.5">
                        Expected Delivery Format
                      </label>
                      <input
                        id="task-format"
                        type="text"
                        value={taskExpectedFormat}
                        onChange={(e) => setTaskExpectedFormat(e.target.value)}
                        placeholder="e.g. Verified Excel workbook + PDF executive summary"
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>
                  </div>

                  <div className="rounded-[11px] bg-[#f7faff] border border-[#dce5f0] p-4 space-y-3">
                    <p className="text-[13px] font-semibold text-[#172b46]">Payment Arrangement &amp; Terms</p>
                    <div className="grid sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="task-arrangement" className="block swas-label mb-1">
                          Payment Structure
                        </label>
                        <select
                          id="task-arrangement"
                          value={taskArrangement}
                          onChange={(e) => {
                            const next = e.target.value as PaymentArrangement;
                            setTaskArrangement(next);
                            const b = Number(taskBudget || 0);
                            if (next === 'post_approval') setTaskAdvanceKes('0');
                            else if (next === 'advance_before_work') setTaskAdvanceKes(String(Math.round(b)));
                            else setTaskAdvanceKes(String(Math.round(b * 0.4)));
                          }}
                          className="w-full px-3 py-2 swas-input bg-white border border-[#d7e2ef] rounded-[9px]"
                        >
                          <option value="post_approval">After Completion &amp; Admin Verification</option>
                          <option value="advance_and_balance">Advance + Post-Approval Balance</option>
                          <option value="advance_before_work">Advance Before Work</option>
                        </select>
                      </div>
                      {taskArrangement !== 'post_approval' ? (
                        <div>
                          <label htmlFor="task-advance" className="block swas-label mb-1">
                            Advance Allocation (KES)
                          </label>
                          <input
                            id="task-advance"
                            type="number"
                            min={0}
                            max={Number(taskBudget || 0)}
                            value={taskAdvanceKes}
                            onChange={(e) => setTaskAdvanceKes(e.target.value)}
                            className="w-full px-3 py-2 swas-input bg-white border border-[#d7e2ef] rounded-[9px]"
                          />
                        </div>
                      ) : (
                        <div>
                          <label htmlFor="task-payment-cond" className="block swas-label mb-1">
                            Payment Conditions (Optional)
                          </label>
                          <input
                            id="task-payment-cond"
                            type="text"
                            value={taskPaymentConditions}
                            onChange={(e) => setTaskPaymentConditions(e.target.value)}
                            placeholder="e.g. Full payment upon client & admin QA sign-off"
                            className="w-full px-3 py-2 swas-input bg-white border border-[#d7e2ef] rounded-[9px]"
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  <div>
                    <label htmlFor="task-desc" className="block swas-label mb-1.5">
                      Detailed Scope &amp; Deliverable Expectations *
                    </label>
                    <textarea
                      id="task-desc"
                      required
                      rows={5}
                      value={taskDesc}
                      onChange={(e) => setTaskDesc(e.target.value)}
                      placeholder="Specify clear acceptance criteria, file format, milestones, and timelines..."
                      className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                    />
                  </div>

                  <div>
                    <label htmlFor="task-notes" className="block swas-label mb-1.5">
                      Additional Worker Instructions (Optional)
                    </label>
                    <textarea
                      id="task-notes"
                      rows={3}
                      value={taskAdditionalInstructions}
                      onChange={(e) => setTaskAdditionalInstructions(e.target.value)}
                      placeholder="Share naming conventions, QA checklists, or source guidelines..."
                      className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                    />
                  </div>

                  <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
                    <span className="text-[12px] text-[#5b6d85]">
                      Governed by{' '}
                      <button
                        type="button"
                        onClick={() => openPolicySlug('task-posting')}
                        className="text-[#1265c8] hover:underline font-medium cursor-pointer"
                      >
                        Task Posting Rules
                      </button>
                    </span>
                    <div className="flex flex-wrap gap-2.5">
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => void submitTaskBrief(true)}
                        className="px-4 py-2.5 bg-white border border-[#dce5f0] text-[#172b46] swas-btn-text rounded-[9px] hover:bg-[#f3f6fa] inline-flex items-center gap-2 disabled:opacity-60 whitespace-nowrap cursor-pointer"
                      >
                        <Save className="w-4 h-4" />
                        <span>{editingTaskId ? 'Save Draft & Attach Files' : 'Save Draft'}</span>
                      </button>
                      <button
                        type="submit"
                        disabled={busyAction}
                        className="px-5 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] inline-flex items-center gap-2 disabled:opacity-60 whitespace-nowrap cursor-pointer"
                      >
                        <FilePlus2 className="w-4 h-4" />
                        <span>
                          {busyAction
                            ? 'Saving...'
                            : editingTaskId
                            ? 'Save & Publish Brief'
                            : 'Submit Job Brief'}
                        </span>
                      </button>
                    </div>
                  </div>
                </form>
              </div>

              {editingTaskId ? (
                <DocumentManagerPanel
                  taskId={editingTaskId}
                  category="task_reference"
                  documents={taskRefDocs}
                  canUpload
                  canReplace
                  title="Task Reference Attachments"
                  subtitle="Attach brief PDFs, spreadsheets, templates, or images directly to this job"
                  emptyLabel="No reference attachments uploaded yet. Add optional guidelines or source datasets."
                  onDocumentsChange={setTaskRefDocs}
                />
              ) : (
                <div className="rounded-[12px] bg-[#f7faff] border border-[#dce5f0] p-4 text-[12px] text-[#42556f]">
                  Click <strong>Save Draft</strong> if you want to upload PDF, Excel, Word, or image reference files to your job brief before publishing.
                </div>
              )}
            </div>
          ) : null}

          {/* 4. MY POSTED JOBS */}
          {activeTab === 'my_tasks' ? (
            <div className="space-y-4">
              <ClientPendingVerifications
                onActionComplete={(text) => setFeedback({ type: 'ok', text })}
              />
              <div className="swas-card rounded-[13px] p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      'all',
                      'draft',
                      'published',
                      'open_for_proposals',
                      'paused',
                      'closed_for_applications',
                      'pending',
                      'active',
                      'completed',
                      'cancelled',
                    ] as const
                  ).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setTaskStatusFilter(st)}
                      className={`px-3 py-1.5 rounded-[8px] text-[12px] font-semibold capitalize whitespace-nowrap cursor-pointer ${
                        taskStatusFilter === st
                          ? 'bg-[#1265c8] text-white'
                          : 'bg-[#f3f6fa] text-[#42556f] hover:bg-[#e9f2ff]'
                      }`}
                    >
                      {st.replace(/_/g, ' ')}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    resetTaskComposer();
                    switchTab('post_task');
                  }}
                  className="px-4 py-2 swas-btn-primary swas-btn-text rounded-[9px] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <FilePlus2 className="w-4 h-4" />
                  <span>Post a Job</span>
                </button>
              </div>

              {filteredTasks.length === 0 ? (
                <div className="swas-card rounded-[13px] p-10 text-center">
                  <p className="swas-heading-card">No matching jobs found</p>
                  <p className="swas-desc mt-1">Post a new job brief to start receiving qualified worker proposals.</p>
                </div>
              ) : (
                <div className="grid gap-4">
                  {filteredTasks.map((t) => {
                    const taskBidCount = Math.max(
                      bids.filter((b) => b.taskId === t.taskId).length,
                      Number(t.proposalCount || 0)
                    );
                    const fundingBadge = t.fundingStatus || 'unfunded';
                    const normalizedSt = (t.status || '').toLowerCase();
                    const isEditable = [
                      'draft',
                      'pending',
                      'published',
                      'open_for_proposals',
                      'paused',
                      'closed_for_applications',
                    ].includes(normalizedSt);
                    const canPauseOrClose = [
                      'published',
                      'open_for_proposals',
                      'paused',
                      'closed_for_applications',
                    ].includes(normalizedSt);
                    const isPaused = normalizedSt === 'paused' || t.applicationsPaused === true;
                    const isClosed = normalizedSt === 'closed_for_applications' || t.applicationsClosed === true;
                    const qualsText = Array.isArray(t.requiredQualifications)
                      ? t.requiredQualifications.join(', ')
                      : t.requiredQualifications;
                    const taskAsg =
                      assignments.find((a) => a.taskId === t.taskId && a.status !== 'cancelled') || null;
                    const unifiedStatus = resolveUnifiedBidStatus(t, taskAsg);
                    const needsMoreInfo = unifiedStatus === 'More Information Required';

                    return (
                      <div key={t.taskId} className="swas-card rounded-[13px] p-5">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[12px] font-semibold text-[#1265c8]">{t.category}</span>
                              <span
                                className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${getBidStatusBadgeClass(
                                  unifiedStatus
                                )}`}
                              >
                                {unifiedStatus}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                                  fundingBadge
                                )}`}
                              >
                                {fundingBadge.replace(/_/g, ' ')}
                              </span>
                            </div>
                            <h3 className="swas-heading-section mt-1">{t.title}</h3>
                          </div>
                          <div className="text-right">
                            <p className="font-mono text-[16px] font-bold text-[#102b50]">{formatKes(t.approvedBudgetKes ?? t.budgetKes)}</p>
                            <p className="swas-meta">{taskBidCount} proposals received</p>
                          </div>
                        </div>
                        {t.infoRequestMessage && needsMoreInfo ? (
                          <div className="mt-3 rounded-[9px] bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-[12px] text-[#8a5a00]">
                            <p className="font-semibold">Admin requested more information</p>
                            <p className="mt-0.5">{t.infoRequestMessage}</p>
                          </div>
                        ) : null}
                        {unifiedStatus === 'Rejected' && t.rejectionReason ? (
                          <div className="mt-3 rounded-[9px] bg-red-50 border border-red-200 px-3.5 py-2.5 text-[12px] text-[#b42318]">
                            <p className="font-semibold">Bid rejected</p>
                            <p className="mt-0.5">{t.rejectionReason}</p>
                          </div>
                        ) : null}
                        {taskAsg ? (
                          <div className="mt-3 rounded-[9px] bg-[#eff6ff] border border-[#bfdbfe] px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#1e3a8a]">
                            <span>
                              Assigned specialist:{' '}
                              <strong>
                                {taskAsg.allocationType === 'team'
                                  ? `${taskAsg.teamName || 'Team'} (Lead: ${taskAsg.workerName})`
                                  : taskAsg.workerName || taskAsg.workerUid}
                              </strong>
                            </span>
                            <button
                              type="button"
                              onClick={() => setActiveWorkspaceAssignmentId(taskAsg.assignmentId)}
                              className="font-semibold text-[#1265c8] hover:underline cursor-pointer"
                            >
                              Open Delivery Workspace &rarr;
                            </button>
                          </div>
                        ) : null}
                        <p className="mt-2.5 swas-body line-clamp-2">{t.description}</p>
                        {(t.expectedCompletionPeriod || qualsText || t.expectedDeliveryFormat) ? (
                          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-[#42556f]">
                            {t.expectedCompletionPeriod ? (
                              <span>
                                <strong className="text-[#172b46]">Expected Period:</strong> {t.expectedCompletionPeriod}
                              </span>
                            ) : null}
                            {qualsText ? (
                              <span>
                                <strong className="text-[#172b46]">Qualifications:</strong> {qualsText}
                              </span>
                            ) : null}
                            {t.expectedDeliveryFormat ? (
                              <span>
                                <strong className="text-[#172b46]">Format:</strong> {t.expectedDeliveryFormat}
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                        <div className="mt-3 rounded-[9px] bg-[#f9fbfe] border border-[#dce5f0] p-3 grid sm:grid-cols-3 gap-2 text-[12px]">
                          <div>
                            <span className="text-[#5b6d85]">Payment Terms:</span>{' '}
                            <span className="font-semibold text-[#172b46]">
                              {formatPaymentArrangement(t.paymentArrangement)}
                            </span>
                          </div>
                          <div>
                            <span className="text-[#5b6d85]">Advance / Balance:</span>{' '}
                            <span className="font-mono font-semibold text-[#102b50]">
                              {formatKes(t.advanceAmountKes ?? 0)} /{' '}
                              {formatKes(t.remainingBalanceKes ?? Math.max(0, t.budgetKes - (t.advanceAmountKes ?? 0)))}
                            </span>
                          </div>
                          <div>
                            <span className="text-[#5b6d85]">Funded:</span>{' '}
                            <span className="font-mono font-semibold text-[#15966b]">
                              {formatKes(t.fundedAmountKes ?? 0)}
                            </span>
                            {t.assignedTeamName ? ` · Team: ${t.assignedTeamName}` : ''}
                          </div>
                          {t.paymentConditions ? (
                            <div className="sm:col-span-3 text-[#42556f] border-t border-[#e8eef7] pt-1.5">
                              <span className="font-semibold text-[#172b46]">Conditions:</span> {t.paymentConditions}
                            </div>
                          ) : null}
                        </div>
                        <div className="mt-4 pt-3 border-t border-[#e1e8f2] flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#5b6d85]">
                          <span>
                            Posted {formatDate(t.publishedAt || t.createdAt)}
                            {t.deadline ? ` · Due ${formatDate(t.deadline)}` : ''}
                            {t.referenceAttachments && t.referenceAttachments.length > 0
                              ? ` · ${t.referenceAttachments.length} attachment(s)`
                              : ''}
                          </span>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                void copyUniversalLinkToClipboard(buildPublicTaskUrl(t.taskId)).then((ok) => {
                                  if (ok) {
                                    setCopiedTaskId(t.taskId);
                                    window.setTimeout(() => setCopiedTaskId(null), 2000);
                                  }
                                });
                              }}
                              className="px-2.5 py-1 rounded-[7px] border border-[#dce5f0] text-[#42556f] font-semibold hover:bg-[#f3f6fa] inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Copy className="w-3 h-3" />
                              <span>{copiedTaskId === t.taskId ? 'Link Copied' : 'Universal Link'}</span>
                            </button>
                            {needsMoreInfo ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setResubmitTarget(t);
                                  setResubmitTitle(t.title || '');
                                  setResubmitDesc(t.description || '');
                                  setResubmitBudget(String(t.budgetKes || ''));
                                  setResubmitDeadline(t.deadline ? t.deadline.slice(0, 10) : '');
                                  setResubmitMessage('');
                                }}
                                className="px-2.5 py-1 rounded-[7px] bg-[#1265c8] text-white font-semibold hover:bg-[#102b50] inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Edit3 className="w-3 h-3" />
                                <span>Update &amp; Resubmit</span>
                              </button>
                            ) : null}
                            {isEditable ? (
                              <button
                                type="button"
                                onClick={() => void openTaskForEditing(t)}
                                className="px-2.5 py-1 rounded-[7px] bg-[#e9f2ff] text-[#1265c8] font-semibold hover:bg-[#dcebff] inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Edit3 className="w-3 h-3" />
                                <span>Edit / Files</span>
                              </button>
                            ) : null}
                            {t.status === 'draft' ? (
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void handlePublishDraftTask(t)}
                                className="px-2.5 py-1 rounded-[7px] bg-[#15966b] text-white font-semibold hover:bg-[#117a57] cursor-pointer"
                              >
                                Publish Job
                              </button>
                            ) : null}
                            {canPauseOrClose && !isClosed ? (
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void handleTogglePauseTask(t)}
                                className="px-2.5 py-1 rounded-[7px] bg-[#fff8e6] border border-[#f0d590] text-[#9a6700] font-semibold inline-flex items-center gap-1 cursor-pointer"
                              >
                                {isPaused ? <PlayCircle className="w-3.5 h-3.5" /> : <PauseCircle className="w-3.5 h-3.5" />}
                                <span>{isPaused ? 'Resume Applications' : 'Pause Applications'}</span>
                              </button>
                            ) : null}
                            {canPauseOrClose ? (
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void handleToggleCloseTask(t)}
                                className="px-2.5 py-1 rounded-[7px] border border-[#dce5f0] text-[#172b46] font-semibold hover:bg-[#f3f6fa] cursor-pointer"
                              >
                                {isClosed ? 'Reopen Applications' : 'Close Applications'}
                              </button>
                            ) : null}
                            {isEditable ? (
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void handleCancelClientTask(t)}
                                className="px-2.5 py-1 rounded-[7px] border border-[#f1c7c7] text-[#d34552] font-semibold hover:bg-[#fff0f0] cursor-pointer"
                              >
                                Cancel
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => switchTab('bids')}
                              className="text-[#1265c8] font-semibold hover:underline cursor-pointer"
                            >
                              Proposals ({taskBidCount}) &rarr;
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}

          {/* 5. MARKETPLACE (4-TAB CONSOLIDATED VIEW) */}
          {activeTab === 'jobs' ? (
            <div className="space-y-5">
              <div className="swas-card rounded-[13px] p-2 flex flex-wrap gap-2">
                {[
                  { id: 'find_jobs' as const, label: `Open Marketplace (${marketplaceFeedTasks.length})` },
                  { id: 'applications' as const, label: `Proposals Received (${structuredProposals.length || bids.length})` },
                  { id: 'assigned' as const, label: `Assigned Workers (${activeAssignments.length})` },
                  { id: 'completed' as const, label: `Completed Jobs (${completedAssignments.length})` },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setJobsSubTab(t.id)}
                    className={`px-4 py-2 rounded-[9px] text-[13px] font-semibold cursor-pointer ${
                      jobsSubTab === t.id
                        ? 'bg-[#1265c8] text-white'
                        : 'text-[#42556f] hover:bg-[#e9f2ff] hover:text-[#1265c8]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {jobsSubTab === 'find_jobs' ? (
                <ClientMarketplaceWorkflow
                  mode="marketplace"
                  uid={uid || ''}
                  marketplaceTasks={marketplaceFeedTasks}
                  myBids={myPlacedBids}
                  myProposals={myPlacedProposals}
                  myAssignments={myAwardedAssignments}
                  mySubmissions={myTaskSubmissions}
                  onSwitchTab={(tab) => switchTab(tab as ClientTab)}
                  onFeedback={setFeedback}
                />
              ) : jobsSubTab === 'applications' ? (
                <div className="space-y-3">
                  {sortedBids.map((b) => (
                    <div key={b.bidId} className="swas-card rounded-[13px] p-5 flex flex-wrap items-center justify-between gap-4">
                      <div>
                        <p className="text-[14px] font-semibold text-[#172b46]">{b.taskTitle}</p>
                        <p className="swas-meta">
                          {b.workerName} &middot; {formatKes(b.amountKes)} &middot; {b.status}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => switchTab('bids')}
                        className="px-3.5 py-2 rounded-[9px] bg-[#e9f2ff] text-[#1265c8] text-[12px] font-semibold cursor-pointer"
                      >
                        Manage in Bids
                      </button>
                    </div>
                  ))}
                  {sortedBids.length === 0 ? (
                    <div className="swas-card rounded-[13px] p-10 text-center swas-desc">No bids received yet.</div>
                  ) : null}
                </div>
              ) : jobsSubTab === 'assigned' ? (
                <div className="space-y-3">
                  {activeAssignments.map((a) => (
                    <div key={a.assignmentId} className="swas-card rounded-[13px] p-5 flex flex-wrap items-center justify-between gap-4">
                      <div>
                        <p className="text-[14px] font-semibold text-[#172b46]">{a.taskTitle}</p>
                        <p className="swas-meta">
                          Worker: {a.workerName} &middot; {formatKes(a.agreedAmountKes)} &middot; {a.status}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => switchTab('assignments')}
                        className="px-3.5 py-2 rounded-[9px] swas-btn-primary text-[12px] font-semibold cursor-pointer"
                      >
                        Open Project
                      </button>
                    </div>
                  ))}
                  {activeAssignments.length === 0 ? (
                    <div className="swas-card rounded-[13px] p-10 text-center swas-desc">No active assignments.</div>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-3">
                  {completedAssignments.map((a) => (
                    <div key={a.assignmentId} className="swas-card rounded-[13px] p-5 flex flex-wrap items-center justify-between gap-4">
                      <div>
                        <p className="text-[14px] font-semibold text-[#172b46]">{a.taskTitle}</p>
                        <p className="swas-meta">
                          Completed by {a.workerName} &middot; {formatKes(a.agreedAmountKes)}
                        </p>
                      </div>
                      <span className="px-2.5 py-1 rounded border text-[11px] font-semibold text-[#15966b] bg-[#eaf8f2] border-[#bce8d4]">
                        Completed
                      </span>
                    </div>
                  ))}
                  {completedAssignments.length === 0 ? (
                    <div className="swas-card rounded-[13px] p-10 text-center swas-desc">No completed projects yet.</div>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}

          {/* 5B. CLIENT BIDDING & EXECUTION WORKFLOW SECTIONS */}
          {activeTab === 'my_bids' ||
          activeTab === 'approved_tasks' ||
          activeTab === 'active_tasks' ||
          activeTab === 'my_submissions' ? (
            <ClientMarketplaceWorkflow
              mode={activeTab}
              uid={uid || ''}
              marketplaceTasks={marketplaceFeedTasks}
              myBids={myPlacedBids}
              myProposals={myPlacedProposals}
              myAssignments={myAwardedAssignments}
              mySubmissions={myTaskSubmissions}
              onSwitchTab={(tab) => switchTab(tab as ClientTab)}
              onFeedback={setFeedback}
            />
          ) : null}

          {/* 6. TASK CENTER */}
          {activeTab === 'task_center' ? (
            <div className="grid lg:grid-cols-3 gap-5">
              <div className="swas-card rounded-[13px] p-5 space-y-3">
                <h3 className="swas-heading-card">1. Open &amp; Moderated Briefs</h3>
                {tasks.filter((t) => t.status === 'published' || t.status === 'pending').length === 0 ? (
                  <p className="swas-desc">No open briefs awaiting bids.</p>
                ) : (
                  tasks
                    .filter((t) => t.status === 'published' || t.status === 'pending')
                    .map((t) => (
                      <div key={t.taskId} className="p-3 rounded-[9px] bg-[#f9fbfe] border border-[#dce5f0]">
                        <p className="text-[13px] font-semibold text-[#172b46]">{t.title}</p>
                        <p className="swas-meta mt-0.5">
                          {t.status} &middot; {formatKes(t.budgetKes)}
                        </p>
                      </div>
                    ))
                )}
              </div>

              <div className="swas-card rounded-[13px] p-5 space-y-3">
                <h3 className="swas-heading-card">2. Pending Bid Decisions</h3>
                {pendingBids.length === 0 ? (
                  <p className="swas-desc">All bids reviewed.</p>
                ) : (
                  pendingBids.map((b) => (
                    <div key={b.bidId} className="p-3 rounded-[9px] bg-[#f9fbfe] border border-[#dce5f0]">
                      <p className="text-[13px] font-semibold text-[#172b46]">{b.taskTitle}</p>
                      <p className="swas-meta mt-0.5">
                        {b.workerName} &middot; {formatKes(b.amountKes)}
                      </p>
                      <button
                        type="button"
                        onClick={() => switchTab('bids')}
                        className="mt-2 text-[12px] font-semibold text-[#1265c8] hover:underline cursor-pointer"
                      >
                        Decide Proposal &rarr;
                      </button>
                    </div>
                  ))
                )}
              </div>

              <div className="swas-card rounded-[13px] p-5 space-y-3">
                <h3 className="swas-heading-card">3. Deliverables in Review</h3>
                {readySubmissions.length === 0 ? (
                  <p className="swas-desc">No deliverables awaiting sign-off.</p>
                ) : (
                  readySubmissions.map((s) => (
                    <div key={s.submissionId} className="p-3 rounded-[9px] bg-[#f9fbfe] border border-[#dce5f0]">
                      <p className="text-[13px] font-semibold text-[#172b46]">{s.taskTitle}</p>
                      <p className="swas-meta mt-0.5">From {s.workerName}</p>
                      <button
                        type="button"
                        onClick={() => setReviewTarget({ submission: s, decision: 'approved' })}
                        className="mt-2 text-[12px] font-semibold text-[#15966b] hover:underline cursor-pointer"
                      >
                        Approve / Request Revision &rarr;
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : null}

          {/* 7. RECEIVED PROPOSALS */}
          {activeTab === 'bids' ? (
            <div className="space-y-4">
              {sortedBids.length === 0 && structuredProposals.length === 0 ? (
                <div className="swas-card rounded-[13px] p-10 text-center">
                  <p className="swas-heading-card">No proposals received yet</p>
                  <p className="swas-desc mt-1">Once your jobs are published, worker proposals will appear here.</p>
                </div>
              ) : (
                (structuredProposals.length > 0
                  ? structuredProposals.map((p) => {
                      const bidMatch = bids.find((b) => b.bidId === (p.bidId || p.proposalId));
                      return {
                        id: p.proposalId,
                        taskId: p.taskId,
                        taskTitle: p.taskTitle || bidMatch?.taskTitle || 'Job Brief',
                        workerName: p.workerName || bidMatch?.workerName || 'Verified Worker',
                        amountKes: p.amountKes,
                        proposalText: p.proposedApproach,
                        status: p.status || bidMatch?.status || 'submitted',
                        createdAt: p.createdAt,
                        meta: p,
                      };
                    })
                  : sortedBids.map((bid) => ({
                      id: bid.bidId,
                      taskId: bid.taskId,
                      taskTitle: bid.taskTitle || 'Job Brief',
                      workerName: bid.workerName || 'Verified Worker',
                      amountKes: bid.amountKes,
                      proposalText: bid.proposal || '',
                      status: proposalMetaMap.get(bid.bidId)?.status || bid.status,
                      createdAt: bid.createdAt,
                      meta: proposalMetaMap.get(bid.bidId),
                    }))
                )
                  .filter((item) => {
                    if (!searchLower) return true;
                    return (
                      item.taskTitle.toLowerCase().includes(searchLower) ||
                      item.workerName.toLowerCase().includes(searchLower) ||
                      item.proposalText.toLowerCase().includes(searchLower)
                    );
                  })
                  .map((item) => {
                    const meta = item.meta;
                    const loadedDocs = proposalDocsMap[item.id];
                    const st = item.status.toLowerCase();
                    const isDecidable = [
                      'pending',
                      'submitted',
                      'under_review',
                      'shortlisted',
                      'clarification_requested',
                    ].includes(st);
                    return (
                      <div key={item.id} className="swas-card rounded-[13px] p-5 space-y-3">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="swas-heading-section">{item.taskTitle}</h3>
                              <span
                                className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                                  item.status
                                )}`}
                              >
                                {item.status.replace(/_/g, ' ')}
                              </span>
                            </div>
                            <p className="swas-meta mt-1">
                              Submitted by <strong className="text-[#172b46]">{item.workerName}</strong>
                              {meta?.workerTitle ? ` (${meta.workerTitle})` : ''} on {formatDate(item.createdAt)}
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="font-mono text-[17px] font-bold text-[#1265c8]">{formatKes(item.amountKes)}</p>
                            {meta?.estimatedDeliveryTime ? (
                              <p className="swas-meta">Est. Completion: {meta.estimatedDeliveryTime}</p>
                            ) : null}
                          </div>
                        </div>

                        <p className="text-[14px] text-[#42556f] bg-[#f9fbfe] border border-[#e1e8f2] rounded-[9px] p-3.5 whitespace-pre-line">
                          {item.proposalText}
                        </p>

                        {meta ? (
                          <div className="rounded-[9px] bg-[#f7faff] border border-[#dce5f0] p-3 space-y-1.5 text-[12px] text-[#42556f]">
                            {meta.relevantExperience ? (
                              <p>
                                <strong className="text-[#172b46]">Relevant Experience:</strong> {meta.relevantExperience}
                              </p>
                            ) : null}
                            {meta.matchingSkills && meta.matchingSkills.length > 0 ? (
                              <p>
                                <strong className="text-[#172b46]">Matching Skills:</strong> {meta.matchingSkills.join(' · ')}
                              </p>
                            ) : null}
                            {meta.clarificationNote ? (
                              <p className="text-[#9a6700] bg-[#fff8e6] border border-[#f0d590] rounded px-2.5 py-1.5">
                                <strong>Clarification Requested:</strong> {meta.clarificationNote}
                              </p>
                            ) : null}
                            {meta.clarificationResponse ? (
                              <p className="text-[#15966b] bg-[#eaf8f2] border border-[#bce8d4] rounded px-2.5 py-1.5">
                                <strong>Worker Clarification Reply:</strong> {meta.clarificationResponse}
                              </p>
                            ) : null}
                            {meta.rejectionReason ? (
                              <p className="text-[#d34552]">
                                <strong>Rejection Reason:</strong> {meta.rejectionReason}
                              </p>
                            ) : null}
                            {meta.attachmentIds && meta.attachmentIds.length > 0 && !loadedDocs ? (
                              <button
                                type="button"
                                onClick={() => void handleLoadProposalDocs(item.id)}
                                className="inline-flex items-center gap-1.5 text-[#1265c8] font-semibold hover:underline cursor-pointer"
                              >
                                <Paperclip className="w-3.5 h-3.5" />
                                <span>Inspect {meta.attachmentIds.length} Proposal Attachment(s)</span>
                              </button>
                            ) : null}
                          </div>
                        ) : null}

                        {loadedDocs ? (
                          <DocumentManagerPanel
                            taskId={item.taskId}
                            proposalId={item.id}
                            category="proposal_attachment"
                            documents={loadedDocs}
                            canUpload={false}
                            title="Proposal Attachments"
                            emptyLabel="No files attached to this proposal."
                          />
                        ) : null}

                        <div className="flex flex-wrap gap-2.5 pt-1">
                          {meta ? (
                            <button
                              type="button"
                              onClick={() => {
                                setInspectProposal(meta);
                                void handleLoadProposalDocs(meta.proposalId);
                              }}
                              className="px-3.5 py-2 bg-white border border-[#dce5f0] text-[#172b46] swas-btn-text rounded-[9px] hover:bg-[#f3f6fa] inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <Eye className="w-4 h-4" />
                              <span>View Proposal</span>
                            </button>
                          ) : null}
                          {isDecidable ? (
                            <>
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void handleProposalAction(item.id, 'accept')}
                                className="px-4 py-2 swas-btn-primary swas-btn-text rounded-[9px] inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                              >
                                <CheckCircle2 className="w-4 h-4" />
                                <span>Accept &amp; Assign</span>
                              </button>
                              {st !== 'shortlisted' && meta ? (
                                <button
                                  type="button"
                                  disabled={busyAction}
                                  onClick={() => void handleProposalAction(item.id, 'shortlist')}
                                  className="px-3.5 py-2 bg-[#eaf8f2] border border-[#bce8d4] text-[#15966b] swas-btn-text rounded-[9px] hover:bg-[#ddf4ea] inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                                >
                                  <span>Shortlist</span>
                                </button>
                              ) : null}
                              {meta ? (
                                <button
                                  type="button"
                                  disabled={busyAction}
                                  onClick={() => {
                                    setProposalDecisionReason('');
                                    setProposalDecisionModal({
                                      proposalId: item.id,
                                      workerName: item.workerName,
                                      taskTitle: item.taskTitle,
                                      action: 'request_clarification',
                                    });
                                  }}
                                  className="px-3.5 py-2 bg-[#fff8e6] border border-[#f0d590] text-[#9a6700] swas-btn-text rounded-[9px] inline-flex items-center gap-1.5 cursor-pointer"
                                >
                                  <MessageSquare className="w-4 h-4" />
                                  <span>Request Clarification</span>
                                </button>
                              ) : null}
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => {
                                  setProposalDecisionReason('');
                                  setProposalDecisionModal({
                                    proposalId: item.id,
                                    workerName: item.workerName,
                                    taskTitle: item.taskTitle,
                                    action: 'reject',
                                  });
                                }}
                                className="px-4 py-2 bg-white border border-[#f1c7c7] text-[#d34552] swas-btn-text rounded-[9px] hover:bg-[#fff0f0] inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                              >
                                <XCircle className="w-4 h-4" />
                                <span>Reject</span>
                              </button>
                            </>
                          ) : null}
                        </div>
                      </div>
                    );
                  })
              )}
            </div>
          ) : null}

          {/* 8. ASSIGNED WORKERS & COMPLETED JOBS */}
          {activeTab === 'assignments' || activeTab === 'completed' ? (
            <div className="space-y-4">
              {(activeTab === 'completed' ? completedAssignments : sortedAssignments).length === 0 ? (
                <div className="swas-card rounded-[13px] p-10 text-center">
                  <p className="swas-heading-card">
                    {activeTab === 'completed' ? 'No completed jobs yet' : 'No assigned workers yet'}
                  </p>
                  <p className="swas-desc mt-1">
                    Accept a worker proposal to begin tracking progress, deliverables, and reviews.
                  </p>
                </div>
              ) : (
                (activeTab === 'completed' ? completedAssignments : sortedAssignments).map((asg) => {
                  const asgSubs = sortedSubmissions.filter((s) => s.assignmentId === asg.assignmentId);
                  const advTarget = asg.advanceAmountKes ?? 0;
                  const balTarget = asg.remainingBalanceKes ?? Math.max(0, asg.agreedAmountKes - advTarget);
                  const advPaid = asg.advancePaidKes ?? 0;
                  const balPaid = asg.finalPaidKes ?? 0;
                  const progressPct = Math.min(100, Math.max(0, Number(asg.progressPercent ?? (asg.status === 'completed' ? 100 : asg.status === 'submitted' ? 100 : 0))));
                  return (
                    <div key={asg.assignmentId} className="swas-card rounded-[13px] p-5 space-y-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="swas-heading-section">{asg.taskTitle}</h3>
                            <span
                              className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                                asg.status
                              )}`}
                            >
                              {asg.status.replace(/_/g, ' ')}
                            </span>
                            {asg.supervisionStatus ? (
                              <span
                                className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                                  asg.supervisionStatus
                                )}`}
                              >
                                QA: {asg.supervisionStatus.replace(/_/g, ' ')}
                              </span>
                            ) : null}
                            {asg.fundingStatus ? (
                              <span
                                className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                                  asg.fundingStatus
                                )}`}
                              >
                                {asg.fundingStatus.replace(/_/g, ' ')}
                              </span>
                            ) : null}
                          </div>
                          <p className="swas-meta mt-1">
                            {asg.allocationType === 'team' ? (
                              <>
                                Team: <strong className="text-[#172b46]">{asg.teamName || 'Assigned Team'}</strong> (Lead:{' '}
                                {asg.workerName})
                              </>
                            ) : (
                              <>
                                Worker: <strong className="text-[#172b46]">{asg.workerName}</strong>
                              </>
                            )}{' '}
                            &middot; Agreed{' '}
                            <strong className="font-mono text-[#172b46]">{formatKes(asg.agreedAmountKes)}</strong>
                            {asg.deadline ? ` · Due ${formatDate(asg.deadline)}` : ''}
                            {asg.startedAt ? ` · Started ${formatDateTime(asg.startedAt)}` : ' · Awaiting Worker Start'}
                          </p>
                        </div>

                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => setActiveWorkspaceAssignmentId(asg.assignmentId)}
                            className="px-3.5 py-1.5 rounded-[8px] swas-btn-primary text-[12px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                          >
                            <ClipboardCheck className="w-3.5 h-3.5" />
                            <span>Open Delivery Workspace</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedAssignmentId(asg.assignmentId);
                              switchTab('messages');
                            }}
                            className="px-3.5 py-1.5 rounded-[8px] bg-[#e9f2ff] text-[#1265c8] text-[12px] font-semibold hover:bg-[#dcebff] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                            <span>SWAS CONNECT</span>
                          </button>
                          {asg.status !== 'completed' && asg.status !== 'disputed' ? (
                            <button
                              type="button"
                              onClick={() => setDisputeAssignment(asg)}
                              className="px-3.5 py-1.5 rounded-[8px] bg-white border border-[#f1c7c7] text-[#d34552] text-[12px] font-semibold hover:bg-[#fff0f0] inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              <span>Open Dispute</span>
                            </button>
                          ) : null}
                        </div>
                      </div>

                      {/* Read-only Worker Live Progress Bar */}
                      <div className="rounded-[10px] bg-[#f7faff] border border-[#dce5f0] p-3 space-y-1.5">
                        <div className="flex items-center justify-between text-[12px]">
                          <span className="font-semibold text-[#172b46]">Worker Progress Tracking (Read-Only)</span>
                          <span className="font-mono font-bold text-[#1265c8]">{progressPct}%</span>
                        </div>
                        <div className="h-2 rounded-full bg-[#e1e8f2] overflow-hidden">
                          <div
                            className="h-full bg-[#1265c8] transition-all duration-300"
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                        {asg.progressNote ? (
                          <p className="text-[12px] text-[#42556f]">Latest update: {asg.progressNote}</p>
                        ) : null}
                      </div>

                      {asg.supervisionStatus === 'client_approved' ? (
                        <div className="rounded-[9px] bg-[#fff8e6] border border-[#f0d590] p-3 text-[12px] text-[#9a6700] flex items-center gap-2">
                          <Clock className="w-4 h-4 shrink-0" />
                          <span>
                            <strong>Pending SWAS TASKS Administrative Verification (90-min SLA):</strong> You approved the deliverable. Administration is conducting final QA before marking the job Completed and authorizing payout release.
                            {asg.reviewDeadlineAt ? ` Review deadline: ${formatDateTime(asg.reviewDeadlineAt)}` : ''}
                          </span>
                        </div>
                      ) : null}

                      <div className="rounded-[10px] bg-[#f9fbfe] border border-[#dce5f0] p-3.5 grid sm:grid-cols-2 lg:grid-cols-4 gap-3 text-[12px]">
                        <div>
                          <p className="text-[#5b6d85]">Payment Arrangement</p>
                          <p className="font-semibold text-[#172b46] mt-0.5">
                            {formatPaymentArrangement(asg.paymentArrangement)}
                          </p>
                        </div>
                        <div>
                          <p className="text-[#5b6d85]">Advance Payment</p>
                          <p className="font-mono font-semibold text-[#102b50] mt-0.5">
                            {formatKes(advTarget)} <span className="text-[#15966b]">(Paid {formatKes(advPaid)})</span>
                          </p>
                        </div>
                        <div>
                          <p className="text-[#5b6d85]">Post-Approval Balance</p>
                          <p className="font-mono font-semibold text-[#102b50] mt-0.5">
                            {formatKes(balTarget)} <span className="text-[#15966b]">(Paid {formatKes(balPaid)})</span>
                          </p>
                        </div>
                        <div>
                          <p className="text-[#5b6d85]">Escrow Funded / Gate</p>
                          <p className="font-semibold text-[#172b46] mt-0.5">
                            <span className="font-mono">{formatKes(asg.fundedAmountKes ?? 0)}</span> &middot;{' '}
                            {asg.approvalRequired === false ? 'Approval optional' : 'Admin QA gate'}
                          </p>
                        </div>
                        {asg.teamMembers && asg.teamMembers.length > 0 ? (
                          <div className="sm:col-span-2 lg:col-span-4 border-t border-[#e8eef7] pt-2 text-[#42556f]">
                            <span className="font-semibold text-[#172b46]">Team Split:</span>{' '}
                            {asg.teamMembers
                              .map((m) => `${m.name} (${m.sharePercent ?? 0}%${m.role ? ` · ${m.role}` : ''})`)
                              .join(', ')}
                          </div>
                        ) : null}
                        {asg.paymentConditions ? (
                          <div className="sm:col-span-2 lg:col-span-4 border-t border-[#e8eef7] pt-2 text-[#42556f]">
                            <span className="font-semibold text-[#172b46]">Payment Conditions:</span>{' '}
                            {asg.paymentConditions}
                          </div>
                        ) : null}
                        {asg.correctionNotes ? (
                          <div className="sm:col-span-2 lg:col-span-4 rounded-[8px] bg-[#fff8e6] border border-[#f0d590] p-2.5 text-[#9a6700]">
                            <strong>Review / Correction Note:</strong> {asg.correctionNotes}
                          </div>
                        ) : null}
                      </div>

                      {asgSubs.length > 0 ? (
                        <div className="space-y-2.5 pt-2 border-t border-[#e1e8f2]">
                          <p className="text-[12px] font-semibold uppercase tracking-wide text-[#5b6d85]">
                            Deliverable Submissions ({asgSubs.length})
                          </p>
                          {asgSubs.map((sub) => {
                            const subDocs = submissionDocsMap[sub.submissionId];
                            return (
                              <div
                                key={sub.submissionId}
                                className="rounded-[10px] bg-[#f9fbfe] border border-[#dce5f0] p-3.5 space-y-2.5"
                              >
                                <div className="flex flex-wrap items-start justify-between gap-3">
                                  <div className="space-y-1 max-w-2xl">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span
                                        className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                                          sub.status
                                        )}`}
                                      >
                                        {sub.status.replace(/_/g, ' ')}
                                      </span>
                                      <span className="px-2 py-0.5 rounded bg-[#e9f2ff] text-[#1265c8] text-[11px] font-mono font-semibold">
                                        v{sub.version || 1}
                                      </span>
                                      <span className="swas-meta">{formatDateTime(sub.createdAt)}</span>
                                    </div>
                                    {sub.title ? (
                                      <p className="text-[14px] font-semibold text-[#172b46]">{sub.title}</p>
                                    ) : null}
                                    <p className="text-[13px] text-[#42556f]">{sub.summary}</p>
                                    <div className="flex flex-wrap items-center gap-3 pt-0.5">
                                      {sub.deliverableUrl ? (
                                        <a
                                          href={sub.deliverableUrl}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#1265c8] hover:underline"
                                        >
                                          <span>Open Deliverable Link</span>
                                          <ExternalLink className="w-3.5 h-3.5" />
                                        </a>
                                      ) : null}
                                      <button
                                        type="button"
                                        onClick={() => void handleLoadSubmissionDocs(sub.submissionId, sub.assignmentId)}
                                        className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#1265c8] hover:underline cursor-pointer"
                                      >
                                        <Paperclip className="w-3.5 h-3.5" />
                                        <span>Inspect Attached Files</span>
                                      </button>
                                    </div>
                                    {sub.reviewerNote ? (
                                      <p className="text-[12px] text-[#5b6d85]">Reviewer note: {sub.reviewerNote}</p>
                                    ) : null}
                                  </div>

                                  {sub.status === 'submitted' ? (
                                    <div className="flex flex-wrap gap-2">
                                      <button
                                        type="button"
                                        onClick={() => setReviewTarget({ submission: sub, decision: 'approved' })}
                                        className="px-3 py-1.5 rounded-[8px] bg-[#15966b] hover:bg-[#117a57] text-white text-[12px] font-semibold cursor-pointer"
                                      >
                                        Approve Work
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setReviewTarget({ submission: sub, decision: 'revision_requested' })
                                        }
                                        className="px-3 py-1.5 rounded-[8px] bg-[#fff8e6] border border-[#f0d590] text-[#9a6700] text-[12px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                      >
                                        <RotateCcw className="w-3.5 h-3.5" />
                                        <span>Request Corrections</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setReviewTarget({ submission: sub, decision: 'rejected' })}
                                        className="px-3 py-1.5 rounded-[8px] bg-[#fff0f0] border border-[#f1c7c7] text-[#d34552] text-[12px] font-semibold cursor-pointer"
                                      >
                                        Reject
                                      </button>
                                    </div>
                                  ) : null}
                                </div>

                                {subDocs ? (
                                  <DocumentManagerPanel
                                    taskId={sub.taskId}
                                    assignmentId={sub.assignmentId}
                                    submissionId={sub.submissionId}
                                    category="deliverable_submission"
                                    documents={subDocs}
                                    canUpload={false}
                                    title="Submitted Deliverable Files"
                                    emptyLabel="No uploaded files attached to this version."
                                  />
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
              {activeTab === 'completed' ? (
                <div className="pt-2">
                  <ClientMarketplaceWorkflow
                    mode="completed"
                    uid={uid || ''}
                    marketplaceTasks={marketplaceFeedTasks}
                    myBids={myPlacedBids}
                    myProposals={myPlacedProposals}
                    myAssignments={myAwardedAssignments}
                    mySubmissions={myTaskSubmissions}
                    onSwitchTab={(tab) => switchTab(tab as ClientTab)}
                    onFeedback={setFeedback}
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 9. WORK UNDER REVIEW */}
          {activeTab === 'deliverables' ? (
            <div className="space-y-4">
              {sortedSubmissions.length === 0 ? (
                <div className="swas-card rounded-[13px] p-10 text-center swas-desc">
                  No deliverables have been uploaded for your jobs yet.
                </div>
              ) : (
                sortedSubmissions.map((sub) => {
                  const subDocs = submissionDocsMap[sub.submissionId];
                  return (
                    <div key={sub.submissionId} className="swas-card rounded-[13px] p-5 space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="space-y-1.5 max-w-2xl">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                                sub.status
                              )}`}
                            >
                              {sub.status.replace(/_/g, ' ')}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-[#e9f2ff] text-[#1265c8] text-[11px] font-mono font-semibold">
                              v{sub.version || 1}
                            </span>
                            <span className="swas-meta">{formatDateTime(sub.createdAt)}</span>
                          </div>
                          <h3 className="swas-heading-card">{sub.title || sub.taskTitle}</h3>
                          <p className="swas-meta">
                            Job: <strong className="text-[#172b46]">{sub.taskTitle}</strong> &middot; Worker: {sub.workerName}
                          </p>
                          <p className="text-[14px] text-[#42556f] pt-1">{sub.summary}</p>
                          {sub.status === 'under_admin_review' ? (
                            <p className="text-[12px] text-[#9a6700] bg-[#fff8e6] border border-[#f0d590] rounded-[8px] px-3 py-2">
                              Approved by you · Under SWAS TASKS Administrative Verification (90-min SLA
                              {sub.reviewDeadlineAt ? ` · Due ${formatDateTime(sub.reviewDeadlineAt)}` : ''}).
                            </p>
                          ) : null}
                          {sub.reviewerNote ? (
                            <p className="text-[12px] text-[#5b6d85]">Reviewer note: {sub.reviewerNote}</p>
                          ) : null}
                          <div className="flex flex-wrap items-center gap-3 pt-1">
                            {sub.deliverableUrl ? (
                              <a
                                href={sub.deliverableUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#1265c8] hover:underline"
                              >
                                <span>Inspect Deliverable Link</span>
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => void handleLoadSubmissionDocs(sub.submissionId, sub.assignmentId)}
                              className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#1265c8] hover:underline cursor-pointer"
                            >
                              <Paperclip className="w-3.5 h-3.5" />
                              <span>Inspect Attached Files</span>
                            </button>
                          </div>
                        </div>
                        {sub.status === 'submitted' ? (
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => setReviewTarget({ submission: sub, decision: 'approved' })}
                              className="px-3.5 py-2 rounded-[9px] bg-[#15966b] hover:bg-[#117a57] text-white text-[12px] font-semibold cursor-pointer"
                            >
                              Approve Work
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setReviewTarget({ submission: sub, decision: 'revision_requested' })
                              }
                              className="px-3.5 py-2 rounded-[9px] bg-[#fff8e6] border border-[#f0d590] text-[#9a6700] text-[12px] font-semibold cursor-pointer"
                            >
                              Request Corrections
                            </button>
                            <button
                              type="button"
                              onClick={() => setReviewTarget({ submission: sub, decision: 'rejected' })}
                              className="px-3.5 py-2 rounded-[9px] bg-[#fff0f0] border border-[#f1c7c7] text-[#d34552] text-[12px] font-semibold cursor-pointer"
                            >
                              Reject
                            </button>
                          </div>
                        ) : null}
                      </div>
                      {subDocs ? (
                        <DocumentManagerPanel
                          taskId={sub.taskId}
                          assignmentId={sub.assignmentId}
                          submissionId={sub.submissionId}
                          category="deliverable_submission"
                          documents={subDocs}
                          canUpload={false}
                          title="Submitted Deliverable Files"
                          emptyLabel="No uploaded files attached to this version."
                        />
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          ) : null}

          {/* 9b. REVISION REQUESTS */}
          {activeTab === 'revision_requests' ? (
            <div className="space-y-4">
              {revisionSubmissions.length === 0 && revisionAssignments.length === 0 ? (
                <div className="swas-card rounded-[13px] p-10 text-center swas-desc">
                  No active revision requests. Deliverables sent back for corrections will appear here with full feedback history.
                </div>
              ) : (
                revisionSubmissions.map((sub) => (
                  <div key={sub.submissionId} className="swas-card rounded-[13px] p-5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <h3 className="swas-heading-card">{sub.title || sub.taskTitle}</h3>
                        <span className="px-2 py-0.5 rounded border text-[11px] font-semibold text-[#9a6700] bg-[#fff8e6] border-[#f0d590]">
                          Corrections Requested (v{sub.version || 1})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveWorkspaceAssignmentId(sub.assignmentId)}
                        className="px-3 py-1.5 rounded-[8px] swas-btn-primary text-[12px] font-semibold cursor-pointer"
                      >
                        Open Delivery Workspace
                      </button>
                    </div>
                    <p className="swas-meta">
                      Job: {sub.taskTitle} &middot; Worker: {sub.workerName} &middot; {formatDateTime(sub.updatedAt)}
                    </p>
                    {sub.reviewerNote ? (
                      <div className="rounded-[9px] bg-[#fff8e6] border border-[#f0d590] p-3 text-[13px] text-[#9a6700]">
                        <strong>Requested Corrections:</strong> {sub.reviewerNote}
                      </div>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          ) : null}

          {/* 10. CLIENT FINANCE & PAYOUTS HUB */}
          {activeTab === 'finance_overview' ||
          activeTab === 'wallet' ||
          activeTab === 'payout_methods' ||
          activeTab === 'withdraw' ||
          activeTab === 'withdrawal_history' ||
          activeTab === 'receipts' ? (
            <ClientPayoutHub
              mode={activeTab}
              onNavigateTab={(tab) => switchTab(tab as ClientTab)}
              platformFeePercent={publicConfig?.settings?.platformFeePercent ?? 10}
            />
          ) : null}

          {activeTab === 'referrals' ? <ClientReferralsView /> : null}

          {/* 11. PAYMENTS & RECEIPTS */}
          {activeTab === 'payments' ? (
            <div className="swas-card rounded-[13px] overflow-hidden">
              <div className="p-5 border-b border-[#e1e8f2] flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="swas-heading-section">Transaction Ledger &amp; Receipts</h2>
                  <p className="swas-desc">Live Kenyan Shilling (KES) ledger synchronized from Finance Control.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => switchTab('withdraw')}
                    className="px-3.5 py-2 bg-[#1265c8] text-white rounded-[9px] text-[12px] font-semibold hover:bg-[#0e52a5] cursor-pointer"
                  >
                    Withdraw Funds
                  </button>
                  <button
                    type="button"
                    onClick={() => switchTab('receipts')}
                    className="px-3.5 py-2 bg-[#e9f2ff] text-[#1265c8] rounded-[9px] text-[12px] font-semibold hover:bg-[#dcebff] cursor-pointer"
                  >
                    Payout Receipts
                  </button>
                </div>
              </div>
              {sortedTransactions.length === 0 ? (
                <p className="p-10 text-center swas-desc">No transactions recorded on this account yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full swas-table text-left">
                    <thead className="bg-[#f9fbfe] border-b border-[#e1e8f2]">
                      <tr>
                        <th className="px-5 py-3">Date</th>
                        <th className="px-5 py-3">Type</th>
                        <th className="px-5 py-3">Amount</th>
                        <th className="px-5 py-3">Status</th>
                        <th className="px-5 py-3">Reference</th>
                        <th className="px-5 py-3 text-right">Receipt</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#e1e8f2]">
                      {sortedTransactions.map((tx) => (
                        <tr key={tx.transactionId} className="hover:bg-[#f9fbfe]">
                          <td className="px-5 py-3.5 text-[#42556f]">{formatDate(tx.createdAt)}</td>
                          <td className="px-5 py-3.5 font-medium text-[#172b46] capitalize">
                            <span>{formatTxType(tx.type)}</span>
                            {tx.note ? (
                              <span className="block text-[11px] font-normal normal-case text-[#5b6d85]">
                                {tx.note}
                              </span>
                            ) : null}
                          </td>
                          <td className="px-5 py-3.5 font-mono font-semibold text-[#102b50]">
                            {formatKes(tx.amountKes)}
                          </td>
                          <td className="px-5 py-3.5">
                            <span
                              className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                                tx.status
                              )}`}
                            >
                              {tx.status}
                            </span>
                          </td>
                          <td className="px-5 py-3.5 font-mono text-[12px] text-[#5b6d85]">
                            {tx.providerRef || tx.transactionId}
                          </td>
                          <td className="px-5 py-3.5 text-right">
                            <button
                              type="button"
                              onClick={() => setReceiptTx(tx)}
                              className="text-[#1265c8] hover:underline text-[12px] font-semibold cursor-pointer"
                            >
                              View Receipt
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}

          {/* 12. AUDIT ACTIVITY */}
          {activeTab === 'audit' ? (
            <div className="space-y-4">
              <div className="swas-card rounded-[13px] p-5">
                <div className="flex items-start justify-between gap-3 mb-4">
                  <div>
                    <h2 className="swas-heading-section flex items-center gap-2">
                      <Activity className="w-4 h-4 text-[#1265c8]" />
                      <span>Workspace Activity Timeline</span>
                    </h2>
                    <p className="swas-desc mt-1">
                      Chronological audit trail compiled from your task briefs, proposals, assignments, deliverables, KES ledger entries, and disputes. System-wide security logs remain protected for Control Centre Compliance Administrators.
                    </p>
                  </div>
                </div>

                {auditTimeline.length === 0 ? (
                  <p className="swas-desc py-8 text-center">No activity events recorded yet.</p>
                ) : (
                  <div className="divide-y divide-[#e1e8f2]">
                    {auditTimeline.slice(0, 50).map((evt) => (
                      <div key={evt.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <span className="text-[11px] font-semibold uppercase tracking-wide text-[#1265c8]">
                            {evt.category}
                          </span>
                          <p className="text-[14px] font-semibold text-[#172b46]">{evt.title}</p>
                          <p className="swas-meta">{evt.detail}</p>
                        </div>
                        <div className="text-right">
                          <span
                            className={`px-2 py-0.5 rounded border text-[11px] font-semibold capitalize ${statusPillClass(
                              evt.status
                            )}`}
                          >
                            {evt.status.replace(/_/g, ' ')}
                          </span>
                          <p className="swas-meta mt-1">{formatDateTime(evt.when)}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : null}

          {/* 13. MESSAGES */}
          {activeTab === 'messages' ? (
            <div className="swas-card rounded-[14px] overflow-hidden grid grid-cols-1 lg:grid-cols-12 min-h-[520px]">
              <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-[#e1e8f2] divide-y divide-[#e1e8f2]">
                <div className="px-4 py-3 bg-[#f9fbfe] text-[12px] font-semibold uppercase tracking-wide text-[#5b6d85]">
                  Assignment Threads ({assignments.length})
                </div>
                {assignments.length === 0 ? (
                  <p className="p-6 swas-desc">Accept a bid on any task to open direct assignment messaging.</p>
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
                      <p className="text-[14px] font-semibold text-[#172b46] truncate">{a.workerName}</p>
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
                      {messages.filter((m) => m.assignmentId === selectedAssignmentId).length === 0 ? (
                        <p className="text-center py-10 swas-desc">No messages in this assignment thread yet.</p>
                      ) : null}
                    </div>

                    <form
                      onSubmit={handleSendMessage}
                      className="p-4 bg-white border-t border-[#e1e8f2] flex gap-2.5"
                    >
                      <input
                        type="text"
                        value={messageBody}
                        onChange={(e) => setMessageBody(e.target.value)}
                        placeholder="Write a message to your assigned worker..."
                        className="flex-1 px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                      <button
                        type="submit"
                        disabled={busyAction || !messageBody.trim()}
                        className="px-4 py-2 swas-btn-primary swas-btn-text rounded-[9px] inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                      >
                        <Send className="w-4 h-4" />
                        <span>Send</span>
                      </button>
                    </form>
                  </>
                ) : (
                  <div className="flex-1 flex items-center justify-center p-8 swas-desc">
                    Select an active assignment thread to view or send messages.
                  </div>
                )}
              </div>
            </div>
          ) : null}

          {/* 14. NOTIFICATIONS */}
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

          {/* 15. HELP & SUPPORT */}
          {activeTab === 'support' ? (
            <SupportPortalView mode="client" onNavigate={onNavigate} />
          ) : null}

          {/* 16. PROFILE & SECURITY */}
          {activeTab === 'profile' ? (
            <div className="grid lg:grid-cols-12 gap-6">
              <form onSubmit={handleSaveProfile} className="lg:col-span-7 swas-card rounded-[13px] p-6 space-y-4">
                <h2 className="swas-heading-section">Client Profile &amp; Organization</h2>
                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block swas-label mb-1">Business / Organization Name</label>
                    <input
                      type="text"
                      value={profBusinessName}
                      onChange={(e) => setProfBusinessName(e.target.value)}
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
                    <label className="block swas-label mb-1">Country</label>
                    <input
                      type="text"
                      value={profCountry}
                      onChange={(e) => setProfCountry(e.target.value)}
                      className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    />
                  </div>
                  <div>
                    <label className="block swas-label mb-1">Region / County</label>
                    <input
                      type="text"
                      value={profRegion}
                      onChange={(e) => setProfRegion(e.target.value)}
                      className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block swas-label mb-1">Town / City</label>
                    <input
                      type="text"
                      value={profTown}
                      onChange={(e) => setProfTown(e.target.value)}
                      className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block swas-label mb-1">Organization Description</label>
                    <textarea
                      rows={3}
                      value={profBusinessDesc}
                      onChange={(e) => setProfBusinessDesc(e.target.value)}
                      className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={busyAction}
                  className="px-5 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer"
                >
                  Save Profile Changes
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

                <NotificationPreferencesCard role="client" />

                <div className="swas-card rounded-[13px] p-6 space-y-3">
                  <h3 className="swas-heading-card">Governance &amp; Policies</h3>
                  <p className="swas-desc">Review applicable SWAS TASKS client policies at any time.</p>
                  <div className="flex flex-wrap gap-2">
                    {['terms-and-conditions', 'privacy', 'platform-rules', 'refund'].map((slug) => (
                      <button
                        key={slug}
                        type="button"
                        onClick={() => openPolicySlug(slug)}
                        className="px-3 py-1.5 rounded-[8px] bg-[#e9f2ff] text-[#1265c8] text-[12px] font-semibold hover:bg-[#dcebff] cursor-pointer"
                      >
                        {CLIENT_POLICY_TITLES[slug] || slug}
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
        aria-label="Mobile Client Navigation"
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

      {/* Submission Review Modal */}
      {reviewTarget ? (
        <div className="fixed inset-0 z-50 bg-[#0b203d]/60 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-[#dce5f0] rounded-[14px] p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="swas-heading-section capitalize">
                {reviewTarget.decision === 'approved'
                  ? 'Approve Deliverable'
                  : reviewTarget.decision === 'revision_requested'
                  ? 'Request Corrections'
                  : 'Reject Deliverable'}
              </h3>
              <button
                type="button"
                onClick={() => setReviewTarget(null)}
                className="p-1.5 text-[#5b6d85] hover:text-[#172b46] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="swas-desc">
              Job: <strong>{reviewTarget.submission.taskTitle}</strong> by {reviewTarget.submission.workerName}
            </p>
            {reviewTarget.decision === 'approved' ? (
              <div className="rounded-[9px] bg-[#f7faff] border border-[#dce5f0] p-3 text-[12px] text-[#42556f]">
                Approving sends this deliverable to <strong>SWAS TASKS Administrative Verification (90-minute SLA)</strong> before final completion and payment release.
              </div>
            ) : null}
            <form onSubmit={handleReviewSubmission} className="space-y-4">
              <div>
                <label className="block swas-label mb-1">
                  {reviewTarget.decision === 'approved' ? 'Approval Note (Optional)' : 'Required Explanation / Correction Instructions *'}
                </label>
                <textarea
                  rows={3}
                  required={reviewTarget.decision !== 'approved'}
                  value={reviewNote}
                  onChange={(e) => setReviewNote(e.target.value)}
                  placeholder={
                    reviewTarget.decision === 'approved'
                      ? 'Optional appreciation or verification note...'
                      : 'Explain clearly what must be corrected or why this deliverable is rejected...'
                  }
                  className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                />
              </div>
              <div className="flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setReviewTarget(null)}
                  className="px-4 py-2 bg-white border border-[#dce5f0] text-[#42556f] rounded-[9px] text-[13px] font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction}
                  className="px-4 py-2 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer"
                >
                  Confirm Decision
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* Proposal Full Inspection Modal */}
      {inspectProposal ? (
        <div className="fixed inset-0 z-50 bg-[#0b203d]/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-2xl bg-white border border-[#dce5f0] rounded-[14px] p-6 shadow-2xl space-y-4 my-8">
            <div className="flex items-start justify-between gap-3 border-b border-[#e1e8f2] pb-3">
              <div>
                <p className="text-[12px] font-semibold text-[#1265c8]">{inspectProposal.taskTitle}</p>
                <h3 className="swas-heading-section mt-0.5">
                  Proposal from {inspectProposal.workerName}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setInspectProposal(null)}
                className="p-1.5 text-[#5b6d85] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid sm:grid-cols-3 gap-3 text-[12px] bg-[#f9fbfe] border border-[#dce5f0] rounded-[10px] p-3">
              <div>
                <p className="text-[#5b6d85]">Proposed Amount</p>
                <p className="font-mono font-bold text-[#102b50]">{formatKes(inspectProposal.amountKes)}</p>
              </div>
              <div>
                <p className="text-[#5b6d85]">Est. Completion</p>
                <p className="font-semibold text-[#172b46]">{inspectProposal.estimatedDeliveryTime || 'Not specified'}</p>
              </div>
              <div>
                <p className="text-[#5b6d85]">Status</p>
                <p className="font-semibold capitalize text-[#172b46]">{inspectProposal.status.replace(/_/g, ' ')}</p>
              </div>
            </div>
            <div>
              <p className="text-[12px] font-semibold text-[#172b46] mb-1">Cover Letter &amp; Proposed Approach</p>
              <p className="text-[14px] text-[#42556f] bg-[#f9fbfe] border border-[#dce5f0] rounded-[9px] p-3.5 whitespace-pre-line">
                {inspectProposal.proposedApproach}
              </p>
            </div>
            {inspectProposal.relevantExperience ? (
              <p className="text-[13px] text-[#42556f]">
                <strong className="text-[#172b46]">Relevant Experience:</strong> {inspectProposal.relevantExperience}
              </p>
            ) : null}
            {inspectProposal.comments ? (
              <p className="text-[13px] text-[#42556f]">
                <strong className="text-[#172b46]">Worker Notes:</strong> {inspectProposal.comments}
              </p>
            ) : null}
            {inspectProposal.clarificationResponse ? (
              <p className="text-[13px] text-[#15966b] bg-[#eaf8f2] border border-[#bce8d4] rounded-[9px] p-3">
                <strong>Clarification Response:</strong> {inspectProposal.clarificationResponse}
              </p>
            ) : null}
            <DocumentManagerPanel
              taskId={inspectProposal.taskId}
              proposalId={inspectProposal.proposalId}
              category="proposal_attachment"
              documents={proposalDocsMap[inspectProposal.proposalId] || []}
              canUpload={false}
              title="Supporting Documents"
              emptyLabel="No files attached to this proposal."
            />
          </div>
        </div>
      ) : null}

      {/* Proposal Rejection / Clarification Reason Modal */}
      {proposalDecisionModal ? (
        <div className="fixed inset-0 z-50 bg-[#0b203d]/60 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-[#dce5f0] rounded-[14px] p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="swas-heading-section">
                {proposalDecisionModal.action === 'reject'
                  ? 'Reject Proposal'
                  : 'Request Proposal Clarification'}
              </h3>
              <button
                type="button"
                onClick={() => setProposalDecisionModal(null)}
                className="p-1.5 text-[#5b6d85] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="swas-desc">
              Worker: <strong>{proposalDecisionModal.workerName}</strong> &middot; Job:{' '}
              <strong>{proposalDecisionModal.taskTitle}</strong>
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!proposalDecisionReason.trim()) return;
                void handleProposalAction(
                  proposalDecisionModal.proposalId,
                  proposalDecisionModal.action,
                  proposalDecisionReason.trim()
                );
              }}
              className="space-y-4"
            >
              <div>
                <label className="block swas-label mb-1">
                  {proposalDecisionModal.action === 'reject'
                    ? 'Mandatory Rejection Reason *'
                    : 'Clarification Question for Worker *'}
                </label>
                <textarea
                  rows={3}
                  required
                  value={proposalDecisionReason}
                  onChange={(e) => setProposalDecisionReason(e.target.value)}
                  placeholder={
                    proposalDecisionModal.action === 'reject'
                      ? 'Provide a clear reason for declining this proposal...'
                      : 'Specify what details or qualifications you need the worker to clarify...'
                  }
                  className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                />
              </div>
              <div className="flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setProposalDecisionModal(null)}
                  className="px-4 py-2 bg-white border border-[#dce5f0] text-[#42556f] rounded-[9px] text-[13px] font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction || !proposalDecisionReason.trim()}
                  className="px-4 py-2 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer"
                >
                  {proposalDecisionModal.action === 'reject' ? 'Confirm Rejection' : 'Send Clarification Request'}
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
              <button
                type="button"
                onClick={() => setDisputeAssignment(null)}
                className="p-1.5 text-[#5b6d85] hover:text-[#172b46] cursor-pointer"
              >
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

      {/* Printable Transaction Receipt Modal */}
      {receiptTx ? (
        <div className="fixed inset-0 z-50 bg-[#0b203d]/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-[#dce5f0] rounded-[14px] p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[#e1e8f2] pb-3">
              <div>
                <p className="text-[12px] font-semibold text-[#1265c8]">SWAS TASKS Official Receipt</p>
                <h3 className="swas-heading-card mt-0.5">{receiptTx.transactionId}</h3>
              </div>
              <button
                type="button"
                onClick={() => setReceiptTx(null)}
                className="p-1.5 text-[#5b6d85] hover:text-[#172b46] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2 text-[13px]">
              <div className="flex justify-between">
                <span className="text-[#5b6d85]">Account Holder</span>
                <span className="font-semibold text-[#172b46]">{displayName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5b6d85]">Transaction Type</span>
                <span className="font-semibold capitalize">{formatTxType(receiptTx.type)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5b6d85]">Amount</span>
                <span className="font-mono font-bold text-[#102b50]">{formatKes(receiptTx.amountKes)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5b6d85]">Status</span>
                <span className="font-semibold capitalize">{receiptTx.status}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5b6d85]">Reference</span>
                <span className="font-mono">{receiptTx.providerRef || receiptTx.transactionId}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#5b6d85]">Recorded At</span>
                <span>{formatDateTime(receiptTx.createdAt)}</span>
              </div>
            </div>
            <div className="pt-3 border-t border-[#e1e8f2] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="px-3.5 py-2 bg-[#e9f2ff] text-[#1265c8] rounded-[9px] text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print Receipt</span>
              </button>
              <button
                type="button"
                onClick={() => setReceiptTx(null)}
                className="px-4 py-2 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {resubmitTarget ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!resubmitMessage.trim()) return;
              setResubmitBusy(true);
              setFeedback(null);
              try {
                await resubmitClientTaskBid(resubmitTarget.taskId, {
                  title: resubmitTitle.trim() || undefined,
                  description: resubmitDesc.trim() || undefined,
                  budgetKes: resubmitBudget ? Math.round(Number(resubmitBudget)) : undefined,
                  deadline: resubmitDeadline || undefined,
                  responseMessage: resubmitMessage.trim(),
                });
                setFeedback({
                  type: 'ok',
                  text: `Bid "${resubmitTitle.trim() || resubmitTarget.title}" updated and resubmitted for admin review.`,
                });
                setResubmitTarget(null);
              } catch (err) {
                setFeedback({
                  type: 'err',
                  text: err instanceof Error ? err.message : 'Failed to resubmit bid.',
                });
              } finally {
                setResubmitBusy(false);
              }
            }}
            className="bg-white border border-[#dce5f0] rounded-[13px] w-full max-w-lg p-6 space-y-4 shadow-xl"
          >
            <div>
              <h3 className="swas-heading-section text-[#172b46]">Update &amp; Resubmit Bid</h3>
              {resubmitTarget.infoRequestMessage ? (
                <p className="mt-2 rounded-[9px] bg-amber-50 border border-amber-200 px-3 py-2 text-[12px] text-[#8a5a00]">
                  <strong>Admin note:</strong> {resubmitTarget.infoRequestMessage}
                </p>
              ) : null}
            </div>
            <div>
              <label className="block text-[12px] font-semibold text-[#172b46] mb-1">Bid / Task Title</label>
              <input
                type="text"
                required
                value={resubmitTitle}
                onChange={(e) => setResubmitTitle(e.target.value)}
                className="w-full px-3 py-2 text-[13px] border border-[#dce5f0] rounded-[9px]"
              />
            </div>
            <div>
              <label className="block text-[12px] font-semibold text-[#172b46] mb-1">Updated Description</label>
              <textarea
                rows={4}
                required
                value={resubmitDesc}
                onChange={(e) => setResubmitDesc(e.target.value)}
                className="w-full px-3 py-2 text-[13px] border border-[#dce5f0] rounded-[9px]"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[12px] font-semibold text-[#172b46] mb-1">Budget (KES)</label>
                <input
                  type="number"
                  min={50}
                  required
                  value={resubmitBudget}
                  onChange={(e) => setResubmitBudget(e.target.value)}
                  className="w-full px-3 py-2 text-[13px] border border-[#dce5f0] rounded-[9px] font-mono"
                />
              </div>
              <div>
                <label className="block text-[12px] font-semibold text-[#172b46] mb-1">Deadline</label>
                <input
                  type="date"
                  value={resubmitDeadline}
                  onChange={(e) => setResubmitDeadline(e.target.value)}
                  className="w-full px-3 py-2 text-[13px] border border-[#dce5f0] rounded-[9px]"
                />
              </div>
            </div>
            <div>
              <label className="block text-[12px] font-semibold text-[#172b46] mb-1">
                Response to Admin (Required)
              </label>
              <textarea
                rows={3}
                required
                minLength={3}
                value={resubmitMessage}
                onChange={(e) => setResubmitMessage(e.target.value)}
                placeholder="Summarize the clarifications or updates you made..."
                className="w-full px-3 py-2 text-[13px] border border-[#dce5f0] rounded-[9px]"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-[#e1e8f2]">
              <button
                type="button"
                disabled={resubmitBusy}
                onClick={() => setResubmitTarget(null)}
                className="px-4 py-2 text-[12px] font-semibold text-[#172b46] bg-[#f3f6fa] rounded-[9px] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={resubmitBusy || !resubmitMessage.trim()}
                className="px-4 py-2 text-[12px] font-semibold text-white bg-[#1265c8] hover:bg-[#102b50] rounded-[9px] disabled:opacity-60 cursor-pointer"
              >
                {resubmitBusy ? 'Resubmitting...' : 'Resubmit for Review'}
              </button>
            </div>
          </form>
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
        category="Client Workspace"
        fallbackPath="/client/support"
        onNavigate={onNavigate}
      />
    </div>
  );
}
