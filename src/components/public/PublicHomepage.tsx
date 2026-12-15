import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Briefcase,
  Check,
  Copy,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { buildPublicTaskUrl } from '../../config/platformIdentity';
import { useAuth } from '../../context/AuthContext';
import { fetchJsonWithRetry } from '../../lib/network';
import { buildLoginWithNextUrl } from '../../lib/universalLinks';
import { WhatsAppSupportWidget } from '../common/WhatsAppSupportWidget';
import { PublicFooter } from './PublicFooter';
import { PublicHeader, type PublicRouteKey } from './PublicHeader';

const PolicyLibraryPage = lazy(() =>
  import('./PolicyModalsAndLibrary').then((m) => ({
    default: m.PolicyLibraryPage,
  }))
);

export interface PublicTaskItem {
  taskId: string;
  title: string;
  description: string;
  category: string;
  skills: string[];
  budgetKes: number;
  status: string;
  deadline?: string;
  expectedCompletionPeriod?: string;
  requiredQualifications?: string | string[];
  expectedDeliveryFormat?: string;
  referenceAttachments?: Array<{ fileName?: string; name?: string }>;
  proposalCount?: number;
  universalLinkCode?: string;
  clientId?: string;
  createdByUid?: string;
  clientName: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicConfigData {
  settings: {
    platformName?: string;
    tagline?: string;
    officialEmail?: string;
    logoUrl?: string;
    maintenanceMode?: boolean;
    registrationOpen?: boolean;
    registrationClosedMessage?: string;
    allowWorkerRegistration?: boolean;
    allowClientRegistration?: boolean;
    platformFeePercent?: number;
    minWithdrawalKes?: number;
  };
  registrationPortal?: {
    open?: boolean;
    registrationOpen?: boolean;
    allowWorkerRegistration?: boolean;
    allowClientRegistration?: boolean;
    closedMessage?: string;
  };
  emailIdentity?: {
    platformName?: string;
    officialEmail?: string;
    senderDisplayName?: string;
    replyToEmail?: string;
  };
}

const CORE_CATEGORIES = [
  'Data & Research',
  'Content & Copywriting',
  'Design & Media',
  'QA & Testing',
  'Field & Errands',
  'Web & Technical',
] as const;

const CATEGORY_DESCRIPTIONS: Record<string, string> = {
  'Data & Research':
    'Lead enrichment, spreadsheet cleanup, market surveys, and catalog verification.',
  'Content & Copywriting':
    'Product descriptions, social captions, newsletter drafts, and proofread copy.',
  'Design & Media':
    'Social banners, presentation layouts, image cropping, and brand templates.',
  'QA & Testing':
    'Mobile and web usability checks, bug reproduction logs, and checkout audits.',
  'Field & Errands':
    'Local store audits, shelf photo verification, and regional courier handoffs.',
  'Web & Technical':
    'Landing page updates, CMS publishing, DNS checks, and script automation.',
};

const HOW_IT_WORKS_STEPS = [
  {
    num: '01',
    title: 'Client Publishes Brief',
    desc: 'Define task scope, required skills, KES budget, deadline, and visibility in the Client Workspace.',
  },
  {
    num: '02',
    title: 'Workers Submit Bids',
    desc: 'Workers review requirements, propose a KES rate and delivery timeline, and submit an original proposal.',
  },
  {
    num: '03',
    title: 'Assignment & Revisions',
    desc: 'Accepted bids become active assignments with deliverable submission, direct messaging, and revision cycles.',
  },
  {
    num: '04',
    title: 'Approval & KES Ledger',
    desc: 'Client approval transitions the assignment to completed and logs the pending KES settlement record.',
  },
];

function formatKes(amount: number): string {
  return `KES ${Number(amount || 0).toLocaleString('en-KE')}`;
}

interface ImageWithFallbackProps {
  src: string;
  alt: string;
  className?: string;
  fallbackLabel?: string;
  loading?: 'lazy' | 'eager';
  fetchPriority?: 'high' | 'low' | 'auto';
}

const ImageWithFallback: React.FC<ImageWithFallbackProps> = ({
  src,
  alt,
  className = '',
  fallbackLabel = 'SWAS TASKS',
  loading = 'eager',
  fetchPriority = 'auto',
}) => {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-gradient-to-br from-[#eaf3ff] to-[#dce8f8] text-[#102d55] border border-[#e4eaf1] p-6 ${className}`}
        role="img"
        aria-label={alt}
      >
        <Briefcase className="w-8 h-8 text-[#1769d2] mb-2" strokeWidth={1.75} />
        <span className="text-xs font-semibold tracking-tight text-[#102d55]">
          {fallbackLabel}
        </span>
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      loading={loading}
      decoding="async"
      fetchPriority={fetchPriority}
      onError={() => setFailed(true)}
      className={className}
    />
  );
};

interface PublicHomepageProps {
  route: PublicRouteKey;
  policySlug?: string | null;
  initialTaskId?: string | null;
  onNavigate: (path: string) => void;
}

export const PublicHomepage: React.FC<PublicHomepageProps> = ({
  route,
  policySlug = null,
  initialTaskId = null,
  onNavigate,
}) => {
  const { firebaseUser, resolvedRole, userProfile } = useAuth();
  const [tasks, setTasks] = useState<PublicTaskItem[]>([]);
  const [tasksLoading, setTasksLoading] = useState(true);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [publicConfig, setPublicConfig] = useState<PublicConfigData | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [minBudget, setMinBudget] = useState('');
  const [maxBudget, setMaxBudget] = useState('');
  const [skillsFilter, setSkillsFilter] = useState('');
  const [deadlineBefore, setDeadlineBefore] = useState('');
  const [sortBy, setSortBy] = useState<'newest' | 'budget_desc' | 'budget_asc' | 'deadline_asc'>('newest');
  const [selectedTask, setSelectedTask] = useState<PublicTaskItem | null>(null);
  const [copiedTaskLink, setCopiedTaskLink] = useState(false);

  const loadMarketplaceData = useCallback(async () => {
    setTasksLoading(true);
    setTasksError(null);
    try {
      const [tasksRes, cfgRes] = await Promise.all([
        fetchJsonWithRetry<{ tasks?: PublicTaskItem[] }>('/api/v1/public/tasks', {
          timeoutMs: 9000,
          retries: 2,
        }),
        fetchJsonWithRetry<PublicConfigData>('/api/v1/config/public', {
          timeoutMs: 9000,
          retries: 1,
        }).catch(() => null),
      ]);
      setTasks(Array.isArray(tasksRes.tasks) ? tasksRes.tasks : []);
      if (cfgRes) setPublicConfig(cfgRes);
    } catch (err) {
      setTasks([]);
      setTasksError(
        err instanceof Error
          ? err.message
          : 'Unable to load published marketplace tasks right now.'
      );
    } finally {
      setTasksLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMarketplaceData();
  }, [loadMarketplaceData]);

  useEffect(() => {
    if (!initialTaskId) return;
    const match = tasks.find((item) => item.taskId === initialTaskId);
    if (match) {
      setSelectedTask(match);
      return;
    }
    let active = true;
    fetchJsonWithRetry<{ task?: PublicTaskItem }>(
      `/api/v1/public/tasks/${encodeURIComponent(initialTaskId)}`,
      { timeoutMs: 7000, retries: 1 }
    )
      .then((res) => {
        if (active && res?.task) {
          setSelectedTask(res.task);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [initialTaskId, tasks]);

  useEffect(() => {
    if (!selectedTask) return;
    setCopiedTaskLink(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedTask(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedTask]);

  const siteName =
    (publicConfig?.settings?.platformName || 'SWAS TASKS').trim() || 'SWAS TASKS';
  const tagline = (publicConfig?.settings?.tagline || '').trim();
  const officialEmail =
    (
      publicConfig?.settings?.officialEmail ||
      publicConfig?.emailIdentity?.officialEmail ||
      'sswastasksorg@gmail.com'
    ).trim() || 'sswastasksorg@gmail.com';
  const senderDisplayName =
    (publicConfig?.emailIdentity?.senderDisplayName || siteName).trim() || siteName;
  const replyToEmail =
    (publicConfig?.emailIdentity?.replyToEmail || officialEmail).trim() || officialEmail;
  const maintenanceMode = publicConfig?.settings?.maintenanceMode === true;
  const registrationClosed =
    publicConfig?.registrationPortal?.registrationOpen === false ||
    publicConfig?.settings?.registrationOpen === false;
  const registrationClosedNotice =
    (
      publicConfig?.registrationPortal?.closedMessage ||
      publicConfig?.settings?.registrationClosedMessage ||
      ''
    ).trim() ||
    'New public registrations are currently closed. Existing clients, workers, and staff can still sign in.';

  const isSignedIn = Boolean(firebaseUser);
  const workspacePath =
    resolvedRole === 'client'
      ? '/client/dashboard'
      : resolvedRole === 'worker'
      ? '/worker/dashboard'
      : resolvedRole === 'super_admin'
      ? '/control-centre'
      : resolvedRole === 'staff'
      ? '/login'
      : '/login';

  const latestTasks = useMemo(() => tasks.slice(0, 3), [tasks]);

  const filteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const minB = minBudget.trim() ? Number(minBudget) : null;
    const maxB = maxBudget.trim() ? Number(maxBudget) : null;
    const skillTerms = skillsFilter
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    const matched = tasks.filter((task) => {
      const catMatch =
        selectedCategory === 'All' ||
        task.category.toLowerCase() === selectedCategory.toLowerCase();
      const searchMatch =
        !q ||
        task.title.toLowerCase().includes(q) ||
        task.description.toLowerCase().includes(q) ||
        task.clientName.toLowerCase().includes(q) ||
        task.skills.some((s) => s.toLowerCase().includes(q));
      const minMatch = minB === null || !Number.isFinite(minB) || task.budgetKes >= minB;
      const maxMatch = maxB === null || !Number.isFinite(maxB) || task.budgetKes <= maxB;
      const skillMatch =
        skillTerms.length === 0 ||
        skillTerms.some((term) =>
          task.skills.some((s) => s.toLowerCase().includes(term)) ||
          task.title.toLowerCase().includes(term) ||
          task.description.toLowerCase().includes(term)
        );
      const deadlineMatch =
        !deadlineBefore ||
        (Boolean(task.deadline) && String(task.deadline).slice(0, 10) <= deadlineBefore);
      return catMatch && searchMatch && minMatch && maxMatch && skillMatch && deadlineMatch;
    });

    if (sortBy === 'budget_desc') {
      return [...matched].sort((a, b) => b.budgetKes - a.budgetKes);
    }
    if (sortBy === 'budget_asc') {
      return [...matched].sort((a, b) => a.budgetKes - b.budgetKes);
    }
    if (sortBy === 'deadline_asc') {
      return [...matched].sort((a, b) => {
        if (!a.deadline && !b.deadline) return 0;
        if (!a.deadline) return 1;
        if (!b.deadline) return -1;
        return String(a.deadline).localeCompare(String(b.deadline));
      });
    }
    return matched;
  }, [tasks, selectedCategory, searchQuery, minBudget, maxBudget, skillsFilter, deadlineBefore, sortBy]);

  const handleLinkClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    path: string,
    after?: () => void
  ) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    if (after) after();
    onNavigate(path);
  };

  const primaryTaskHref = !isSignedIn
    ? '/tasks'
    : resolvedRole === 'client'
    ? '/client/post-task'
    : resolvedRole === 'worker'
    ? '/worker/tasks'
    : workspacePath;

  const secondaryAuthHref = isSignedIn
    ? workspacePath
    : registrationClosed
    ? '/login'
    : '/register';

  const openPolicySlug = (slug: string | null) => {
    if (!slug) {
      onNavigate('/policies');
      return;
    }
    onNavigate(`/policies/${encodeURIComponent(slug)}`);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F3F6FA] text-[#172B46]">
      <PublicHeader
        currentRoute={route}
        isAuthenticated={isSignedIn}
        siteName={siteName}
        logoUrl={publicConfig?.settings?.logoUrl}
        onNavigate={(path) => {
          if (isSignedIn && path === '/login') {
            onNavigate(workspacePath);
          } else {
            onNavigate(path);
          }
        }}
      />

      {maintenanceMode ? (
        <div className="bg-[#fff8e6] border-b border-[#f0d590] px-4 sm:px-5 py-2.5 text-[13px] text-[#8a5d00]">
          <div className="max-w-[1160px] mx-auto flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              SWAS TASKS is currently undergoing scheduled maintenance. Public task browsing remains
              visible while new registrations are temporarily paused.
            </span>
          </div>
        </div>
      ) : registrationClosed ? (
        <div className="bg-[#fff8e6] border-b border-[#f0d590] px-4 sm:px-5 py-2.5 text-[13px] text-[#8a5d00]">
          <div className="max-w-[1160px] mx-auto flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{registrationClosedNotice}</span>
            </div>
            {!isSignedIn ? (
              <a
                href="/login"
                onClick={(e) => handleLinkClick(e, '/login')}
                className="font-semibold text-[#1265c8] hover:underline cursor-pointer"
              >
                Sign In &rarr;
              </a>
            ) : null}
          </div>
        </div>
      ) : null}

      <main id="main-content" className="flex-1">
        {route === 'home' ? (
          <div className="max-w-[1160px] mx-auto px-4 sm:px-5 pt-6 sm:pt-8 space-y-12 sm:space-y-14">
            {/* 1. Hero Section */}
            <section className="swas-hero relative overflow-hidden rounded-[18px] p-6 sm:p-8 md:p-12 grid grid-cols-1 lg:grid-cols-12 gap-7 sm:gap-8 items-stretch text-white">
              <div className="relative z-10 lg:col-span-7 flex flex-col justify-center">
                <p className="text-[12px] font-medium text-[#dce7f5] tracking-wide mb-3">
                  {tagline || 'Two-Sided Task Marketplace · Settled in Kenyan Shillings (KES)'}
                </p>
                <h1
                  className="font-display text-[26px] sm:text-[30px] md:text-[38px] font-bold text-white leading-[1.15] tracking-tight max-w-2xl"
                  style={{ textWrap: 'balance' }}
                >
                  Hire reliable talent. Bid on real tasks. Deliver in KES.
                </h1>
                <p className="mt-4 text-[14px] text-[#dce7f5] max-w-xl leading-relaxed">
                  {siteName} pairs independent workers and project clients in dedicated
                  role-tailored workspaces—from task bidding and assignment tracking to real-time
                  messaging and verified ledger history.
                </p>

                <div className="mt-7 flex flex-wrap items-center gap-3">
                  <a
                    href={primaryTaskHref}
                    onClick={(e) => handleLinkClick(e, primaryTaskHref)}
                    className="min-h-[44px] px-5 py-3 bg-white text-[#172b46] swas-btn-text rounded-[9px] hover:bg-[#e9f2ff] transition inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
                  >
                    {isSignedIn
                      ? resolvedRole === 'client'
                        ? 'Post a Client Task'
                        : resolvedRole === 'worker'
                        ? 'Open Worker Marketplace'
                        : 'Open Workspace'
                      : 'Browse Open Tasks'}
                    <ArrowRight className="w-4 h-4 text-[#1265c8]" />
                  </a>

                  <a
                    href={secondaryAuthHref}
                    onClick={(e) => handleLinkClick(e, secondaryAuthHref)}
                    className="min-h-[44px] px-5 py-3 bg-white/12 border border-white/25 text-white swas-btn-text rounded-[9px] hover:bg-white/20 transition inline-flex items-center justify-center whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {isSignedIn
                      ? 'Enter Workspace'
                      : registrationClosed
                      ? 'Sign In'
                      : 'Create Account'}
                  </a>
                </div>
              </div>

              <div className="relative z-10 lg:col-span-5 bg-white/10 border border-white/22 backdrop-blur-md rounded-2xl p-2.5 sm:p-3 flex items-stretch min-h-[220px] sm:min-h-[260px] lg:min-h-[340px]">
                <ImageWithFallback
                  src="/assets/images/hero_marketplace_workspace_1795470718131.jpg"
                  alt="Professionals collaborating on task deliverables at a bright studio desk"
                  fetchPriority="high"
                  className="w-full h-full object-cover rounded-xl"
                />
              </div>
            </section>

            {/* 2. Marketplace Categories Section */}
            <section>
              <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6">
                <div>
                  <h2 className="swas-heading-page">Marketplace Categories</h2>
                  <p className="mt-1 swas-desc">
                    Explore active tasks across core business and technical disciplines.
                  </p>
                </div>
                <a
                  href="/tasks"
                  onClick={(e) => handleLinkClick(e, '/tasks')}
                  className="text-[14px] font-semibold swas-link hover:underline self-start md:self-auto whitespace-nowrap shrink-0 cursor-pointer"
                >
                  View all open tasks
                </a>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {CORE_CATEGORIES.map((category, idx) => {
                  const count = tasks.filter(
                    (t) => t.category.toLowerCase() === category.toLowerCase()
                  ).length;
                  return (
                    <a
                      key={category}
                      href="/tasks"
                      onClick={(e) =>
                        handleLinkClick(e, '/tasks', () => setSelectedCategory(category))
                      }
                      className="block text-left swas-card-hover rounded-[13px] p-5 sm:p-6 cursor-pointer group"
                    >
                      <div className="flex items-baseline justify-between gap-2 mb-2">
                        <span className="text-[12px] font-semibold text-[#1265c8] tabular-nums">
                          0{idx + 1}.
                        </span>
                        <span className="swas-meta tabular-nums">
                          {count} {count === 1 ? 'task' : 'tasks'}
                        </span>
                      </div>
                      <h3 className="swas-heading-section group-hover:text-[#1265c8] transition-colors">
                        {category}
                      </h3>
                      <p className="mt-2 swas-body">{CATEGORY_DESCRIPTIONS[category]}</p>
                    </a>
                  );
                })}
              </div>
            </section>

            {/* 3. How It Works Section */}
            <section>
              <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6">
                <div>
                  <h2 className="swas-heading-page">How SWAS TASKS Works</h2>
                  <p className="mt-1 swas-desc">
                    A four-stage workflow from task publication to verified completion.
                  </p>
                </div>
                <a
                  href="/how-it-works"
                  onClick={(e) => handleLinkClick(e, '/how-it-works')}
                  className="text-[14px] font-semibold swas-link hover:underline self-start md:self-auto whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Full workflow overview
                </a>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                {HOW_IT_WORKS_STEPS.map((step) => (
                  <div key={step.num} className="swas-card rounded-[13px] p-5 sm:p-6">
                    <span className="swas-stat text-[#2877d5]">{step.num}</span>
                    <h3 className="mt-3 swas-heading-section">{step.title}</h3>
                    <p className="mt-2 swas-body">{step.desc}</p>
                  </div>
                ))}
              </div>
            </section>

            {/* 4. Client & Worker Introduction Cards */}
            <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="swas-card rounded-[13px] overflow-hidden flex flex-col">
                <div className="h-52 bg-[#e9f2ff]">
                  <ImageWithFallback
                    src="/assets/images/feature_client_brief_1795470718562.jpg"
                    alt="Structured task brief and project schedule on a stone desk"
                    loading="lazy"
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="p-6 sm:p-7 flex-1 flex flex-col justify-between">
                  <div>
                    <p className="text-[12px] font-medium text-[#1265c8] mb-1.5">
                      Client Workspace
                    </p>
                    <h3 className="swas-heading-section">
                      Post briefs, evaluate bids, and manage projects
                    </h3>
                    <p className="mt-2 swas-body">
                      Publish tasks with budgets and skills, review worker proposals, accept the
                      right fit into an active assignment, request revisions, and approve final
                      delivery.
                    </p>
                  </div>
                  <div className="mt-6">
                    <a
                      href={
                        isSignedIn
                          ? workspacePath
                          : registrationClosed
                          ? '/login'
                          : '/register?role=client'
                      }
                      onClick={(e) =>
                        handleLinkClick(
                          e,
                          isSignedIn
                            ? workspacePath
                            : registrationClosed
                            ? '/login'
                            : '/register?role=client'
                        )
                      }
                      className="inline-flex items-center justify-center min-h-[44px] px-4 py-2 swas-btn-text text-[#1265c8] hover:text-[#0d4fa5] bg-[#e9f2ff] rounded-[9px] hover:bg-[#dcebff] transition whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {registrationClosed && !isSignedIn ? 'Sign In as Client' : 'Start as a Client'}
                    </a>
                  </div>
                </div>
              </div>

              <div className="swas-card rounded-[13px] overflow-hidden flex flex-col">
                <div className="h-52 bg-[#e9f2ff]">
                  <ImageWithFallback
                    src="/assets/images/feature_worker_delivery_1795470718506.jpg"
                    alt="Focused specialist completing a digital deliverable on a laptop"
                    loading="lazy"
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="p-6 sm:p-7 flex-1 flex flex-col justify-between">
                  <div>
                    <p className="text-[12px] font-medium text-[#1265c8] mb-1.5">
                      Worker Workspace
                    </p>
                    <h3 className="swas-heading-section">
                      Bid competitively, deliver work, track KES earnings
                    </h3>
                    <p className="mt-2 swas-body">
                      Save promising tasks, submit custom KES proposals with timelines, track
                      accepted assignments, message clients in real time, and monitor verified
                      wallet records.
                    </p>
                  </div>
                  <div className="mt-6">
                    <a
                      href={
                        isSignedIn
                          ? workspacePath
                          : registrationClosed
                          ? '/login'
                          : '/register?role=worker'
                      }
                      onClick={(e) =>
                        handleLinkClick(
                          e,
                          isSignedIn
                            ? workspacePath
                            : registrationClosed
                            ? '/login'
                            : '/register?role=worker'
                        )
                      }
                      className="inline-flex items-center justify-center min-h-[44px] px-4 py-2 swas-btn-text text-[#1265c8] hover:text-[#0d4fa5] bg-[#e9f2ff] rounded-[9px] hover:bg-[#dcebff] transition whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {registrationClosed && !isSignedIn ? 'Sign In as Worker' : 'Start as a Worker'}
                    </a>
                  </div>
                </div>
              </div>
            </section>

            {/* 5. Latest Open Tasks Section (Live Backend Data Only) */}
            <section>
              <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6">
                <div>
                  <h2 className="swas-heading-page">Latest Open Tasks</h2>
                  <p className="mt-1 swas-desc">
                    Live published briefs available in the SWAS TASKS marketplace.
                  </p>
                </div>
                <a
                  href="/tasks"
                  onClick={(e) => handleLinkClick(e, '/tasks')}
                  className="text-[14px] font-semibold swas-link hover:underline self-start md:self-auto whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Browse all open tasks
                </a>
              </div>

              {tasksLoading ? (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="swas-card rounded-[13px] p-6 h-48 animate-pulse" />
                  ))}
                </div>
              ) : tasksError ? (
                <div className="swas-card rounded-[13px] p-8 text-center space-y-3 border-[#f1c7c7] bg-[#fff9f9]">
                  <h3 className="swas-heading-section text-[#172b46]">
                    Unable to load live open tasks
                  </h3>
                  <p className="swas-body max-w-lg mx-auto">{tasksError}</p>
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => void loadMarketplaceData()}
                      className="min-h-[44px] px-4 py-2 swas-btn-primary swas-btn-text rounded-[9px] inline-flex items-center gap-2 cursor-pointer"
                    >
                      <RefreshCw className="w-4 h-4" />
                      Retry Loading Tasks
                    </button>
                  </div>
                </div>
              ) : latestTasks.length === 0 ? (
                <div className="swas-card rounded-[13px] p-8 sm:p-10 text-center space-y-3">
                  <h3 className="swas-heading-section">No open tasks are published right now</h3>
                  <p className="swas-body max-w-lg mx-auto">
                    Published client tasks appear here immediately from the backend marketplace.
                    Register or sign in as a Client to post a new task brief.
                  </p>
                  <div className="pt-1">
                    <a
                      href={isSignedIn ? workspacePath : '/register?role=client'}
                      onClick={(e) =>
                        handleLinkClick(
                          e,
                          isSignedIn ? workspacePath : '/register?role=client'
                        )
                      }
                      className="inline-flex items-center justify-center min-h-[44px] px-4 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer"
                    >
                      {isSignedIn ? 'Open Workspace' : 'Post a Task as Client'}
                    </a>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                  {latestTasks.map((task) => (
                    <div
                      key={task.taskId}
                      className="swas-card-hover rounded-[13px] p-6 flex flex-col justify-between"
                    >
                      <div>
                        <p className="swas-meta mb-2">
                          {task.category}
                          {task.deadline ? ` · Due ${task.deadline}` : ''}
                        </p>
                        <h3 className="swas-heading-card text-[#172b46]">{task.title}</h3>
                        <p className="mt-2 swas-body line-clamp-3">{task.description}</p>
                        {task.skills.length > 0 ? (
                          <p className="mt-3 swas-desc">Skills: {task.skills.join(' · ')}</p>
                        ) : null}
                      </div>

                      <div className="mt-5 pt-4 border-t border-[#e1e8f2] flex items-center justify-between gap-3">
                        <span className="text-[16px] font-bold text-[#172b46] tabular-nums">
                          {formatKes(task.budgetKes)}
                        </span>
                        <button
                          type="button"
                          onClick={() => setSelectedTask(task)}
                          className="min-h-[40px] px-3.5 py-2 swas-btn-text swas-btn-primary rounded-[9px] whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          View &amp; Bid
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        ) : null}

        {route === 'about' ? (
          <div className="max-w-[1160px] mx-auto px-4 sm:px-5 pt-8 sm:pt-10 space-y-10">
            <div className="max-w-2xl">
              <h1 className="swas-heading-main">About {siteName}</h1>
              <p className="mt-3 swas-body leading-relaxed">
                {siteName} is a structured two-sided task marketplace connecting clients with
                independent workers for transparent bidding, deliverable review, and Kenyan
                Shilling (KES) financial governance.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <div className="swas-card rounded-[13px] p-6">
                <span className="text-[12px] font-semibold text-[#1265c8]">01.</span>
                <h2 className="mt-2 swas-heading-section">Verified Role Separation</h2>
                <p className="mt-2 swas-body">
                  Clients and Workers operate inside dedicated, role-isolated workspaces governed by
                  backend security rules and verified account access.
                </p>
              </div>
              <div className="swas-card rounded-[13px] p-6">
                <span className="text-[12px] font-semibold text-[#1265c8]">02.</span>
                <h2 className="mt-2 swas-heading-section">Transparent Assignment Lifecycle</h2>
                <p className="mt-2 swas-body">
                  Every accepted bid creates a traceable assignment with direct messaging, work
                  submissions, revision cycles, and dispute tracking between client and worker.
                </p>
              </div>
              <div className="swas-card rounded-[13px] p-6">
                <span className="text-[12px] font-semibold text-[#1265c8]">03.</span>
                <h2 className="mt-2 swas-heading-section">Honest Financial Records</h2>
                <p className="mt-2 swas-body">
                  Approved deliverables record pending KES ledger entries until confirmed by
                  backend payment-provider settlement.
                </p>
              </div>
            </div>

            <a
              href="/tasks"
              onClick={(e) => handleLinkClick(e, '/tasks')}
              className="inline-flex items-center justify-center min-h-[44px] px-5 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer"
            >
              Explore Open Tasks
            </a>
          </div>
        ) : null}

        {route === 'how' ? (
          <div className="max-w-[1160px] mx-auto px-4 sm:px-5 pt-8 sm:pt-10 space-y-10">
            <div className="max-w-2xl">
              <h1 className="swas-heading-main">How SWAS TASKS Works</h1>
              <p className="mt-3 swas-body">
                A four-stage workflow from task publication to verified completion.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {HOW_IT_WORKS_STEPS.map((step) => (
                <div key={step.num} className="swas-card rounded-[13px] p-6">
                  <span className="swas-stat text-[#2877d5]">{step.num}</span>
                  <h2 className="mt-3 swas-heading-section">{step.title}</h2>
                  <p className="mt-2 swas-body">{step.desc}</p>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap gap-3">
              <a
                href="/tasks"
                onClick={(e) => handleLinkClick(e, '/tasks')}
                className="inline-flex items-center justify-center min-h-[44px] px-5 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer"
              >
                Browse Tasks
              </a>
              <a
                href={registrationClosed ? '/login' : '/register'}
                onClick={(e) =>
                  handleLinkClick(e, registrationClosed ? '/login' : '/register')
                }
                className="inline-flex items-center justify-center min-h-[44px] px-5 py-2.5 bg-white border border-[#dce5f0] text-[#172b46] swas-btn-text rounded-[9px] hover:bg-[#e9f2ff] cursor-pointer"
              >
                {registrationClosed ? 'Sign In to Existing Account' : 'Create Account'}
              </a>
            </div>
          </div>
        ) : null}

        {route === 'tasks' ? (
          <div className="max-w-[1160px] mx-auto px-4 sm:px-5 pt-8 sm:pt-10 space-y-6">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div>
                <h1 className="swas-heading-main">Browse Open Tasks</h1>
                <p className="mt-1 swas-desc">
                  Inspect live client briefs and sign in as a Worker to submit bids.
                </p>
              </div>
              <a
                href={
                  isSignedIn
                    ? resolvedRole === 'client'
                      ? '/client/post-task'
                      : workspacePath
                    : registrationClosed
                    ? '/login'
                    : '/register'
                }
                onClick={(e) =>
                  handleLinkClick(
                    e,
                    isSignedIn
                      ? resolvedRole === 'client'
                        ? '/client/post-task'
                        : workspacePath
                      : registrationClosed
                      ? '/login'
                      : '/register'
                  )
                }
                className="inline-flex items-center justify-center min-h-[44px] px-4 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] whitespace-nowrap shrink-0 self-start md:self-auto cursor-pointer"
              >
                {isSignedIn
                  ? 'Go to Workspace'
                  : registrationClosed
                  ? 'Sign In to Bid or Post'
                  : 'Register to Bid or Post'}
              </a>
            </div>

            <div className="swas-card rounded-[13px] p-4 space-y-4">
              <div className="flex flex-col md:flex-row gap-3">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-[#75869d] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    aria-label="Search tasks by title, skills, or client"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search tasks by title, skills, or client..."
                    className="w-full pl-10 pr-4 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:border-[#1265c8]"
                  />
                </div>
                <select
                  aria-label="Sort tasks"
                  value={sortBy}
                  onChange={(e) =>
                    setSortBy(
                      e.target.value as 'newest' | 'budget_desc' | 'budget_asc' | 'deadline_asc'
                    )
                  }
                  className="px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:border-[#1265c8]"
                >
                  <option value="newest">Sort: Newest First</option>
                  <option value="budget_desc">Sort: Highest Budget</option>
                  <option value="budget_asc">Sort: Lowest Budget</option>
                  <option value="deadline_asc">Sort: Earliest Deadline</option>
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <input
                  type="number"
                  min={0}
                  aria-label="Minimum budget KES"
                  value={minBudget}
                  onChange={(e) => setMinBudget(e.target.value)}
                  placeholder="Min budget (KES)"
                  className="px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] text-[13px] focus:outline-none focus:border-[#1265c8]"
                />
                <input
                  type="number"
                  min={0}
                  aria-label="Maximum budget KES"
                  value={maxBudget}
                  onChange={(e) => setMaxBudget(e.target.value)}
                  placeholder="Max budget (KES)"
                  className="px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] text-[13px] focus:outline-none focus:border-[#1265c8]"
                />
                <input
                  type="text"
                  aria-label="Filter by skills"
                  value={skillsFilter}
                  onChange={(e) => setSkillsFilter(e.target.value)}
                  placeholder="Skills (e.g. Excel, React)"
                  className="px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] text-[13px] focus:outline-none focus:border-[#1265c8]"
                />
                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    aria-label="Deadline on or before"
                    value={deadlineBefore}
                    onChange={(e) => setDeadlineBefore(e.target.value)}
                    className="flex-1 min-w-0 px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] text-[13px] focus:outline-none focus:border-[#1265c8]"
                  />
                  {(searchQuery || minBudget || maxBudget || skillsFilter || deadlineBefore || selectedCategory !== 'All') && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedCategory('All');
                        setSearchQuery('');
                        setMinBudget('');
                        setMaxBudget('');
                        setSkillsFilter('');
                        setDeadlineBefore('');
                        setSortBy('newest');
                      }}
                      className="px-3 py-2 rounded-[9px] border border-[#d7e2ef] bg-white text-[12px] font-medium text-[#42556f] hover:bg-[#f3f6fa] whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {(['All', ...CORE_CATEGORIES] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setSelectedCategory(cat)}
                    className={`min-h-[38px] px-3 py-1.5 swas-btn-text rounded-lg transition whitespace-nowrap shrink-0 cursor-pointer ${
                      selectedCategory === cat
                        ? 'bg-[#1265c8] text-white'
                        : 'bg-[#f3f6fa] text-[#42556f] hover:bg-[#e9f2ff] hover:text-[#1265c8]'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            {tasksLoading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="swas-card rounded-[13px] p-6 h-52 animate-pulse" />
                ))}
              </div>
            ) : tasksError ? (
              <div className="swas-card rounded-[13px] p-10 text-center space-y-3 border-[#f1c7c7] bg-[#fff9f9]">
                <h2 className="swas-heading-section">Unable to reach the tasks feed</h2>
                <p className="swas-desc max-w-md mx-auto">{tasksError}</p>
                <button
                  type="button"
                  onClick={() => void loadMarketplaceData()}
                  className="min-h-[44px] px-4 py-2 swas-btn-primary swas-btn-text rounded-[9px] inline-flex items-center gap-2 cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                  Retry
                </button>
              </div>
            ) : filteredTasks.length === 0 ? (
              <div className="swas-card rounded-[13px] p-10 sm:p-12 text-center">
                <h2 className="swas-heading-section">No open tasks match your filters</h2>
                <p className="mt-2 swas-desc max-w-md mx-auto">
                  {tasks.length === 0
                    ? 'No client tasks have been published yet.'
                    : 'Try adjusting your search keywords or selecting All categories.'}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {filteredTasks.map((task) => (
                  <div
                    key={task.taskId}
                    className="swas-card-hover rounded-[13px] p-6 flex flex-col justify-between"
                  >
                    <div>
                      <p className="swas-meta mb-2">
                        {task.category}
                        {task.deadline ? ` · Due ${task.deadline}` : ''}
                      </p>
                      <h2 className="swas-heading-card text-[#172b46]">{task.title}</h2>
                      <p className="mt-2 swas-body line-clamp-3">{task.description}</p>
                      {task.skills.length > 0 ? (
                        <p className="mt-3 swas-desc">Skills: {task.skills.join(' · ')}</p>
                      ) : null}
                    </div>
                    <div className="mt-5 pt-4 border-t border-[#e1e8f2] flex items-center justify-between gap-3">
                      <span className="text-[16px] font-bold text-[#172b46] tabular-nums">
                        {formatKes(task.budgetKes)}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedTask(task)}
                        className="min-h-[40px] px-3.5 py-2 swas-btn-text swas-btn-primary rounded-[9px] whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        View &amp; Bid
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {route === 'policies' ? (
          <Suspense
            fallback={
              <div className="max-w-[1160px] mx-auto px-5 py-16 text-center space-y-2.5">
                <div className="w-8 h-8 border-2 border-[#1265c8] border-t-transparent rounded-full animate-spin mx-auto" />
                <p className="text-sm text-[#5b6d85]">Loading Policy &amp; Governance Centre...</p>
              </div>
            }
          >
            <PolicyLibraryPage
              activeSlug={policySlug}
              onOpenPolicy={openPolicySlug}
            />
          </Suspense>
        ) : null}

        {route === 'contact' ? (
          <div className="max-w-2xl mx-auto px-4 sm:px-5 pt-8 sm:pt-10 space-y-5">
            <div className="swas-card rounded-[13px] p-6 sm:p-8 space-y-5">
              <div>
                <h1 className="swas-heading-page">{siteName} Customer Support</h1>
                <p className="mt-1.5 swas-body">
                  WhatsApp is our primary customer support channel for task queries, payouts,
                  onboarding assistance, and dispute guidance. Account verification, password resets,
                  and security notices are sent by email.
                </p>
              </div>

              <WhatsAppSupportWidget
                variant="inline"
                category="Public Support Desk"
                title="Chat with Support on WhatsApp"
                description="Reach our support specialists directly on WhatsApp for real-time help."
                showAgentRoster
                fallbackPath="/contact"
                onNavigate={onNavigate}
              />

              <div className="p-4 rounded-[10px] bg-[#f7faff] border border-[#dce5f0] space-y-1">
                <span className="block swas-desc font-semibold text-[#172b46]">
                  Account Verification &amp; Security Email
                </span>
                <p className="text-[13px] text-[#42556f]">
                  Registration verification links, password recovery, and security alerts come from{' '}
                  <span className="font-mono font-semibold text-[#1265c8] break-all">
                    {officialEmail}
                  </span>
                  .
                </p>
                <p className="swas-meta">
                  Sender Display Name: {senderDisplayName} &middot; Security Reply-To: {replyToEmail}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <a
                  href={
                    isSignedIn
                      ? resolvedRole === 'client'
                        ? '/client/support'
                        : resolvedRole === 'worker'
                        ? '/worker/support'
                        : workspacePath
                      : '/login'
                  }
                  onClick={(e) =>
                    handleLinkClick(
                      e,
                      isSignedIn
                        ? resolvedRole === 'client'
                          ? '/client/support'
                          : resolvedRole === 'worker'
                          ? '/worker/support'
                          : workspacePath
                        : '/login'
                    )
                  }
                  className="inline-flex items-center justify-center min-h-[44px] px-5 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer"
                >
                  {isSignedIn ? 'Open Workspace Support Desk' : 'Sign In to Open Support Ticket'}
                </a>
              </div>
            </div>
          </div>
        ) : null}
      </main>

      <PublicFooter
        siteName={siteName}
        tagline={tagline}
        officialEmail={officialEmail}
        onNavigate={onNavigate}
        onOpenPolicy={(slug) => openPolicySlug(slug || null)}
      />

      {/* Task Detail & Bid Redirect Modal */}
      {selectedTask ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0b203d]/65 p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="selected-task-title"
        >
          <div className="bg-white border border-[#dce5f0] rounded-[16px] shadow-[0_24px_64px_rgba(11,32,61,0.3)] max-w-xl w-full max-h-[88vh] flex flex-col overflow-hidden">
            <div className="px-5 sm:px-6 py-4 border-b border-[#dce5f0] bg-[#f8fbff] flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-[12px] font-medium text-[#1265c8]">{selectedTask.category}</p>
                <h2
                  id="selected-task-title"
                  className="mt-1 font-display text-[18px] sm:text-[20px] font-bold text-[#102b50]"
                >
                  {selectedTask.title}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTask(null)}
                aria-label="Close task preview"
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-[9px] border border-[#dce5f0] text-[#42556f] hover:bg-[#e9f2ff] hover:text-[#1265c8] cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 sm:p-6 overflow-y-auto space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-[10px] bg-[#f8fbff] border border-[#dce5f0]">
                <div>
                  <span className="block swas-meta">Published Budget</span>
                  <span className="text-[16px] font-bold text-[#172b46] tabular-nums">
                    {formatKes(selectedTask.budgetKes)}
                  </span>
                </div>
                <div>
                  <span className="block swas-meta">Client / Deadline</span>
                  <span className="text-[13px] font-semibold text-[#172b46]">
                    {selectedTask.clientName}
                    {selectedTask.deadline ? ` · ${selectedTask.deadline}` : ''}
                  </span>
                </div>
              </div>

              <div>
                <h3 className="text-[13px] font-semibold text-[#102b50] mb-1">
                  Task Brief &amp; Deliverables
                </h3>
                <p className="swas-body whitespace-pre-wrap">{selectedTask.description}</p>
              </div>

              {(selectedTask.expectedDeliveryFormat ||
                typeof selectedTask.proposalCount === 'number' ||
                (selectedTask.referenceAttachments?.length ?? 0) > 0) && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 p-3 rounded-[10px] bg-[#f8fbff] border border-[#dce5f0] text-[12px]">
                  {selectedTask.expectedDeliveryFormat && (
                    <div>
                      <span className="block swas-meta">Expected Format</span>
                      <span className="font-semibold text-[#172b46]">
                        {selectedTask.expectedDeliveryFormat}
                      </span>
                    </div>
                  )}
                  {typeof selectedTask.proposalCount === 'number' && (
                    <div>
                      <span className="block swas-meta">Submitted Proposals</span>
                      <span className="font-semibold text-[#172b46] tabular-nums">
                        {selectedTask.proposalCount}
                      </span>
                    </div>
                  )}
                  {(selectedTask.referenceAttachments?.length ?? 0) > 0 && (
                    <div>
                      <span className="block swas-meta">Reference Files</span>
                      <span className="font-semibold text-[#172b46] tabular-nums">
                        {selectedTask.referenceAttachments?.length} attached
                      </span>
                    </div>
                  )}
                </div>
              )}

              {selectedTask.skills.length > 0 ? (
                <div>
                  <h3 className="text-[13px] font-semibold text-[#102b50] mb-1.5">
                    Required Skills
                  </h3>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedTask.skills.map((skill) => (
                      <span
                        key={skill}
                        className="px-2.5 py-1 rounded-[7px] bg-[#e9f2ff] text-[#1265c8] text-[12px] font-medium"
                      >
                        {skill}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>

            <div className="px-5 sm:px-6 py-4 border-t border-[#dce5f0] bg-[#f8fbff] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedTask(null)}
                  className="min-h-[40px] px-4 py-2 rounded-[9px] border border-[#dce5f0] bg-white text-[13px] font-semibold text-[#42556f] hover:bg-[#f3f6fa] cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const url = buildPublicTaskUrl(
                      selectedTask.taskId,
                      typeof window !== 'undefined' ? window.location.origin : undefined
                    );
                    navigator.clipboard?.writeText(url).catch(() => undefined);
                    setCopiedTaskLink(true);
                    window.setTimeout(() => setCopiedTaskLink(false), 2000);
                  }}
                  className="min-h-[40px] px-3.5 py-2 rounded-[9px] border border-[#dce5f0] bg-white text-[13px] font-semibold text-[#1265c8] hover:bg-[#e9f2ff] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedTaskLink ? <Check className="w-4 h-4 text-[#15966b]" /> : <Copy className="w-4 h-4" />}
                  <span>{copiedTaskLink ? 'Task Link Copied' : 'Copy Task Link'}</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  const taskId = selectedTask.taskId;
                  const isOwnJob = Boolean(
                    firebaseUser?.uid &&
                      (selectedTask.clientId === firebaseUser.uid ||
                        selectedTask.createdByUid === firebaseUser.uid)
                  );
                  const canBidAsWorker =
                    resolvedRole === 'worker' || userProfile?.accountType === 'hybrid';
                  setSelectedTask(null);
                  if (isSignedIn && isOwnJob) {
                    onNavigate('/client/tasks');
                  } else if (isSignedIn && canBidAsWorker) {
                    onNavigate('/worker/tasks');
                  } else if (isSignedIn) {
                    onNavigate(workspacePath);
                  } else {
                    onNavigate(buildLoginWithNextUrl(`/tasks/${encodeURIComponent(taskId)}`));
                  }
                }}
                className="min-h-[40px] px-5 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer"
              >
                {isSignedIn &&
                firebaseUser?.uid &&
                (selectedTask.clientId === firebaseUser.uid ||
                  selectedTask.createdByUid === firebaseUser.uid)
                  ? 'Manage in Client Workplace'
                  : isSignedIn && (resolvedRole === 'worker' || userProfile?.accountType === 'hybrid')
                  ? 'Submit Bid in Worker Workspace'
                  : isSignedIn
                  ? 'Open Workspace'
                  : 'Sign In to Bid on This Task'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <WhatsAppSupportWidget
        variant="floating"
        category="Public Marketplace"
        fallbackPath="/contact"
        onNavigate={onNavigate}
      />
    </div>
  );
};
