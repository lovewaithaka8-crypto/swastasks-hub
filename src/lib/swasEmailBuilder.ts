import {
  EMAIL_THEME_COLORS,
  FIREBASE_AUTH_EMAIL_TEMPLATES,
  OFFICIAL_PLATFORM_EMAIL,
  OFFICIAL_PLATFORM_NAME,
  OFFICIAL_PLATFORM_SLOGAN,
  OFFICIAL_PLATFORM_URL,
  OFFICIAL_REPLY_TO_EMAIL,
  SUPPORTED_TEMPLATE_PLACEHOLDERS,
  type FirebaseAuthTemplateSpec,
} from '../config/platformIdentity.ts';

export { SUPPORTED_TEMPLATE_PLACEHOLDERS };

export interface EmailSummaryDetailRow {
  label: string;
  value: string;
}

export interface WhatsAppSupportEmailConfig {
  enabled: boolean;
  whatsappLink?: string;
  whatsappNumber?: string;
  supportHours?: string;
  availabilityStatus?: string;
}

export interface CorporateEmailTemplateInput {
  subject: string;
  title?: string;
  categoryLabel?: string;
  greeting?: string;
  bodyText?: string;
  bodyHtml?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  footerText?: string;
  securityNote?: string;
  detailRows?: EmailSummaryDetailRow[];
  signatureHtml?: string;
  includeSignature?: boolean;
  vars?: Record<string, string | number | undefined | null>;
  whatsappSupport?: WhatsAppSupportEmailConfig;
}

const KEY_SYNONYMS: Record<string, string[]> = {
  DISPLAY_NAME: ['DISPLAY_NAME', 'displayName', 'name', 'fullName', 'firstName'],
  EMAIL: ['EMAIL', 'email', 'recipientEmail'],
  LINK: ['LINK', 'link', 'ctaUrl', 'actionUrl', 'url'],
  TASK_TITLE: ['TASK_TITLE', 'taskTitle', 'jobTitle'],
  TASK_ID: ['TASK_ID', 'taskId', 'jobId', 'assignmentId'],
  CLIENT_NAME: ['CLIENT_NAME', 'clientName'],
  WORKER_NAME: ['WORKER_NAME', 'workerName'],
  INVITATION_ROLE: ['INVITATION_ROLE', 'invitationRole', 'departmentRole', 'role'],
  INVITATION_EXPIRY: ['INVITATION_EXPIRY', 'invitationExpiry', 'expiry', 'expiresAt'],
  AMOUNT: ['AMOUNT', 'amount', 'amountKes'],
  CURRENCY: ['CURRENCY', 'currency'],
  TRANSACTION_REFERENCE: ['TRANSACTION_REFERENCE', 'transactionReference', 'providerRef', 'reference'],
  WITHDRAWAL_REFERENCE: ['WITHDRAWAL_REFERENCE', 'withdrawalReference', 'withdrawalRef', 'reference'],
  INSTITUTION: ['INSTITUTION', 'institution', 'institutionName'],
  MASKED_ACCOUNT: ['MASKED_ACCOUNT', 'maskedAccount', 'destinationMasked'],
  REJECTION_REASON: ['REJECTION_REASON', 'rejectionReason', 'reason'],
  PAYMENT_DATE: ['PAYMENT_DATE', 'paymentDate', 'paidAt'],
  RECEIPT_NUMBER: ['RECEIPT_NUMBER', 'receiptNumber'],
  WITHDRAWAL_STATUS: ['WITHDRAWAL_STATUS', 'withdrawalStatus', 'status'],
  SUBMISSION_DEADLINE: ['SUBMISSION_DEADLINE', 'submissionDeadline', 'deadline'],
  REVIEW_DEADLINE: ['REVIEW_DEADLINE', 'reviewDeadline'],
  PLATFORM_NAME: ['PLATFORM_NAME', 'platformName'],
};

export function escapeEmailHtml(value: string): string {
  return String(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeEmailActionUrl(raw?: string): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^%LINK%$/i.test(trimmed)) return '%LINK%';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/')) {
    return `${OFFICIAL_PLATFORM_URL}${trimmed}`;
  }
  return '';
}

