import React from 'react';
import { useSupportConfig } from '../../context/SupportConfigContext';

interface PublicFooterProps {
  siteName?: string;
  tagline?: string;
  officialEmail?: string;
  onNavigate: (path: string) => void;
  onOpenPolicy?: (slug: string) => void;
}

export const PublicFooter: React.FC<PublicFooterProps> = ({
  siteName = 'SWAS TASKS',
  tagline,
  officialEmail,
  onNavigate,
  onOpenPolicy,
}) => {
  const { phoneLocal, telHref, whatsappHref, supportEmail, supportConfig } = useSupportConfig();
  const year = new Date().getFullYear();
  const cleanName = (siteName || 'SWAS TASKS').trim() || 'SWAS TASKS';
  const cleanEmail = (officialEmail || supportEmail).trim() || supportEmail;
  const cleanTagline =
    (tagline || '').trim() ||
    'A two-sided task marketplace connecting clients who need work done with workers ready to deliver.';

  const handleLinkClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    path: string,
    policySlug?: string
  ) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    if (policySlug !== undefined && onOpenPolicy) {
      onOpenPolicy(policySlug);
    } else {
      onNavigate(path);
    }
  };

  return (
    <footer className="mt-16 sm:mt-20 swas-footer text-[#dce7f5]">
      <div className="max-w-[1160px] mx-auto px-4 sm:px-5 py-10 sm:py-12 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-8">
        <div className="sm:col-span-2 md:col-span-1">
          <a
            href="/"
            onClick={(e) => handleLinkClick(e, '/')}
            className="inline-block font-display text-[20px] font-bold tracking-tight text-white cursor-pointer"
          >
            {cleanName}
          </a>
          <p className="mt-3 text-[12px] font-normal text-[#a9bcd3] leading-relaxed max-w-xs">
            {cleanTagline}
          </p>
        </div>

        <div>
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#8faac9] mb-3">
            Explore
          </h2>
          <div className="flex flex-col items-start gap-1 text-[14px] font-medium text-[#dce7f5]">
            <a
              href="/about"
              onClick={(e) => handleLinkClick(e, '/about')}
              className="py-1.5 hover:text-white transition-colors cursor-pointer"
            >
              About Us
            </a>
            <a
              href="/how-it-works"
              onClick={(e) => handleLinkClick(e, '/how-it-works')}
              className="py-1.5 hover:text-white transition-colors cursor-pointer"
            >
              How It Works
            </a>
            <a
              href="/tasks"
              onClick={(e) => handleLinkClick(e, '/tasks')}
              className="py-1.5 hover:text-white transition-colors cursor-pointer"
            >
              Browse Tasks
            </a>
            <a
              href="/policies"
              onClick={(e) => handleLinkClick(e, '/policies', '')}
              className="py-1.5 hover:text-white transition-colors cursor-pointer"
            >
              Policies &amp; Legal Centre
            </a>
          </div>
        </div>

        <div>
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#8faac9] mb-3">
            Policies
          </h2>
          <div className="flex flex-col items-start gap-1 text-[14px] font-medium text-[#dce7f5]">
            <a
              href="/policies/terms-and-conditions"
              onClick={(e) =>
                handleLinkClick(e, '/policies/terms-and-conditions', 'terms-and-conditions')
              }
              className="py-1.5 hover:text-white transition-colors cursor-pointer"
            >
              Terms &amp; Conditions
            </a>
            <a
              href="/policies/privacy"
              onClick={(e) => handleLinkClick(e, '/policies/privacy', 'privacy')}
              className="py-1.5 hover:text-white transition-colors cursor-pointer"
            >
              Privacy Policy
            </a>
            <a
              href="/policies/user-conduct"
              onClick={(e) => handleLinkClick(e, '/policies/user-conduct', 'user-conduct')}
              className="py-1.5 hover:text-white transition-colors cursor-pointer"
            >
              User Conduct Rules
            </a>
            <a
              href="/policies/withdrawals"
              onClick={(e) => handleLinkClick(e, '/policies/withdrawals', 'withdrawals')}
              className="py-1.5 hover:text-white transition-colors cursor-pointer"
            >
              Earnings &amp; Withdrawals
            </a>
            <a
              href="/policies/refund"
              onClick={(e) => handleLinkClick(e, '/policies/refund', 'refund')}
              className="py-1.5 hover:text-white transition-colors cursor-pointer"
            >
              Refund Policy
            </a>
            <a
              href="/policies/appeals"
              onClick={(e) => handleLinkClick(e, '/policies/appeals', 'appeals')}
              className="py-1.5 hover:text-white transition-colors cursor-pointer"
            >
              Appeals &amp; Enforcement
            </a>
          </div>
        </div>

        <div>
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#8faac9] mb-3">
            Support &amp; Account
          </h2>
          <div className="flex flex-col items-start gap-1 text-[14px] font-medium text-[#dce7f5]">
            <a
              href="/support-portal"
              onClick={(e) => handleLinkClick(e, '/support-portal')}
              className="py-1.5 hover:text-white transition-colors cursor-pointer"
            >
              Customer Support Portal
            </a>
            <a href={telHref} className="py-1.5 hover:text-white transition-colors tabular-nums">
              Call Support: {phoneLocal}
            </a>
            {whatsappHref && (
              <a
                href={whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                className="py-1.5 hover:text-white transition-colors"
              >
                WhatsApp Support ({supportConfig.country || 'Kenya'})
              </a>
            )}
            <a
              href="/login"
              onClick={(e) => handleLinkClick(e, '/login')}
              className="py-1.5 hover:text-white transition-colors cursor-pointer"
            >
              Sign In
            </a>
            <a
              href="/register"
              onClick={(e) => handleLinkClick(e, '/register')}
              className="py-1.5 hover:text-white transition-colors cursor-pointer"
            >
              Create Account
            </a>
            <span className="pt-1 text-[11px] uppercase tracking-[0.06em] text-[#8faac9]">
              Verification &amp; Security Email
            </span>
            <span className="text-[12px] text-[#a9bcd3] break-all">{cleanEmail}</span>
          </div>
        </div>
      </div>

      <div className="max-w-[1160px] mx-auto px-4 sm:px-5 py-5 border-t border-white/15 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-[#a9bcd3]">
        <span>
          &copy; {year} {cleanName}. All marketplace records secured via verified accounts.
        </span>
        <span>
          Support Hotline: <a href={telHref} className="text-white hover:underline tabular-nums">{phoneLocal}</a> &middot; Security Email:{' '}
          <a href={`mailto:${cleanEmail}`} className="text-white hover:underline break-all">
            {cleanEmail}
          </a>
        </span>
      </div>
    </footer>
  );
};
