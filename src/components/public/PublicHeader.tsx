import React, { useEffect, useState } from 'react';
import { Menu, X } from 'lucide-react';

export type PublicRouteKey =
  | 'home'
  | 'about'
  | 'how'
  | 'tasks'
  | 'policies'
  | 'contact';

interface PublicHeaderProps {
  currentRoute: PublicRouteKey | 'auth';
  isAuthenticated: boolean;
  siteName?: string;
  logoUrl?: string;
  onNavigate: (path: string) => void;
}

const NAV_ITEMS: { route: PublicRouteKey; path: string; label: string }[] = [
  { route: 'home', path: '/', label: 'Home' },
  { route: 'about', path: '/about', label: 'About Us' },
  { route: 'how', path: '/how-it-works', label: 'How It Works' },
  { route: 'tasks', path: '/tasks', label: 'Browse Tasks' },
  { route: 'policies', path: '/policies', label: 'Policies' },
  { route: 'contact', path: '/contact', label: 'Contact' },
];

export const PublicHeader: React.FC<PublicHeaderProps> = ({
  currentRoute,
  isAuthenticated,
  siteName = 'SWAS TASKS',
  logoUrl,
  onNavigate,
}) => {
  const [mobileOpen, setMobileOpen] = useState(false);

  const cleanName = (siteName || 'SWAS TASKS').trim() || 'SWAS TASKS';
  const parts = cleanName.split(' ');
  const firstWord = parts[0] || 'SWAS';
  const restWords = parts.slice(1).join(' ');

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  const handleLinkClick = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    setMobileOpen(false);
    onNavigate(path);
  };

  const authLabel = isAuthenticated ? 'Workspace' : 'Sign In';

  return (
    <header className="sticky top-0 z-30 h-[56px] md:h-[68px] bg-white border-b border-[#dce5f0] shadow-[0_3px_15px_rgba(16,43,80,0.05)]">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <div className="max-w-[1160px] mx-auto h-full px-4 sm:px-5 flex items-center justify-between gap-4 md:gap-8">
        <a
          href="/"
          onClick={(e) => handleLinkClick(e, '/')}
          className="inline-flex items-center gap-2 font-display text-[18px] md:text-[20px] font-bold tracking-tight text-[#172b46] whitespace-nowrap shrink-0 cursor-pointer"
        >
          {logoUrl ? (
            <img
              src={logoUrl}
              alt={cleanName}
              className="w-7 h-7 rounded-[6px] object-contain"
            />
          ) : null}
          <span>
            {firstWord}
            {restWords ? (
              <>
                {' '}
                <span className="text-[#1265c8]">{restWords}</span>
              </>
            ) : null}
          </span>
        </a>

        <nav className="hidden md:flex items-center gap-6 lg:gap-7" aria-label="Primary">
          {NAV_ITEMS.map((item) => {
            const active = currentRoute === item.route;
            return (
              <a
                key={item.route}
                href={item.path}
                aria-current={active ? 'page' : undefined}
                onClick={(e) => handleLinkClick(e, item.path)}
                className={`text-[14px] font-medium whitespace-nowrap shrink-0 transition-colors duration-150 pb-0.5 border-b-2 cursor-pointer ${
                  active
                    ? 'text-[#1265c8] border-[#1265c8]'
                    : 'text-[#42556f] border-transparent hover:text-[#0d4fa5] hover:border-[#dce5f0]'
                }`}
              >
                {item.label}
              </a>
            );
          })}
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          <a
            href="/login"
            onClick={(e) => handleLinkClick(e, '/login')}
            className="hidden md:inline-flex items-center justify-center px-4 py-2 swas-btn-text rounded-[9px] swas-btn-primary whitespace-nowrap shrink-0 cursor-pointer"
          >
            {authLabel}
          </a>

          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-expanded={mobileOpen}
            aria-controls="public-mobile-nav"
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            className="md:hidden inline-flex items-center justify-center w-11 h-11 rounded-[9px] border border-[#dce5f0] text-[#172b46] bg-white cursor-pointer"
          >
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {mobileOpen ? (
        <nav
          id="public-mobile-nav"
          aria-label="Mobile Navigation"
          className="md:hidden bg-white border-b border-[#dce5f0] px-4 py-3 flex flex-col gap-1 shadow-[0_12px_25px_rgba(16,43,80,0.12)] max-h-[calc(100vh-56px)] overflow-y-auto"
        >
          {NAV_ITEMS.map((item) => {
            const active = currentRoute === item.route;
            return (
              <a
                key={item.route}
                href={item.path}
                aria-current={active ? 'page' : undefined}
                onClick={(e) => handleLinkClick(e, item.path)}
                className={`min-h-[44px] flex items-center px-3 py-2.5 rounded-lg text-[14px] font-medium cursor-pointer ${
                  active
                    ? 'bg-[#e9f2ff] text-[#1265c8]'
                    : 'text-[#42556f] hover:bg-[#f3f6fa]'
                }`}
              >
                {item.label}
              </a>
            );
          })}
          <a
            href="/login"
            onClick={(e) => handleLinkClick(e, '/login')}
            className="mt-2 min-h-[44px] w-full flex items-center justify-center py-2.5 px-4 swas-btn-text rounded-[9px] swas-btn-primary cursor-pointer"
          >
            {authLabel}
          </a>
        </nav>
      ) : null}
    </header>
  );
};
