export interface CountryDialOption {
  iso: string;
  name: string;
  dialCode: string;
  label: string;
  example: string;
}

export const COUNTRY_DIAL_OPTIONS: CountryDialOption[] = [
  { iso: 'KE', name: 'Kenya', dialCode: '+254', label: 'Kenya (+254)', example: '712345678' },
  { iso: 'UG', name: 'Uganda', dialCode: '+256', label: 'Uganda (+256)', example: '771234567' },
  { iso: 'TZ', name: 'Tanzania', dialCode: '+255', label: 'Tanzania (+255)', example: '712345678' },
  { iso: 'RW', name: 'Rwanda', dialCode: '+250', label: 'Rwanda (+250)', example: '781234567' },
  { iso: 'NG', name: 'Nigeria', dialCode: '+234', label: 'Nigeria (+234)', example: '8012345678' },
  { iso: 'GH', name: 'Ghana', dialCode: '+233', label: 'Ghana (+233)', example: '241234567' },
  { iso: 'ZA', name: 'South Africa', dialCode: '+27', label: 'South Africa (+27)', example: '821234567' },
  { iso: 'GB', name: 'United Kingdom', dialCode: '+44', label: 'United Kingdom (+44)', example: '7700900077' },
  { iso: 'US', name: 'United States', dialCode: '+1', label: 'United States (+1)', example: '2025550199' },
  { iso: 'OTHER', name: 'International', dialCode: '+', label: 'Other International (+)', example: '123456789' },
];

export interface NormalizedPhoneResult {
  ok: boolean;
  e164: string;
  digits: string;
  countryCode: string;
  nationalNumber: string;
  error?: string;
}

export function sanitizeDialCode(rawDialCode?: string): string {
  const digits = String(rawDialCode || '').replace(/\D+/g, '').slice(0, 4);
  if (!digits) return '';
  return `+${digits}`;
}

export function normalizeInternationalPhone(
  rawPhone: string,
  rawDialCode = '+254'
): NormalizedPhoneResult {
  const trimmed = String(rawPhone || '').trim();
  if (!trimmed) {
    return {
      ok: false,
      e164: '',
      digits: '',
      countryCode: sanitizeDialCode(rawDialCode) || '+254',
      nationalNumber: '',
      error: 'Phone number is required.',
    };
  }

  const dial = sanitizeDialCode(rawDialCode);
  const dialDigits = dial.replace(/^\+/, '');
  const hasPlusPrefix = trimmed.startsWith('+') || trimmed.startsWith('00');
  const rawDigits = trimmed.replace(/\D+/g, '');

  if (!rawDigits) {
    return {
      ok: false,
      e164: '',
      digits: '',
      countryCode: dial || '+254',
      nationalNumber: '',
      error: 'Please enter a valid numeric phone number.',
    };
  }

  let fullDigits = '';
  let resolvedDial = dial || '+254';

  if (trimmed.startsWith('+')) {
    fullDigits = rawDigits;
    if (dialDigits && fullDigits.startsWith(dialDigits)) {
      resolvedDial = `+${dialDigits}`;
    } else {
      const matchedOpt = COUNTRY_DIAL_OPTIONS.find(
        (opt) => opt.dialCode !== '+' && fullDigits.startsWith(opt.dialCode.slice(1))
      );
      if (matchedOpt) {
        resolvedDial = matchedOpt.dialCode;
      } else {
        resolvedDial = dial || `+${fullDigits.slice(0, Math.min(3, fullDigits.length))}`;
      }
    }
  } else if (trimmed.startsWith('00') && rawDigits.length > 8) {
    fullDigits = rawDigits.slice(2);
    const matchedOpt = COUNTRY_DIAL_OPTIONS.find(
      (opt) => opt.dialCode !== '+' && fullDigits.startsWith(opt.dialCode.slice(1))
    );
    resolvedDial = matchedOpt ? matchedOpt.dialCode : dial || `+${fullDigits.slice(0, 3)}`;
  } else if (dialDigits) {
    // Strip international dial code if user pasted it without '+'
    if (rawDigits.startsWith(dialDigits) && rawDigits.length >= dialDigits.length + 6) {
      let national = rawDigits.slice(dialDigits.length);
      if (national.startsWith('0') && national.length >= 9) {
        national = national.replace(/^0+/, '');
      }
      fullDigits = `${dialDigits}${national}`;
    } else {
      // Strip trunk '0' (e.g. 0712345678 with +254 -> 254712345678)
      const national = rawDigits.replace(/^0+/, '');
      fullDigits = `${dialDigits}${national}`;
    }
  } else if (hasPlusPrefix || rawDigits.length >= 8) {
    fullDigits = rawDigits;
  }

  if (fullDigits.length < 7 || fullDigits.length > 15 || fullDigits.startsWith('0')) {
    return {
      ok: false,
      e164: '',
      digits: '',
      countryCode: resolvedDial,
      nationalNumber: '',
      error: 'Enter a valid international phone number (7 to 15 digits including country code).',
    };
  }

  const finalDialDigits = resolvedDial.replace(/^\+/, '');
  const nationalNumber =
    finalDialDigits && fullDigits.startsWith(finalDialDigits)
      ? fullDigits.slice(finalDialDigits.length)
      : fullDigits;

  return {
    ok: true,
    e164: `+${fullDigits}`,
    digits: fullDigits,
    countryCode: resolvedDial,
    nationalNumber,
  };
}

export const DEFAULT_OFFICIAL_SUPPORT_CONTACT = {
  businessName: 'SWAS TASKS',
  country: 'Kenya',
  countryCode: '+254',
  localPhone: '0743631804',
  internationalPhone: '+254743631804',
  whatsappNumber: '+254743631804',
  whatsappLink: 'https://wa.me/254743631804',
  supportEmail: 'sswastasksorg@gmail.com',
} as const;

export function formatLocalPhoneDisplay(rawPhone?: string, countryCode = '+254'): string {
  const trimmed = String(rawPhone || '').trim();
  if (!trimmed) return '';
  const parsed = normalizeInternationalPhone(trimmed, countryCode);
  if (!parsed.ok) return trimmed;
  if (parsed.countryCode === '+254' || parsed.countryCode === '+256' || parsed.countryCode === '+255' || parsed.countryCode === '+250') {
    return parsed.nationalNumber.startsWith('0')
      ? parsed.nationalNumber
      : `0${parsed.nationalNumber}`;
  }
  return parsed.e164;
}

