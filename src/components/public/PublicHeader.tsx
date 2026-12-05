import React, { useState } from 'react';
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

  const handleNav = (path: string) => {
    setMobileOpen(false);
    onNavigate(path);
  };

  return (
    <header className="sticky top-0 z-30 h-[68px] bg-white border-b border-[#dce5f0] shadow-[0_3px_15px_rgba(16,43,80,0.05)]">
      <div className="max-w-[1160px] mx-auto h-full px-5 flex items-center justify-between gap-8">
        <button
          type="button"
          onClick={() => handleNav('/')}
          className="inline-flex items-center gap-2 font-display text-[20px] font-bold tracking-tight text-[#172b46] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1265c8]"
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
        </button>

        <nav className="hidden md:flex items-center gap-7" aria-label="Primary">
          {NAV_ITEMS.map((item) => {
            const active = currentRoute === item.route;
            return (
              <button
                key={item.route}
                type="button"
                onClick={() => handleNav(item.path)}
                className={`text-[14px] font-medium whitespace-nowrap shrink-0 transition-colors duration-150 pb-0.5 border-b-2 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1265c8] ${
                  active
                    ? 'text-[#1265c8] border-[#1265c8]'
                    : 'text-[#42556f] border-transparent hover:text-[#0d4fa5] hover:border-[#dce5f0]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => handleNav(isAuthenticated ? '/login' : '/login')}
            className="hidden md:inline-flex items-center justify-center px-4 py-2 swas-btn-text rounded-[9px] swas-btn-primary whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1265c8]"
          >
            {isAuthenticated ? 'Workspace' : 'Sign In'}
          </button>

          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            className="md:hidden inline-flex items-center justify-center w-11 h-11 rounded-[9px] border border-[#dce5f0] text-[#172b46] bg-white cursor-pointer"
          >
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {mobileOpen ? (
        <div className="md:hidden bg-white border-b border-[#dce5f0] px-5 py-4 flex flex-col gap-2 shadow-[0_12px_25px_rgba(16,43,80,0.12)]">
          {NAV_ITEMS.map((item) => {
            const active = currentRoute === item.route;
            return (
              <button
                key={item.route}
                type="button"
                onClick={() => handleNav(item.path)}
                className={`text-left px-3 py-2.5 rounded-lg text-[13px] font-medium cursor-pointer ${
                  active
                    ? 'bg-[#e9f2ff] text-[#1265c8]'
                    : 'text-[#42556f] hover:bg-[#f3f6fa]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => handleNav('/login')}
            className="mt-2 w-full py-2.5 px-4 swas-btn-text rounded-[9px] swas-btn-primary cursor-pointer"
          >
            {isAuthenticated ? 'Workspace' : 'Sign In'}
          </button>
        </div>
      ) : null}
    </header>
  );
};
