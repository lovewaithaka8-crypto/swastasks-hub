import React from 'react';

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
  officialEmail = 'sswastasksorg@gmail.com',
  onNavigate,
  onOpenPolicy,
}) => {
  const year = new Date().getFullYear();
  const cleanName = (siteName || 'SWAS TASKS').trim() || 'SWAS TASKS';
  const cleanEmail = (officialEmail || 'sswastasksorg@gmail.com').trim() || 'sswastasksorg@gmail.com';
  const cleanTagline =
    (tagline || '').trim() ||
    'A two-sided task marketplace connecting clients who need work done with workers ready to deliver.';

  const openPolicyOrRoute = (slug: string, fallbackPath: string) => {
    if (onOpenPolicy) {
      onOpenPolicy(slug);
    } else {
      onNavigate(fallbackPath);
    }
  };

  return (
    <footer className="mt-20 swas-footer text-[#dce7f5]">
      <div className="max-w-[1160px] mx-auto px-5 py-12 grid grid-cols-1 md:grid-cols-4 gap-8">
        <div className="md:col-span-1">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="font-display text-[20px] font-bold tracking-tight text-white cursor-pointer"
          >
            {cleanName}
          </button>
          <p className="mt-3 text-[12px] font-normal text-[#a9bcd3] leading-relaxed max-w-xs">
            {cleanTagline}
          </p>
        </div>

        <div>
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#8faac9] mb-3">
            Explore
          </h3>
          <div className="flex flex-col items-start gap-2 text-[14px] font-medium text-[#dce7f5]">
            <button
              type="button"
              onClick={() => onNavigate('/about')}
              className="hover:text-white transition-colors cursor-pointer"
            >
              About Us
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/how-it-works')}
              className="hover:text-white transition-colors cursor-pointer"
            >
              How It Works
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/tasks')}
              className="hover:text-white transition-colors cursor-pointer"
            >
              Browse Tasks
            </button>
            <button
              type="button"
              onClick={() => openPolicyOrRoute('', '/policies')}
              className="hover:text-white transition-colors cursor-pointer"
            >
              Policies &amp; Legal Centre
            </button>
          </div>
        </div>

        <div>
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#8faac9] mb-3">
            Policies
          </h3>
          <div className="flex flex-col items-start gap-2 text-[14px] font-medium text-[#dce7f5]">
            <button
              type="button"
              onClick={() => openPolicyOrRoute('terms-and-conditions', '/policies/terms-and-conditions')}
              className="hover:text-white transition-colors cursor-pointer"
            >
              Terms &amp; Conditions
            </button>
            <button
              type="button"
              onClick={() => openPolicyOrRoute('privacy', '/policies/privacy')}
              className="hover:text-white transition-colors cursor-pointer"
            >
              Privacy Policy
            </button>
            <button
              type="button"
              onClick={() => openPolicyOrRoute('user-conduct', '/policies/user-conduct')}
              className="hover:text-white transition-colors cursor-pointer"
            >
              User Conduct Rules
            </button>
            <button
              type="button"
              onClick={() => openPolicyOrRoute('withdrawals', '/policies/withdrawals')}
              className="hover:text-white transition-colors cursor-pointer"
            >
              Earnings &amp; Withdrawals
            </button>
            <button
              type="button"
              onClick={() => openPolicyOrRoute('refund', '/policies/refund')}
              className="hover:text-white transition-colors cursor-pointer"
            >
              Refund Policy
            </button>
            <button
              type="button"
              onClick={() => openPolicyOrRoute('appeals', '/policies/appeals')}
              className="hover:text-white transition-colors cursor-pointer"
            >
              Appeals &amp; Enforcement
            </button>
          </div>
        </div>

        <div>
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#8faac9] mb-3">
            Account
          </h3>
          <div className="flex flex-col items-start gap-2 text-[14px] font-medium text-[#dce7f5]">
            <button
              type="button"
              onClick={() => onNavigate('/login')}
              className="hover:text-white transition-colors cursor-pointer"
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/register')}
              className="hover:text-white transition-colors cursor-pointer"
            >
              Create Account
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/contact')}
              className="hover:text-white transition-colors cursor-pointer"
            >
              Contact Support
            </button>
            <a
              href={`mailto:${cleanEmail}`}
              className="text-[13px] text-[#a9bcd3] hover:text-white transition-colors"
            >
              {cleanEmail}
            </a>
          </div>
        </div>
      </div>

      <div className="max-w-[1160px] mx-auto px-5 py-5 border-t border-white/15 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-[#a9bcd3]">
        <span>
          &copy; {year} {cleanName}. All marketplace records secured via verified accounts.
        </span>
        <span>
          Official Platform Email:{' '}
          <a href={`mailto:${cleanEmail}`} className="text-white hover:underline">
            {cleanEmail}
          </a>
        </span>
      </div>
    </footer>
  );
};
