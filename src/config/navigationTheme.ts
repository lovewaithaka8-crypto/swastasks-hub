import type { DepartmentId } from '../types/admin';
import type { WorkplaceTab } from '../components/departments/DepartmentWorkplacePanels';
import type { ClientTab } from '../components/marketplace/ClientDashboard';
import type { WorkerTab } from '../components/marketplace/WorkerDashboard';

export type NavColor =
  | 'sky'
  | 'purple'
  | 'emerald'
  | 'cyan'
  | 'orange'
  | 'pink'
  | 'amber'
  | 'red'
  | 'slate'
  | 'violet'
  | 'green';

export interface NavColorStyle {
  tile: string;
  tileActive: string;
  bar: string;
  cardActive: string;
}

export const NAV_COLOR_MAP: Record<NavColor, NavColorStyle> = {
  sky: {
    tile: 'text-sky-300 bg-sky-500/15 border-sky-400/30',
    tileActive: 'text-sky-100 bg-sky-500/30 border-sky-300/60 shadow-[0_0_10px_rgba(56,189,248,0.28)]',
    bar: 'bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.75)]',
    cardActive: 'bg-sky-500/18 text-sky-100 ring-1 ring-sky-400/40',
  },
  purple: {
    tile: 'text-purple-300 bg-purple-500/15 border-purple-400/30',
    tileActive: 'text-purple-100 bg-purple-500/30 border-purple-300/60 shadow-[0_0_10px_rgba(192,132,252,0.28)]',
    bar: 'bg-purple-400 shadow-[0_0_8px_rgba(192,132,252,0.75)]',
    cardActive: 'bg-purple-500/18 text-purple-100 ring-1 ring-purple-400/40',
  },
  emerald: {
    tile: 'text-emerald-300 bg-emerald-500/15 border-emerald-400/30',
    tileActive: 'text-emerald-100 bg-emerald-500/30 border-emerald-300/60 shadow-[0_0_10px_rgba(52,211,153,0.28)]',
    bar: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]',
    cardActive: 'bg-emerald-500/18 text-emerald-100 ring-1 ring-emerald-400/40',
  },
  cyan: {
    tile: 'text-cyan-300 bg-cyan-500/15 border-cyan-400/30',
    tileActive: 'text-cyan-100 bg-cyan-500/30 border-cyan-300/60 shadow-[0_0_10px_rgba(34,211,238,0.28)]',
    bar: 'bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.75)]',
    cardActive: 'bg-cyan-500/18 text-cyan-100 ring-1 ring-cyan-400/40',
  },
  orange: {
    tile: 'text-orange-300 bg-orange-500/15 border-orange-400/30',
    tileActive: 'text-orange-100 bg-orange-500/30 border-orange-300/60 shadow-[0_0_10px_rgba(251,146,60,0.28)]',
    bar: 'bg-orange-400 shadow-[0_0_8px_rgba(251,146,60,0.75)]',
    cardActive: 'bg-orange-500/18 text-orange-100 ring-1 ring-orange-400/40',
  },
  pink: {
    tile: 'text-pink-300 bg-pink-500/15 border-pink-400/30',
    tileActive: 'text-pink-100 bg-pink-500/30 border-pink-300/60 shadow-[0_0_10px_rgba(244,114,182,0.28)]',
    bar: 'bg-pink-400 shadow-[0_0_8px_rgba(244,114,182,0.75)]',
    cardActive: 'bg-pink-500/18 text-pink-100 ring-1 ring-pink-400/40',
  },
  amber: {
    tile: 'text-amber-300 bg-amber-500/15 border-amber-400/30',
    tileActive: 'text-amber-100 bg-amber-500/30 border-amber-300/60 shadow-[0_0_10px_rgba(251,191,36,0.28)]',
    bar: 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.75)]',
    cardActive: 'bg-amber-500/18 text-amber-100 ring-1 ring-amber-400/40',
  },
  red: {
    tile: 'text-red-300 bg-red-500/15 border-red-400/30',
    tileActive: 'text-red-100 bg-red-500/30 border-red-300/60 shadow-[0_0_10px_rgba(248,113,113,0.28)]',
    bar: 'bg-red-400 shadow-[0_0_8px_rgba(248,113,113,0.75)]',
    cardActive: 'bg-red-500/18 text-red-100 ring-1 ring-red-400/40',
  },
  slate: {
    tile: 'text-slate-300 bg-slate-500/20 border-slate-400/30',
    tileActive: 'text-white bg-slate-400/30 border-slate-300/60 shadow-[0_0_10px_rgba(148,163,184,0.25)]',
    bar: 'bg-slate-300 shadow-[0_0_8px_rgba(203,213,225,0.65)]',
    cardActive: 'bg-slate-500/25 text-white ring-1 ring-slate-300/40',
  },
  violet: {
    tile: 'text-violet-300 bg-violet-500/15 border-violet-400/30',
    tileActive: 'text-violet-100 bg-violet-500/30 border-violet-300/60 shadow-[0_0_10px_rgba(167,139,250,0.28)]',
    bar: 'bg-violet-400 shadow-[0_0_8px_rgba(167,139,250,0.75)]',
    cardActive: 'bg-violet-500/18 text-violet-100 ring-1 ring-violet-400/40',
  },
  green: {
    tile: 'text-green-300 bg-green-500/15 border-green-400/30',
    tileActive: 'text-green-100 bg-green-500/30 border-green-300/60 shadow-[0_0_10px_rgba(74,222,128,0.28)]',
    bar: 'bg-green-400 shadow-[0_0_8px_rgba(74,222,128,0.75)]',
    cardActive: 'bg-green-500/18 text-green-100 ring-1 ring-green-400/40',
  },
};