function buildLookupMap(
  vars: Record<string, string | number | undefined | null> = {}
): Map<string, string> {
  const map = new Map<string, string>();
  map.set('PLATFORM_NAME', OFFICIAL_PLATFORM_NAME);
  map.set('CURRENCY', 'KES');

  for (const [k, rawVal] of Object.entries(vars)) {
    if (rawVal === undefined || rawVal === null) continue;
    const strVal = String(rawVal)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .trim();
    if (!strVal) continue;
    map.set(k, strVal);
    map.set(k.toUpperCase(), strVal);
    map.set(k.toLowerCase(), strVal);
  }

  for (const [canonical, aliases] of Object.entries(KEY_SYNONYMS)) {
    if (!map.has(canonical)) {
      for (const alias of aliases) {
        const hit = map.get(alias) ?? map.get(alias.toUpperCase()) ?? map.get(alias.toLowerCase());
        if (hit) {
          map.set(canonical, hit);
          break;
        }
      }
    }
  }
  return map;
}

export function replaceTemplatePlaceholders(
  input: string,
  vars: Record<string, string | number | undefined | null> = {},
  options: {
    escapeHtml?: boolean;
    preserveFirebaseTokens?: boolean;
    fallbackToEmpty?: boolean;
  } = {}
): string {
  if (!input) return '';
  const lookup = buildLookupMap(vars);
  const { escapeHtml = false, preserveFirebaseTokens = false, fallbackToEmpty = false } = options;

  const resolveValue = (rawKey: string, originalToken: string): string => {
    const keyUpper = rawKey.trim().toUpperCase();
    if (
      preserveFirebaseTokens &&
      (keyUpper === 'DISPLAY_NAME' || keyUpper === 'EMAIL' || keyUpper === 'LINK') &&
      !lookup.has(keyUpper)
    ) {
      return originalToken;
    }

    let val = lookup.get(rawKey.trim()) ?? lookup.get(keyUpper) ?? lookup.get(rawKey.trim().toLowerCase());
    if (val === undefined) {
      if (keyUpper === 'DISPLAY_NAME') val = 'Valued Member';
      else if (keyUpper === 'PLATFORM_NAME') val = OFFICIAL_PLATFORM_NAME;
      else if (keyUpper === 'CURRENCY') val = 'KES';
      else if (keyUpper === 'LINK') val = OFFICIAL_PLATFORM_URL;
      else if (fallbackToEmpty) val = '';
      else return originalToken;
    }

    if (keyUpper === 'LINK') {
      const safe = sanitizeEmailActionUrl(val) || OFFICIAL_PLATFORM_URL;
      return escapeHtml ? escapeEmailHtml(safe) : safe;
    }

    return escapeHtml ? escapeEmailHtml(val) : val;
  };

  let out = String(input).replace(/%([A-Z0-9_]{2,48})%/g, (full, key) => resolveValue(key, full));
  out = out.replace(/\{\{\s*([a-zA-Z0-9_]{2,48})\s*\}\}/g, (full, key) => resolveValue(key, full));
  return out;
}

function formatSafeParagraphsHtml(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return '';
  return normalized
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block
        .split('\n')
        .map((line) => escapeEmailHtml(line.trim()))
        .filter(Boolean);
      return `<p style="margin:0 0 14px 0;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;font-size:15px;line-height:1.65;color:${EMAIL_THEME_COLORS.primaryText};">${lines.join('<br />')}</p>`;
    })
    .join('');
}

