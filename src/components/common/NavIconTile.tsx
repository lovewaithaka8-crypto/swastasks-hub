import React from 'react';
import { NAV_COLOR_MAP, type NavColor } from '../../config/navigationTheme';

interface NavIconTileProps {
  icon: React.ComponentType<{ className?: string }>;
  color?: NavColor;
  active?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}

export function NavIconTile({
  icon: Icon,
  color = 'sky',
  active = false,
  size = 'sm',
  className = '',
}: NavIconTileProps) {
  const palette = NAV_COLOR_MAP[color];
  const boxClass = size === 'md' ? 'w-9 h-9 rounded-xl' : 'w-7 h-7 rounded-lg';
  const iconClass = size === 'md' ? 'w-[18px] h-[18px]' : 'w-[15px] h-[15px]';

  return (
    <span
      className={`inline-flex items-center justify-center border shrink-0 transition-all duration-200 ${boxClass} ${
        active ? palette.tileActive : palette.tile
      } ${className}`}
    >
      <Icon className={`${iconClass} transition-transform duration-200 ${active ? 'scale-105' : 'group-hover:scale-105'}`} />
    </span>
  );
}
