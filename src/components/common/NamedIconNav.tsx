import React, { useRef } from 'react';

export interface NamedIconNavItem<T extends string = string> {
  id: T;
  label: string;
  fullLabel?: string;
  icon: React.ComponentType<{ className?: string }>;
  count?: number;
  visible?: boolean;
}

interface NamedIconNavProps<T extends string = string> {
  items: NamedIconNavItem<T>[];
  activeId: T;
  onNavigate: (id: T) => void;
  title?: string;
  subtitle?: string;
  headerRight?: React.ReactNode;
  ariaLabel?: string;
  className?: string;
}

function joinClasses(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export function NamedIconNav<T extends string = string>({
  items,
  activeId,
  onNavigate,
  title,
  subtitle,
  headerRight,
  ariaLabel = 'Workplace Navigation',
  className,
}: NamedIconNavProps<T>) {
  const visibleItems = items.filter((item) => item.visible !== false);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (visibleItems.length < 2) return;
    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') {
      nextIndex = (index + 1) % visibleItems.length;
    } else if (e.key === 'ArrowLeft') {
      nextIndex = (index - 1 + visibleItems.length) % visibleItems.length;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = visibleItems.length - 1;
    }
    if (nextIndex !== null) {
      e.preventDefault();
      const target = buttonRefs.current[nextIndex];
      target?.focus();
    }
  };

  return (
    <nav
      aria-label={ariaLabel}
      className={joinClasses(
        'w-full rounded-2xl border border-white/10',
        'bg-gradient-to-br from-[#0B1B32] via-[#102B50] to-[#0E2442]',
        'backdrop-blur-xl shadow-lg shadow-slate-950/15',
        'p-3 sm:p-4',
        className
      )}
    >
      {(title || subtitle || headerRight) ? (
        <div className="mb-3 flex flex-col gap-2 px-1 sm:flex-row sm:items-center sm:justify-between">
          <div>
            {title ? (
              <h2 className="text-sm font-semibold tracking-wide text-white/95">{title}</h2>
            ) : null}
            {subtitle ? (
              <p className="mt-0.5 text-[11px] font-medium uppercase tracking-wider text-sky-200/65">
                {subtitle}
              </p>
            ) : null}
          </div>
          {headerRight ? <div className="shrink-0">{headerRight}</div> : null}
        </div>
      ) : null}

      <div
        className={joinClasses(
          'grid gap-1.5 sm:gap-2',
          'grid-cols-2 sm:grid-cols-3 md:grid-cols-[repeat(auto-fit,minmax(100px,1fr))]'
        )}
      >
        {visibleItems.map((item, idx) => {
          const isActive = activeId === item.id;
          const Icon = item.icon;
          const badgeCount = typeof item.count === 'number' && item.count > 0 ? item.count : 0;

          return (
            <button
              key={item.id}
              ref={(el) => {
                buttonRefs.current[idx] = el;
              }}
              type="button"
              onClick={() => onNavigate(item.id)}
              onKeyDown={(e) => handleKeyDown(e, idx)}
              aria-current={isActive ? 'page' : undefined}
              title={item.fullLabel || item.label}
              className={joinClasses(
                'group relative flex flex-col items-center justify-center rounded-xl',
                'px-2 py-2.5 sm:px-2.5 sm:py-3 min-w-0',
                'transition-all duration-200 ease-out cursor-pointer',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/80 focus-visible:ring-offset-1 focus-visible:ring-offset-[#0B1B32]',
                isActive
                  ? 'bg-sky-500/20 text-sky-200 shadow-inner shadow-sky-400/15 ring-1 ring-sky-400/35'
                  : 'text-white/75 hover:bg-white/10 hover:text-white'
              )}
            >
              {isActive ? (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-3 top-0 h-0.5 rounded-full bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.7)]"
                />
              ) : null}

              <span className="relative mb-1.5 inline-flex items-center justify-center">
                <Icon
                  className={joinClasses(
                    'h-5 w-5 transition-transform duration-200',
                    isActive ? 'scale-110 text-sky-300' : 'group-hover:scale-105'
                  )}
                />
                {badgeCount > 0 ? (
                  <span
                    className={joinClasses(
                      'absolute -right-2.5 -top-1.5 min-w-[16px] h-[16px] px-1 rounded-full',
                      'inline-flex items-center justify-center text-[10px] font-bold leading-none tabular-nums',
                      isActive
                        ? 'bg-sky-400 text-[#0B1B32]'
                        : 'bg-amber-400 text-[#0B1B32]'
                    )}
                  >
                    {badgeCount > 99 ? '99+' : badgeCount}
                  </span>
                ) : null}
              </span>

              <span className="w-full text-center text-[11px] font-medium leading-tight break-words line-clamp-2 sm:text-[11.5px]">
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