export function stripHtmlToText(html: string): string {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function buildAutoDetailRowsFromVars(
  vars: Record<string, string | number | undefined | null> = {}
): EmailSummaryDetailRow[] {
  const lookup = buildLookupMap(vars);
  const candidateFields: Array<[string, string]> = [
    ['TASK_TITLE', 'Task'],
    ['TASK_ID', 'Task ID'],
    ['CLIENT_NAME', 'Client'],
    ['WORKER_NAME', 'Worker'],
    ['INVITATION_ROLE', 'Role / Scope'],
    ['TRANSACTION_REFERENCE', 'Reference'],
    ['WITHDRAWAL_STATUS', 'Status'],
    ['SUBMISSION_DEADLINE', 'Submission Deadline'],
    ['REVIEW_DEADLINE', 'Review Deadline'],
  ];

  const rows: EmailSummaryDetailRow[] = [];
  const amt = lookup.get('AMOUNT');
  const cur = lookup.get('CURRENCY') || 'KES';
  if (amt) {
    rows.push({ label: 'Amount', value: `${cur} ${amt}` });
  }
  for (const [key, label] of candidateFields) {
    const val = lookup.get(key);
    if (val) {
      rows.push({ label, value: val });
    }
  }
  return rows;
}

function resolveSafeWhatsAppSupport(cfg?: WhatsAppSupportEmailConfig): {
  configured: boolean;
  href: string;
  displayLabel: string;
  hours?: string;
} {
  if (!cfg || !cfg.enabled) {
    return { configured: false, href: '', displayLabel: '' };
  }
  const rawLink = (cfg.whatsappLink || '').trim();
  const rawNum = (cfg.whatsappNumber || '').trim();
  let href = '';
  if (rawLink && /^https:\/\/(wa\.me|api\.whatsapp\.com|chat\.whatsapp\.com)\//i.test(rawLink)) {
    href = rawLink.replace(/["<>]/g, '');
  } else if (rawNum) {
    const digits = rawNum.replace(/[^\d]/g, '');
    if (digits.length >= 8 && digits.length <= 16) {
      href = `https://wa.me/${digits}`;
    }
  }
  if (!href) {
    return { configured: false, href: '', displayLabel: '' };
  }
  return {
    configured: true,
    href,
    displayLabel: rawNum || 'SWAS TASKS Official WhatsApp Support',
    hours: cfg.supportHours?.trim() || undefined,
  };
}

export function buildCorporateEmailHtml(params: CorporateEmailTemplateInput): string {
  const vars = params.vars || {};
  const resolvedSubject = replaceTemplatePlaceholders(params.subject || 'Official Notification', vars, {
    escapeHtml: false,
  });
  const resolvedTitle = replaceTemplatePlaceholders(
    params.title || resolvedSubject || 'Official Notification',
    vars,
    { escapeHtml: false }
  );
  const resolvedCategory = params.categoryLabel ? escapeEmailHtml(params.categoryLabel) : 'OFFICIAL COMMUNICATION';
  const resolvedGreeting = params.greeting
    ? replaceTemplatePlaceholders(params.greeting, vars, { escapeHtml: true })
    : '';

  const bodyBlockHtml = params.bodyHtml
    ? replaceTemplatePlaceholders(params.bodyHtml, vars, { escapeHtml: true })
    : formatSafeParagraphsHtml(
        replaceTemplatePlaceholders(params.bodyText || '', vars, { escapeHtml: false })
      );

  const safeCtaUrlRaw = params.ctaUrl
    ? replaceTemplatePlaceholders(params.ctaUrl, vars, { escapeHtml: false })
    : '';
  const safeCtaUrl = sanitizeEmailActionUrl(safeCtaUrlRaw);
  const safeCtaLabel = params.ctaLabel
    ? escapeEmailHtml(replaceTemplatePlaceholders(params.ctaLabel, vars, { escapeHtml: false }))
    : '';

  const resolvedSecurityNote = params.securityNote
    ? escapeEmailHtml(replaceTemplatePlaceholders(params.securityNote, vars, { escapeHtml: false }))
    : '';
  const resolvedFooter = escapeEmailHtml(
    replaceTemplatePlaceholders(
      params.footerText ||
        `Sent via ${OFFICIAL_PLATFORM_NAME} · Authorized Sender & Reply-To: ${OFFICIAL_REPLY_TO_EMAIL}`,
      vars,
      { escapeHtml: false }
    )
  ).replace(/\r?\n/g, '<br />');

  const detailRows = (params.detailRows && params.detailRows.length > 0
    ? params.detailRows
    : buildAutoDetailRowsFromVars(vars)
  ).slice(0, 8);

  const detailTableHtml =
    detailRows.length > 0
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;margin:20px 0 22px 0;background-color:${EMAIL_THEME_COLORS.softSurface};border:1px solid ${EMAIL_THEME_COLORS.borderLight};border-radius:8px;border-collapse:separate;">
          ${detailRows
            .map(
              (row, idx) => `<tr>
                <td style="padding:10px 16px;${idx > 0 ? `border-top:1px solid ${EMAIL_THEME_COLORS.borderLight};` : ''}font-family:Inter,Arial,sans-serif;font-size:12px;font-weight:600;color:${EMAIL_THEME_COLORS.secondaryText};text-transform:uppercase;letter-spacing:0.04em;width:38%;vertical-align:top;">${escapeEmailHtml(row.label)}</td>
                <td style="padding:10px 16px;${idx > 0 ? `border-top:1px solid ${EMAIL_THEME_COLORS.borderLight};` : ''}font-family:Inter,Arial,sans-serif;font-size:13px;font-weight:600;color:${EMAIL_THEME_COLORS.primaryText};vertical-align:top;word-break:break-word;">${escapeEmailHtml(row.value)}</td>
              </tr>`
            )
            .join('')}
        </table>`
      : '';

  const securityCalloutHtml = resolvedSecurityNote
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;margin:20px 0 6px 0;background-color:${EMAIL_THEME_COLORS.softSurface};border-left:4px solid ${EMAIL_THEME_COLORS.accentPurple};border-radius:4px;">
        <tr>
          <td style="padding:14px 16px;font-family:Inter,Arial,sans-serif;font-size:13px;line-height:1.55;color:${EMAIL_THEME_COLORS.primaryText};">
            <strong style="display:block;margin-bottom:3px;color:${EMAIL_THEME_COLORS.headerDarkBg};font-size:12px;letter-spacing:0.04em;text-transform:uppercase;">Security &amp; Action Notice</strong>
            ${resolvedSecurityNote}
          </td>
        </tr>
      </table>`
    : '';

  const ctaButtonHtml =
    safeCtaUrl && safeCtaLabel
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;margin:24px 0 8px 0;">
          <tr>
            <td align="left" style="padding:0;">
              <!--[if mso]>
              <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${escapeEmailHtml(safeCtaUrl)}" style="height:46px;v-text-anchor:middle;width:280px;" arcsize="14%" strokecolor="#00D98B" fillcolor="#00D98B">
                <w:anchorlock/>
                <center style="color:#050A12;font-family:Inter,Arial,sans-serif;font-size:14px;font-weight:bold;">${safeCtaLabel}</center>
              </v:roundrect>
              <![endif]-->
              <!--[if !mso]><!-- -->
              <a href="${escapeEmailHtml(safeCtaUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:${EMAIL_THEME_COLORS.ctaEmerald};color:${EMAIL_THEME_COLORS.headerDarkBg};font-family:Inter,Arial,sans-serif;font-size:14px;font-weight:700;letter-spacing:0.02em;text-decoration:none;padding:14px 26px;border-radius:8px;line-height:1.2;mso-hide:all;">${safeCtaLabel}</a>
              <!--<![endif]-->
            </td>
          </tr>
          <tr>
            <td style="padding:12px 0 0 0;font-family:Inter,Arial,sans-serif;font-size:12px;line-height:1.5;color:${EMAIL_THEME_COLORS.secondaryText};word-break:break-all;">
              Button not working? Copy and open this verified link:<br />
              <a href="${escapeEmailHtml(safeCtaUrl)}" target="_blank" rel="noopener noreferrer" style="color:#0284C7;text-decoration:underline;">${escapeEmailHtml(safeCtaUrl)}</a>
            </td>
          </tr>
        </table>`
      : '';

  const signatureBlockHtml =
    params.includeSignature !== false && params.signatureHtml
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;margin-top:22px;border-top:1px solid ${EMAIL_THEME_COLORS.borderLight};">
          <tr>
            <td style="padding-top:16px;font-family:Inter,Arial,sans-serif;font-size:13px;line-height:1.6;color:${EMAIL_THEME_COLORS.secondaryText};">
              ${params.signatureHtml}
            </td>
          </tr>
        </table>`
      : '';

  const logoSvgMark = `<svg width="28" height="28" viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="SWAS TASKS" style="display:block;border:0;">
    <rect width="28" height="28" rx="6" fill="#0D1726" stroke="#00D98B" stroke-width="1.5"/>
    <path d="M8 14.5L12.2 18.5L20 9.5" stroke="#00D98B" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;

  const whatsappInfo = resolveSafeWhatsAppSupport(params.whatsappSupport);
  const whatsappBlockHtml = whatsappInfo.configured
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;margin:18px 0 4px 0;background-color:#F0FDF4;border:1px solid #BBF7D0;border-radius:8px;">
        <tr>
          <td style="padding:14px 16px;font-family:Inter,Arial,sans-serif;font-size:13px;line-height:1.55;color:#14532D;">
            <strong style="display:block;margin-bottom:4px;font-size:12px;letter-spacing:0.04em;text-transform:uppercase;color:#166534;">Customer Support &amp; Enquiries — WhatsApp Support</strong>
            Automated email notifications are system-generated. For human support, dispute follow-up, or payment enquiries, reach our team on WhatsApp:
            <div style="margin-top:8px;">
              <a href="${escapeEmailHtml(whatsappInfo.href)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#16A34A;color:#FFFFFF;font-family:Inter,Arial,sans-serif;font-size:12px;font-weight:700;text-decoration:none;padding:8px 14px;border-radius:6px;">Chat on WhatsApp Support (${escapeEmailHtml(whatsappInfo.displayLabel)}) &rarr;</a>
            </div>
            ${whatsappInfo.hours ? `<div style="margin-top:6px;font-size:11px;color:#15803D;">Support Hours: ${escapeEmailHtml(whatsappInfo.hours)}</div>` : ''}
          </td>
        </tr>
      </table>`
    : '';

  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1.0" />
<meta http-equiv="X-UA-Compatible" content="IE=edge" />
<title>${escapeEmailHtml(resolvedSubject)}</title>
<style type="text/css">
  @media only screen and (max-width:620px) {
    .swas-container { width:100% !important; }
    .swas-pad { padding:22px 18px !important; }
    .swas-hdr-pad { padding:20px 18px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background-color:${EMAIL_THEME_COLORS.outerBodyBg};font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:${EMAIL_THEME_COLORS.primaryText};-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:transparent;">
    ${escapeEmailHtml(resolvedTitle)} — ${escapeEmailHtml(OFFICIAL_PLATFORM_NAME)}: ${escapeEmailHtml(OFFICIAL_PLATFORM_SLOGAN)}
  </div>
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${EMAIL_THEME_COLORS.outerBodyBg}" style="width:100%;background-color:${EMAIL_THEME_COLORS.outerBodyBg};margin:0;padding:24px 12px;">
    <tr>
      <td align="center" valign="top">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" class="swas-container" bgcolor="${EMAIL_THEME_COLORS.innerCardBg}" style="width:100%;max-width:600px;background-color:${EMAIL_THEME_COLORS.innerCardBg};border:1px solid ${EMAIL_THEME_COLORS.borderLight};border-radius:10px;overflow:hidden;border-collapse:separate;">
          <!-- Top Emerald Accent Line -->
          <tr>
            <td height="4" bgcolor="${EMAIL_THEME_COLORS.ctaEmerald}" style="height:4px;line-height:4px;font-size:4px;background-color:${EMAIL_THEME_COLORS.ctaEmerald};">&nbsp;</td>
          </tr>
          <!-- Dark Corporate Brand Header -->
          <tr>
            <td bgcolor="${EMAIL_THEME_COLORS.headerDarkBg}" class="swas-hdr-pad" style="background-color:${EMAIL_THEME_COLORS.headerDarkBg};background-image:linear-gradient(135deg, ${EMAIL_THEME_COLORS.headerDarkBg} 0%, ${EMAIL_THEME_COLORS.headerSlateBg} 60%, ${EMAIL_THEME_COLORS.headerCardBg} 100%);padding:24px 28px;color:#FFFFFF;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
                <tr>
                  <td width="38" valign="middle" style="padding-right:12px;">
                    ${logoSvgMark}
                  </td>
                  <td valign="middle">
                    <div style="font-family:Inter,Arial,sans-serif;font-size:18px;font-weight:800;letter-spacing:0.06em;color:#FFFFFF;line-height:1.2;">${escapeEmailHtml(OFFICIAL_PLATFORM_NAME)}</div>
                    <div style="font-family:Inter,Arial,sans-serif;font-size:12px;font-weight:500;color:${EMAIL_THEME_COLORS.accentBlue};margin-top:3px;letter-spacing:0.02em;">${escapeEmailHtml(OFFICIAL_PLATFORM_SLOGAN)}</div>
                  </td>
                  <td align="right" valign="middle" style="font-family:Inter,Arial,sans-serif;font-size:11px;font-weight:600;color:${EMAIL_THEME_COLORS.ctaEmerald};letter-spacing:0.04em;white-space:nowrap;">
                    AUTOMATED NOTICE
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Main Body Card -->
          <tr>
            <td class="swas-pad" style="padding:30px 28px;background-color:${EMAIL_THEME_COLORS.innerCardBg};">
              <div style="font-family:Inter,Arial,sans-serif;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${EMAIL_THEME_COLORS.accentPurple};margin-bottom:8px;">
                ${resolvedCategory}
              </div>
              <h1 style="margin:0 0 18px 0;font-family:Inter,Arial,sans-serif;font-size:22px;line-height:1.3;font-weight:700;color:${EMAIL_THEME_COLORS.primaryText};">
                ${escapeEmailHtml(resolvedTitle)}
              </h1>
              ${
                resolvedGreeting
                  ? `<p style="margin:0 0 14px 0;font-family:Inter,Arial,sans-serif;font-size:15px;font-weight:600;line-height:1.6;color:${EMAIL_THEME_COLORS.primaryText};">${resolvedGreeting}</p>`
                  : ''
              }
              <div style="font-family:Inter,Arial,sans-serif;font-size:15px;line-height:1.65;color:${EMAIL_THEME_COLORS.primaryText};">
                ${bodyBlockHtml}
              </div>
              ${detailTableHtml}
              ${ctaButtonHtml}
              ${securityCalloutHtml}
              ${whatsappBlockHtml}
              ${signatureBlockHtml}
            </td>
          </tr>
          <!-- Corporate Footer -->
          <tr>
            <td bgcolor="${EMAIL_THEME_COLORS.headerSlateBg}" style="background-color:${EMAIL_THEME_COLORS.headerSlateBg};padding:20px 28px;border-top:1px solid ${EMAIL_THEME_COLORS.headerCardBg};">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
                <tr>
                  <td style="font-family:Inter,Arial,sans-serif;font-size:12px;font-weight:700;color:#FFFFFF;padding-bottom:6px;">
                    ${escapeEmailHtml(OFFICIAL_PLATFORM_NAME)} &middot; <span style="color:${EMAIL_THEME_COLORS.ctaEmerald};font-weight:600;">${escapeEmailHtml(OFFICIAL_PLATFORM_SLOGAN)}</span>
                  </td>
                </tr>
                <tr>
                  <td style="font-family:Inter,Arial,sans-serif;font-size:12px;line-height:1.6;color:#94A3B8;padding-bottom:8px;">
                    ${resolvedFooter}
                  </td>
                </tr>
                <tr>
                  <td style="font-family:Inter,Arial,sans-serif;font-size:11px;line-height:1.6;color:#94A3B8;padding-bottom:6px;">
                    <strong>Automated System Notification:</strong> Please do not reply to this email for support tickets. Human customer support is handled via SWAS TASKS WhatsApp Support${whatsappInfo.configured ? ` (<a href="${escapeEmailHtml(whatsappInfo.href)}" target="_blank" rel="noopener noreferrer" style="color:${EMAIL_THEME_COLORS.ctaEmerald};text-decoration:underline;">Open WhatsApp Support</a>)` : ' inside your workspace'}.
                  </td>
                </tr>
                <tr>
                  <td style="font-family:Inter,Arial,sans-serif;font-size:11px;line-height:1.6;color:#64748B;">
                    Official Sender: <a href="mailto:${OFFICIAL_PLATFORM_EMAIL}" style="color:${EMAIL_THEME_COLORS.accentBlue};text-decoration:none;">${OFFICIAL_PLATFORM_EMAIL}</a>
                    &nbsp;|&nbsp;
                    Portal: <a href="${OFFICIAL_PLATFORM_URL}" target="_blank" rel="noopener noreferrer" style="color:${EMAIL_THEME_COLORS.accentBlue};text-decoration:none;">${OFFICIAL_PLATFORM_URL}</a><br />
                    &copy; ${new Date().getFullYear()} ${escapeEmailHtml(OFFICIAL_PLATFORM_NAME)}. Automated transactional security &amp; marketplace notification.
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function buildCorporateEmailPlainText(params: CorporateEmailTemplateInput): string {
  const vars = params.vars || {};
  const title = replaceTemplatePlaceholders(
    params.title || params.subject || 'Official Notification',
    vars,
    { escapeHtml: false }
  );
  const greeting = params.greeting
    ? replaceTemplatePlaceholders(params.greeting, vars, { escapeHtml: false })
    : '';
  const rawBody = params.bodyText
    ? replaceTemplatePlaceholders(params.bodyText, vars, { escapeHtml: false })
    : stripHtmlToText(
        replaceTemplatePlaceholders(params.bodyHtml || '', vars, { escapeHtml: false })
      );

  const safeCtaUrl = params.ctaUrl
    ? sanitizeEmailActionUrl(
        replaceTemplatePlaceholders(params.ctaUrl, vars, { escapeHtml: false })
      )
    : '';
  const ctaLabel = params.ctaLabel
    ? replaceTemplatePlaceholders(params.ctaLabel, vars, { escapeHtml: false })
    : '';

  const detailRows =
    params.detailRows && params.detailRows.length > 0
      ? params.detailRows
      : buildAutoDetailRowsFromVars(vars);

  const securityNote = params.securityNote
    ? replaceTemplatePlaceholders(params.securityNote, vars, { escapeHtml: false })
    : '';
  const footerText = replaceTemplatePlaceholders(
    params.footerText ||
      `Sent via ${OFFICIAL_PLATFORM_NAME} · Authorized Sender & Reply-To: ${OFFICIAL_REPLY_TO_EMAIL}`,
    vars,
    { escapeHtml: false }
  );

  const sections: string[] = [
    `${OFFICIAL_PLATFORM_NAME} — ${OFFICIAL_PLATFORM_SLOGAN}`,
    '============================================================',
    title,
    '',
  ];

  if (greeting) {
    sections.push(greeting, '');
  }
  if (rawBody) {
    sections.push(rawBody, '');
  }
  if (detailRows.length > 0) {
    sections.push(
      'Details:',
      ...detailRows.map((r) => `- ${r.label}: ${r.value}`),
      ''
    );
  }
  if (safeCtaUrl) {
    sections.push(`${ctaLabel || 'Open SWAS TASKS'}: ${safeCtaUrl}`, '');
  }
  if (securityNote) {
    sections.push(`Security Notice: ${securityNote}`, '');
  }
  const whatsappInfo = resolveSafeWhatsAppSupport(params.whatsappSupport);
  if (whatsappInfo.configured) {
    sections.push(
      `WhatsApp Customer Support (${whatsappInfo.displayLabel}): ${whatsappInfo.href}${whatsappInfo.hours ? ` (Hours: ${whatsappInfo.hours})` : ''}`,
      ''
    );
  }
  sections.push(
    '------------------------------------------------------------',
    footerText,
    'Automated System Notification: Please do not reply to this email for support inquiries. Human customer support is handled via SWAS TASKS WhatsApp Support.',
    `Official Sender: ${OFFICIAL_PLATFORM_EMAIL}`,
    `Platform Portal: ${OFFICIAL_PLATFORM_URL}`
  );

  return sections.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function buildFirebaseConsoleTemplateHtml(
  specOrId: FirebaseAuthTemplateSpec | FirebaseAuthTemplateSpec['id']
): string {
  const spec =
    typeof specOrId === 'string'
      ? FIREBASE_AUTH_EMAIL_TEMPLATES.find((t) => t.id === specOrId) ||
        FIREBASE_AUTH_EMAIL_TEMPLATES[0]
      : specOrId;

  const bodyHtml = spec.bodyParagraphs
    .map(
      (p) =>
        `<p style="margin:0 0 14px 0;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;font-size:15px;line-height:1.65;color:${EMAIL_THEME_COLORS.primaryText};">${escapeEmailHtml(p)}</p>`
    )
    .join('');

  // Keep %DISPLAY_NAME%, %EMAIL%, and %LINK% verbatim for Firebase Console substitution
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1.0" />
<title>${escapeEmailHtml(spec.subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:${EMAIL_THEME_COLORS.outerBodyBg};font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:${EMAIL_THEME_COLORS.primaryText};">
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${EMAIL_THEME_COLORS.outerBodyBg}" style="width:100%;background-color:${EMAIL_THEME_COLORS.outerBodyBg};margin:0;padding:24px 12px;">
    <tr>
      <td align="center" valign="top">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" bgcolor="${EMAIL_THEME_COLORS.innerCardBg}" style="width:100%;max-width:600px;background-color:${EMAIL_THEME_COLORS.innerCardBg};border:1px solid ${EMAIL_THEME_COLORS.borderLight};border-radius:10px;overflow:hidden;">
          <tr>
            <td height="4" bgcolor="${EMAIL_THEME_COLORS.ctaEmerald}" style="height:4px;line-height:4px;font-size:4px;background-color:${EMAIL_THEME_COLORS.ctaEmerald};">&nbsp;</td>
          </tr>
          <tr>
            <td bgcolor="${EMAIL_THEME_COLORS.headerDarkBg}" style="background-color:${EMAIL_THEME_COLORS.headerDarkBg};padding:24px 28px;color:#FFFFFF;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
                <tr>
                  <td width="44" valign="middle" style="padding-right:12px;">
                    <div style="width:38px;height:38px;line-height:38px;text-align:center;border-radius:8px;background-color:${EMAIL_THEME_COLORS.ctaEmerald};color:${EMAIL_THEME_COLORS.headerDarkBg};font-family:Inter,Arial,sans-serif;font-size:15px;font-weight:900;letter-spacing:0.04em;">ST</div>
                  </td>
                  <td valign="middle">
                    <div style="font-family:Inter,Arial,sans-serif;font-size:18px;font-weight:800;letter-spacing:0.06em;color:#FFFFFF;">${OFFICIAL_PLATFORM_NAME}</div>
                    <div style="font-family:Inter,Arial,sans-serif;font-size:12px;font-weight:500;color:${EMAIL_THEME_COLORS.accentBlue};margin-top:2px;">${OFFICIAL_PLATFORM_SLOGAN}</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:30px 28px;background-color:${EMAIL_THEME_COLORS.innerCardBg};">
              <div style="font-family:Inter,Arial,sans-serif;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${EMAIL_THEME_COLORS.accentPurple};margin-bottom:8px;">ACCOUNT AUTHENTICATION</div>
              <h1 style="margin:0 0 18px 0;font-family:Inter,Arial,sans-serif;font-size:22px;line-height:1.3;font-weight:700;color:${EMAIL_THEME_COLORS.primaryText};">${escapeEmailHtml(spec.heading)}</h1>
              <p style="margin:0 0 14px 0;font-family:Inter,Arial,sans-serif;font-size:15px;font-weight:600;line-height:1.6;color:${EMAIL_THEME_COLORS.primaryText};">${escapeEmailHtml(spec.greeting)}</p>
              ${bodyHtml}
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:24px 0 12px 0;">
                <tr>
                  <td align="left">
                    <a href="%LINK%" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:${EMAIL_THEME_COLORS.ctaEmerald};color:${EMAIL_THEME_COLORS.headerDarkBg};font-family:Inter,Arial,sans-serif;font-size:14px;font-weight:700;letter-spacing:0.02em;text-decoration:none;padding:14px 26px;border-radius:8px;">${escapeEmailHtml(spec.ctaLabel)}</a>
                  </td>
                </tr>
                <tr>
                  <td style="padding-top:14px;font-family:Inter,Arial,sans-serif;font-size:12px;line-height:1.6;color:${EMAIL_THEME_COLORS.secondaryText};word-break:break-all;">
                    If the button above does not work, copy and paste this direct link into your browser:<br />
                    <a href="%LINK%" style="color:#0284C7;text-decoration:underline;">%LINK%</a>
                  </td>
                </tr>
              </table>
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:20px 0 0 0;background-color:${EMAIL_THEME_COLORS.softSurface};border-left:4px solid ${EMAIL_THEME_COLORS.accentPurple};border-radius:4px;">
                <tr>
                  <td style="padding:14px 16px;font-family:Inter,Arial,sans-serif;font-size:13px;line-height:1.55;color:${EMAIL_THEME_COLORS.primaryText};">
                    ${escapeEmailHtml(spec.securityNotice)}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td bgcolor="${EMAIL_THEME_COLORS.headerSlateBg}" style="background-color:${EMAIL_THEME_COLORS.headerSlateBg};padding:20px 28px;color:#94A3B8;font-family:Inter,Arial,sans-serif;font-size:12px;line-height:1.6;">
              <strong style="color:#FFFFFF;">${OFFICIAL_PLATFORM_NAME}</strong> &middot; <span style="color:${EMAIL_THEME_COLORS.ctaEmerald};">${OFFICIAL_PLATFORM_SLOGAN}</span><br />
              ${escapeEmailHtml(spec.footerNote).replace(/\r?\n/g, '<br />')}<br />
              Support: <a href="mailto:${OFFICIAL_PLATFORM_EMAIL}" style="color:${EMAIL_THEME_COLORS.accentBlue};text-decoration:none;">${OFFICIAL_PLATFORM_EMAIL}</a> &middot;
              Portal: <a href="${OFFICIAL_PLATFORM_URL}" style="color:${EMAIL_THEME_COLORS.accentBlue};text-decoration:none;">${OFFICIAL_PLATFORM_URL}</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
