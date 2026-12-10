import React, { useEffect, useState } from 'react';

interface InstitutionLogoProps {
  institutionId: string;
  logoUrl?: string;
  name?: string;
  size?: 'sm' | 'md' | 'lg';
}

export const InstitutionLogo: React.FC<InstitutionLogoProps> = ({
  institutionId,
  logoUrl,
  name,
  size = 'md',
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [logoUrl, institutionId]);

  const dims =
    size === 'sm' ? 'w-8 h-8 text-[10px]' : size === 'lg' ? 'w-12 h-12 text-xs' : 'w-10 h-10 text-[11px]';

  if (logoUrl && logoUrl.trim() && !imgFailed) {
    return (
      <div
        className={`${dims} rounded-lg bg-white p-1 flex items-center justify-center relative overflow-hidden shrink-0 border border-slate-200 shadow-xs`}
        aria-label={name || institutionId}
      >
        <img
          src={logoUrl}
          alt={name || institutionId}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-contain"
        />
      </div>
    );
  }

  if (institutionId.includes('mpesa')) {
    return (
      <div
        className={`${dims} rounded-lg bg-[#00A651] text-white font-bold flex items-center justify-center relative overflow-hidden shrink-0 border border-[#008C44]`}
        aria-label="M-Pesa"
      >
        <svg viewBox="0 0 40 40" className="w-full h-full">
          <rect width="40" height="40" rx="8" fill="#00A651" />
          <path d="M8 29 L20 11 L32 29 Z" fill="#E62E2D" opacity="0.22" />
          <text
            x="20"
            y="24"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="10.5"
            fontWeight="800"
            fontFamily="system-ui, sans-serif"
          >
            M-PESA
          </text>
        </svg>
      </div>
    );
  }

  if (institutionId.includes('airtel')) {
    return (
      <div
        className={`${dims} rounded-lg bg-[#E40000] text-white flex items-center justify-center shrink-0 border border-[#B80000]`}
        aria-label="Airtel Money"
      >
        <svg viewBox="0 0 40 40" className="w-full h-full">
          <rect width="40" height="40" rx="8" fill="#E40000" />
          <path
            d="M25.5 11 C19.5 11 13 16 13 21.8 C13 25.5 16 28.5 20.5 28.5 C24.8 28.5 28 25.4 28 21.8 C28 19.2 25.9 17.5 23.2 17.5 C20.8 17.5 19.2 19 19.2 20.9 C19.2 22.3 20.3 23.4 21.7 23.4"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="3"
            strokeLinecap="round"
          />
        </svg>
      </div>
    );
  }

  if (institutionId.includes('mtn_momo') || institutionId.includes('mtn')) {
    return (
      <div
        className={`${dims} rounded-lg bg-[#FFCC00] text-[#003A5D] flex items-center justify-center shrink-0 border border-[#E0B200]`}
        aria-label="MTN Mobile Money"
      >
        <svg viewBox="0 0 40 40" className="w-full h-full">
          <rect width="40" height="40" rx="8" fill="#FFCC00" />
          <ellipse cx="20" cy="20" rx="15" ry="9.5" fill="none" stroke="#003A5D" strokeWidth="2.2" />
          <text
            x="20"
            y="23"
            textAnchor="middle"
            fill="#003A5D"
            fontSize="8.5"
            fontWeight="900"
            fontFamily="system-ui, sans-serif"
          >
            MoMo
          </text>
        </svg>
      </div>
    );
  }

  if (institutionId.includes('equity')) {
    return (
      <div
        className={`${dims} rounded-lg bg-[#8C2318] text-white flex items-center justify-center shrink-0 border border-[#6C1810]`}
        aria-label="Equity Bank"
      >
        <svg viewBox="0 0 40 40" className="w-full h-full">
          <rect width="40" height="40" rx="8" fill="#8C2318" />
          <rect x="8" y="10" width="24" height="4" rx="1" fill="#D99B26" />
          <text
            x="20"
            y="26"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="8.5"
            fontWeight="800"
            fontFamily="system-ui, sans-serif"
          >
            EQUITY
          </text>
        </svg>
      </div>
    );
  }

  if (institutionId.includes('kcb')) {
    return (
      <div
        className={`${dims} rounded-lg bg-[#006838] text-white flex items-center justify-center shrink-0 border border-[#004D29]`}
        aria-label="KCB Bank"
      >
        <svg viewBox="0 0 40 40" className="w-full h-full">
          <rect width="40" height="40" rx="8" fill="#006838" />
          <circle cx="29" cy="11" r="4" fill="#8DC63F" />
          <text
            x="19"
            y="25"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="11"
            fontWeight="900"
            fontFamily="system-ui, sans-serif"
          >
            KCB
          </text>
        </svg>
      </div>
    );
  }

  if (institutionId.includes('mixx')) {
    return (
      <div
        className={`${dims} rounded-lg bg-[#0033A1] text-white flex items-center justify-center shrink-0 border border-[#002270]`}
        aria-label="Mixx by Yas"
      >
        <svg viewBox="0 0 40 40" className="w-full h-full">
          <rect width="40" height="40" rx="8" fill="#0033A1" />
          <circle cx="29" cy="11" r="4" fill="#FFD100" />
          <text
            x="19"
            y="24.5"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="9.5"
            fontWeight="800"
            fontFamily="system-ui, sans-serif"
          >
            MIXX
          </text>
        </svg>
      </div>
    );
  }

  if (institutionId.includes('paystack')) {
    return (
      <div
        className={`${dims} rounded-lg bg-[#011B33] text-white flex items-center justify-center shrink-0 border border-[#0BA4DB]/40`}
        aria-label="Paystack"
      >
        <svg viewBox="0 0 40 40" className="w-full h-full">
          <rect width="40" height="40" rx="8" fill="#011B33" />
          <rect x="10" y="11" width="20" height="3.2" rx="1.5" fill="#00C3F7" />
          <rect x="10" y="17" width="16" height="3.2" rx="1.5" fill="#0BA4DB" />
          <rect x="10" y="23" width="20" height="3.2" rx="1.5" fill="#00C3F7" />
          <rect x="10" y="29" width="10" height="3.2" rx="1.5" fill="#0BA4DB" />
        </svg>
      </div>
    );
  }

  if (institutionId.includes('binance')) {
    return (
      <div
        className={`${dims} rounded-lg bg-[#181A20] text-[#F0B90B] flex items-center justify-center shrink-0 border border-[#F0B90B]/40`}
        aria-label="Binance"
      >
        <svg viewBox="0 0 40 40" className="w-full h-full">
          <rect width="40" height="40" rx="8" fill="#181A20" />
          <path d="M20 9 L26 15 L23.4 17.6 L20 14.2 L16.6 17.6 L14 15 Z" fill="#F0B90B" />
          <path d="M20 31 L26 25 L23.4 22.4 L20 25.8 L16.6 22.4 L14 25 Z" fill="#F0B90B" />
          <path d="M11 20 L13.8 17.2 L16.6 20 L13.8 22.8 Z" fill="#F0B90B" />
          <path d="M29 20 L26.2 17.2 L23.4 20 L26.2 22.8 Z" fill="#F0B90B" />
          <path d="M20 17 L23 20 L20 23 L17 20 Z" fill="#F0B90B" />
        </svg>
      </div>
    );
  }

  if (name && name.trim().length > 0 && !institutionId.includes('bank_transfer')) {
    const initials = name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() || '')
      .join('');
    return (
      <div
        className={`${dims} rounded-lg bg-slate-900 text-white font-bold flex items-center justify-center shrink-0 border border-slate-700`}
        aria-label={name}
      >
        {initials || 'BK'}
      </div>
    );
  }

  return (
    <div
      className={`${dims} rounded-lg bg-[#102B50] text-white flex items-center justify-center shrink-0 border border-[#1265C8]/40`}
      aria-label={name || 'Bank Transfer'}
    >
      <svg viewBox="0 0 40 40" className="w-full h-full">
        <rect width="40" height="40" rx="8" fill="#102B50" />
        <path d="M20 9 L31 15 H9 Z" fill="#60A5FA" />
        <rect x="11" y="17" width="3" height="10" fill="#FFFFFF" />
        <rect x="18.5" y="17" width="3" height="10" fill="#FFFFFF" />
        <rect x="26" y="17" width="3" height="10" fill="#FFFFFF" />
        <rect x="9" y="28.5" width="22" height="2.8" rx="1" fill="#60A5FA" />
      </svg>
    </div>
  );
};
