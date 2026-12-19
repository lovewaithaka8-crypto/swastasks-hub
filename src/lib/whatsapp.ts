import type { SystemSupportSettings } from '../types/admin.ts';
import { normalizeInternationalPhone } from './phone.ts';

const SENSITIVE_TERMS_REGEX =
  /\b(password|passcode|token|secret|apikey|api_key|bearer|authorization|cvv|pin)\b/gi;

export interface WhatsAppLinkContext {
  pageName?: string;
  role?: string | null;
  topic?: string;
  userNote?: string;
}

export function extractWhatsAppDigits(
  config?: Partial<SystemSupportSettings> | null
): string | null {
  if (!config || config.whatsappEnabled !== true) return null;

  const rawNumber = String(config.whatsappNumber || '').trim();
  const rawDial = String(config.countryCode || '+254').trim();

  if (rawNumber) {
    const parsed = normalizeInternationalPhone(rawNumber, rawDial);
    if (parsed.ok && parsed.digits.length >= 7 && parsed.digits.length <= 15) {
      return parsed.digits;
    }
  }

  const rawLink = String(config.whatsappLink || '').trim();
  const match = rawLink.match(/^https:\/\/wa\.me\/([1-9]\d{6,14})(?:\?|$)/i);
  if (match?.[1]) {
    return match[1];
  }

  return null;
}

export function sanitizeSupportMessageNote(raw?: string): string {
  const cleaned = String(raw || '')
    .replace(SENSITIVE_TERMS_REGEX, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 280);
  return cleaned;
}

export function buildWhatsAppSupportUrl(
  config?: Partial<SystemSupportSettings> | null,
  context: WhatsAppLinkContext = {}
): string | null {
  const digits = extractWhatsAppDigits(config);
  if (!digits) return null;

  const baseMessage =
    (config?.prefilledMessage || '').trim() ||
    'Hello SWAS TASKS Support, I need assistance with my workspace.';

  const contextLines: string[] = [baseMessage];
  const detailParts: string[] = [];

  if (context.topic?.trim()) {
    detailParts.push(`Topic: ${sanitizeSupportMessageNote(context.topic)}`);
  }
  if (context.pageName?.trim()) {
    detailParts.push(`Section: ${sanitizeSupportMessageNote(context.pageName)}`);
  }
  if (context.role && context.role !== 'unregistered') {
    detailParts.push(`Account Type: ${sanitizeSupportMessageNote(context.role)}`);
  }
  if (context.userNote?.trim()) {
    const safeNote = sanitizeSupportMessageNote(context.userNote);
    if (safeNote) {
      detailParts.push(`Note: ${safeNote}`);
    }
  }

  if (detailParts.length > 0) {
    contextLines.push('', ...detailParts);
  }

  const encodedText = encodeURIComponent(contextLines.join('\n').slice(0, 900));
  return `https://wa.me/${digits}?text=${encodedText}`;
}

export function buildTelSupportUrl(
  config?: Partial<SystemSupportSettings> | null
): string | null {
  if (!config) return null;
  const rawPhone = String(
    config.supportPhoneInternational || config.supportPhone || config.whatsappNumber || ''
  ).trim();
  if (!rawPhone) return null;
  const parsed = normalizeInternationalPhone(rawPhone, String(config.countryCode || '+254').trim());
  if (!parsed.ok || !parsed.e164) return null;
  return `tel:${parsed.e164}`;
}