export const ADMIN_NAV_COLORS: Record<DepartmentId, NavColor> = {
  overview: 'purple',
  staff_management: 'purple',
  email_centre: 'sky',
  google_drive: 'cyan',
  user_management: 'sky',
  client_management: 'cyan',
  task_monitoring: 'sky',
  bids_assignments: 'amber',
  finance_control: 'emerald',
  api_management: 'violet',
  activity_logs: 'slate',
  platform_settings: 'slate',
  support_announcements: 'amber',
  system_health: 'red',
};

export const WORKPLACE_TAB_COLORS: Record<WorkplaceTab, NavColor> = {
  operations: 'emerald',
  email: 'sky',
  drive: 'cyan',
  invitations: 'emerald',
  pending_queue: 'green',
  notifications: 'amber',
  communication: 'pink',
  activity_history: 'slate',
  account_security: 'violet',
  help: 'orange',
};

export const CLIENT_NAV_COLORS: Record<ClientTab, NavColor> = {
  overview: 'purple',
  activate: 'emerald',
  jobs: 'cyan',
  my_bids: 'amber',
  approved_tasks: 'emerald',
  active_tasks: 'sky',
  my_submissions: 'emerald',
  post_task: 'orange',
  my_tasks: 'sky',
  bids: 'amber',
  assignments: 'purple',
  deliverables: 'green',
  revision_requests: 'red',
  completed: 'green',
  task_center: 'violet',
  finance_overview: 'emerald',
  wallet: 'green',
  payout_methods: 'cyan',
  withdraw: 'orange',
  withdrawal_history: 'slate',
  receipts: 'sky',
  payments: 'sky',
  referrals: 'pink',
  messages: 'pink',
  notifications: 'orange',
  support: 'emerald',
  audit: 'slate',
  profile: 'slate',
};

export const WORKER_NAV_COLORS: Record<WorkerTab, NavColor> = {
  overview: 'purple',
  find_tasks: 'cyan',
  saved_tasks: 'amber',
  my_bids: 'amber',
  accepted_proposals: 'emerald',
  assignments: 'sky',
  active_jobs: 'sky',
  submissions: 'orange',
  revision_requests: 'red',
  completed: 'green',
  wallet: 'green',
  messages: 'pink',
  notifications: 'orange',
  support: 'emerald',
  portfolio: 'slate',
};
