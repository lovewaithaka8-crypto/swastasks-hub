import React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  Lock,
  ShieldX,
  Slash,
} from 'lucide-react';
import { OFFICIAL_PLATFORM_EMAIL } from '../../config/platformIdentity';
import { buildLoginWithNextUrl, buildRegisterWithNextUrl } from '../../lib/universalLinks';
import { WhatsAppSupportWidget } from '../common/WhatsAppSupportWidget';
import { PublicFooter } from '../public/PublicFooter';
import { PublicHeader } from '../public/PublicHeader';

export type UniversalLinkErrorCode =
  | 'expired'
  | 'revoked'
  | 'consumed'
  | 'invalid'
  | 'not_found'
  | 'unauthorized'
  | 'sign_in_required';

interface UniversalLinkErrorViewProps {
  code: UniversalLinkErrorCode;
  title?: string;
  message?: string;
  nextPath?: string | null;
  isAuthenticated?: boolean;
  onNavigate: (path: string) => void;
  onSignOutAndSwitch?: () => void;
}

export function UniversalLinkErrorView({
  code,
  title,
  message,
  nextPath,
  isAuthenticated = false,
  onNavigate,
  onSignOutAndSwitch,
}: UniversalLinkErrorViewProps) {
  const defaults: Record<
    UniversalLinkErrorCode,
    { heading: string; desc: string; tone: 'amber' | 'red' | 'blue' }
  > = {
    expired: {
      heading: 'Link Expired',
      desc: 'This SWAS TASKS universal link has passed its validity window. Request an updated link from the workspace or sender.',
      tone: 'amber',
    },
    revoked: {
      heading: 'Link Revoked',
      desc: 'This link was revoked by a platform administrator or record owner and can no longer be accessed.',
      tone: 'red',
    },
    consumed: {
      heading: 'Single-Use Link Already Completed',
      desc: 'This single-use security or onboarding link has already been redeemed and cannot be reused.',
      tone: 'amber',
    },
    not_found: {
      heading: 'Destination Not Found',
      desc: 'No active SWAS TASKS task, proposal, assignment, or document matches this link.',
      tone: 'red',
    },
    invalid: {
      heading: 'Invalid Link Format',
      desc: 'The requested link identifier is malformed or incomplete.',
      tone: 'red',
    },
    unauthorized: {
      heading: 'Access Restricted',
      desc: 'Your current signed-in account does not have permission to open this protected resource.',
      tone: 'red',
    },
    sign_in_required: {
      heading: 'Sign In Required to Continue',
      desc: 'This SWAS TASKS workspace link is protected. Sign in with an authorized account to open your destination directly.',
      tone: 'blue',
    },
  };

  const spec = defaults[code] || defaults.invalid;
  const heading = title || spec.heading;
  const body = message || spec.desc;

  const Icon =
    code === 'expired'
      ? Clock
      : code === 'revoked'
      ? Slash
      : code === 'sign_in_required'
      ? Lock
      : code === 'unauthorized'
      ? ShieldX
      : AlertTriangle;

  const iconToneClass =
    spec.tone === 'amber'
      ? 'bg-amber-50 text-amber-700 border-amber-200'
      : spec.tone === 'blue'
      ? 'bg-blue-50 text-[#1265c8] border-blue-200'
      : 'bg-rose-50 text-rose-700 border-rose-200';

  const loginUrl = buildLoginWithNextUrl(nextPath || null);
  const registerUrl = buildRegisterWithNextUrl(undefined, nextPath || null);

  return (
    <div className="min-h-screen bg-[#f3f6fa] text-[#172b46] flex flex-col">
      <PublicHeader
        currentRoute="home"
        isAuthenticated={isAuthenticated}
        onNavigate={onNavigate}
      />

      <main className="flex-1 py-12 px-4 flex items-center justify-center">
        <div className="max-w-lg w-full bg-white border border-[#dce5f0] rounded-[14px] p-6 sm:p-8 shadow-sm space-y-5">
          <div className="flex items-start gap-3.5">
            <div
              className={`w-11 h-11 rounded-[10px] border flex items-center justify-center shrink-0 ${iconToneClass}`}
            >
              <Icon className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5b6d85]">
                SWAS TASKS Universal Link Guard
              </p>
              <h1 className="text-[20px] font-bold text-[#172b46] mt-0.5">{heading}</h1>
            </div>
          </div>

          <p className="text-[14px] text-[#43556d] leading-relaxed">{body}</p>

          <div className="pt-2 flex flex-wrap items-center gap-2.5">
            {code === 'sign_in_required' ? (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate(loginUrl)}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#1265c8] hover:bg-[#0d52a7] text-white text-[13px] font-semibold rounded-[9px] whitespace-nowrap cursor-pointer"
                >
                  <span>Sign In &amp; Open Destination</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate(registerUrl)}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white hover:bg-[#f6f9fd] border border-[#dce5f0] text-[#172b46] text-[13px] font-semibold rounded-[9px] whitespace-nowrap cursor-pointer"
                >
                  Create Account
                </button>
              </>
            ) : code === 'unauthorized' && onSignOutAndSwitch ? (
              <>
                <button
                  type="button"
                  onClick={onSignOutAndSwitch}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#1265c8] hover:bg-[#0d52a7] text-white text-[13px] font-semibold rounded-[9px] whitespace-nowrap cursor-pointer"
                >
                  <span>Switch Account</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('/')}
                  className="inline-flex items-center justify-center px-4 py-2.5 bg-white hover:bg-[#f6f9fd] border border-[#dce5f0] text-[#43556d] text-[13px] font-semibold rounded-[9px] whitespace-nowrap cursor-pointer"
                >
                  Return Home
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('/tasks')}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#1265c8] hover:bg-[#0d52a7] text-white text-[13px] font-semibold rounded-[9px] whitespace-nowrap cursor-pointer"
                >
                  <span>Browse Open Tasks</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('/')}
                  className="inline-flex items-center justify-center px-4 py-2.5 bg-white hover:bg-[#f6f9fd] border border-[#dce5f0] text-[#43556d] text-[13px] font-semibold rounded-[9px] whitespace-nowrap cursor-pointer"
                >
                  SWAS Home
                </button>
              </>
            )}
          </div>

          <WhatsAppSupportWidget
            variant="inline"
            category="Universal Link Support"
            title="Need Help Opening This Link?"
            description="Chat with SWAS TASKS Customer Support on WhatsApp if your invitation or workspace link expired or cannot resolve."
            fallbackPath="/contact"
            onNavigate={onNavigate}
          />

          <div className="pt-3 border-t border-[#e8eef5] flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#6d7e95]">
            <span>Account security &amp; verification email: {OFFICIAL_PLATFORM_EMAIL}</span>
            <span>Cross-Browser Universal Access</span>
          </div>
        </div>
      </main>

      <PublicFooter onNavigate={onNavigate} />
    </div>
  );
}
