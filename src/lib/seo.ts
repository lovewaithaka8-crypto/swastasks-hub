import {
  OFFICIAL_PLATFORM_EMAIL,
  OFFICIAL_PLATFORM_NAME,
  OFFICIAL_PLATFORM_URL,
  OFFICIAL_PUBLIC_URL,
} from '../config/platformIdentity.ts';

export interface ClientSeoInput {
  pathname: string;
  siteName?: string;
  tagline?: string;
  officialEmail?: string;
  policyTitle?: string;
  policyDescription?: string;
  policyUpdatedAt?: string;
  policyEffectiveDate?: string;
}

const PRIVATE_PREFIXES = [
  '/client',
  '/worker',
  '/control-centre',
  '/staff',
  '/login',
  '/forgot-password',
  '/register',
  '/signup',
  '/join',
  '/invitation',
  '/verify-email',
  '/auth',
  '/__/auth',
  '/u',
  '/proposals',
  '/assignments',
  '/documents',
  '/disputes',
  '/api',
];

function normalizePath(raw: string): string {
  const withoutQuery = (raw || '/').split('?')[0].split('#')[0] || '/';
  const cleaned = withoutQuery.replace(/\/+$/, '');
  return cleaned || '/';
}

export function isPrivateClientRoute(rawPath: string): boolean {
  const lower = normalizePath(rawPath).toLowerCase();
  return PRIVATE_PREFIXES.some(
    (prefix) => lower === prefix || lower.startsWith(`${prefix}/`)
  );
}

function upsertMeta(attr: 'name' | 'property', key: string, content: string): void {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonical(href: string): void {
  let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', href);
}

function upsertJsonLd(payload: Record<string, unknown> | Array<Record<string, unknown>>): void {
  let script = document.head.querySelector<HTMLScriptElement>('script#swas-jsonld');
  if (!script) {
    script = document.createElement('script');
    script.id = 'swas-jsonld';
    script.type = 'application/ld+json';
    document.head.appendChild(script);
  }
  script.textContent = JSON.stringify(payload);
}

function formatSlugLabel(slug: string): string {
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function applyRouteSeo(input: ClientSeoInput): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  const pathname = normalizePath(input.pathname);
  const lower = pathname.toLowerCase();
  const baseUrl = window.location.origin || OFFICIAL_PLATFORM_URL;
  const siteName = (input.siteName || OFFICIAL_PLATFORM_NAME).trim() || OFFICIAL_PLATFORM_NAME;
  const officialEmail =
    (input.officialEmail || OFFICIAL_PLATFORM_EMAIL).trim() || OFFICIAL_PLATFORM_EMAIL;
  const ogImageUrl = `${baseUrl}/assets/images/hero_marketplace_workspace_1795470718131.jpg`;

  if (isPrivateClientRoute(pathname)) {
    let title = `${siteName} – Workspace`;
    let description = `Private authenticated workspace on ${siteName}.`;
    if (lower.startsWith('/client')) {
      title = `Client Workspace | ${siteName}`;
      description = 'Manage client task briefs, worker bids, assignments, and KES payouts.';
    } else if (lower.startsWith('/worker')) {
      title = `Worker Workspace | ${siteName}`;
      description = 'Discover tasks, submit proposals, upload deliverables, and track KES earnings.';
    } else if (lower.startsWith('/control-centre') || lower.startsWith('/staff')) {
      title = `${siteName} – Central Control Centre`;
      description = 'Private central administration backend and operations control platform.';
    } else if (lower === '/login' || lower === '/forgot-password') {
      title = lower === '/forgot-password' ? `Reset Password | ${siteName}` : `Sign In | ${siteName}`;
      description = `Sign in securely to your ${siteName} client, worker, or staff account.`;
    } else if (lower === '/register' || lower === '/signup') {
      title = `Create Account | ${siteName}`;
      description = `Register as a Client or Worker on ${siteName}.`;
    } else if (lower.startsWith('/join') || lower.startsWith('/invitation')) {
      title = `Accept Invitation | ${siteName}`;
      description = `Complete your invited account onboarding on ${siteName}.`;
    } else if (lower === '/verify-email') {
      title = `Email Verification | ${siteName}`;
      description = `Confirm your ${siteName} email address to unlock your workspace.`;
    } else if (lower.startsWith('/auth') || lower.startsWith('/__/auth')) {
      title = `Account Security Verification | ${siteName}`;
      description = `Verify your email address or reset your ${siteName} password.`;
    } else if (lower.startsWith('/assignments')) {
      title = `Assignment Delivery Workspace | ${siteName}`;
      description = `Collaborate on task deliverables, file versions, and milestone reviews on ${siteName}.`;
    } else if (lower.startsWith('/proposals')) {
      title = `Task Proposal Details | ${siteName}`;
      description = `Inspect task proposal details and allocation status on ${siteName}.`;
    } else if (lower.startsWith('/documents')) {
      title = `Protected Document Viewer | ${siteName}`;
      description = `Secure authenticated document preview and download on ${siteName}.`;
    } else if (lower.startsWith('/disputes')) {
      title = `Dispute Resolution Record | ${siteName}`;
      description = `Authorized dispute evidence and resolution status on ${siteName}.`;
    } else if (lower.startsWith('/u/')) {
      title = `Resolving Universal Link | ${siteName}`;
      description = `Cross-browser universal destination resolution on ${siteName}.`;
    }

    document.title = title;
    upsertMeta('name', 'description', description);
    upsertMeta('name', 'robots', 'noindex, nofollow, noarchive');
    upsertCanonical(`${baseUrl}${pathname}`);
    upsertMeta('property', 'og:title', title);
    upsertMeta('property', 'og:description', description);
    upsertMeta('property', 'og:type', 'website');
    upsertMeta('property', 'og:url', `${baseUrl}${pathname}`);
    upsertMeta('name', 'twitter:title', title);
    upsertMeta('name', 'twitter:description', description);
    return;
  }

  const orgSchema = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: siteName,
    url: baseUrl,
    email: officialEmail,
    sameAs: [OFFICIAL_PLATFORM_URL, OFFICIAL_PUBLIC_URL].filter(Boolean),
  };

  let title = `${siteName} – Hire Reliable Talent & Bid on Tasks in KES`;
  let description =
    (input.tagline || '').trim() ||
    'SWAS TASKS connects project clients and independent workers across Kenya with structured bidding, deliverable tracking, and verified KES payouts.';
  let canonicalPath = '/';
  let ogType: 'website' | 'article' = 'website';
  let jsonLd: Record<string, unknown> | Array<Record<string, unknown>> = [
    orgSchema,
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: siteName,
      url: baseUrl,
      potentialAction: {
        '@type': 'SearchAction',
        target: `${baseUrl}/tasks?q={search_term_string}`,
        'query-input': 'required name=search_term_string',
      },
    },
  ];

  if (lower === '/about') {
    title = `About ${siteName} – Role-Isolated Task Marketplace`;
    description =
      'Learn how SWAS TASKS separates client and worker workspaces, verifies deliverables, and maintains transparent KES ledger governance.';
    canonicalPath = '/about';
    jsonLd = [
      orgSchema,
      { '@context': 'https://schema.org', '@type': 'AboutPage', name: title, url: `${baseUrl}/about` },
    ];
  } else if (lower === '/how' || lower === '/how-it-works') {
    title = `How ${siteName} Works – Four-Stage Task Workflow`;
    description =
      'Explore the four-stage SWAS TASKS workflow from brief publication and competitive bidding to assignment completion and KES settlement.';
    canonicalPath = '/how-it-works';
    jsonLd = [
      orgSchema,
      { '@context': 'https://schema.org', '@type': 'WebPage', name: title, url: `${baseUrl}/how-it-works` },
    ];
  } else if (lower === '/tasks' || lower.startsWith('/tasks/') || lower === '/categories') {
    const isTaskDetail = lower.startsWith('/tasks/');
    title = isTaskDetail
      ? `Task Details & Open Briefs | ${siteName}`
      : `Browse Open Tasks in KES | ${siteName}`;
    description =
      'Search live open client tasks across Data & Research, Copywriting, Design, QA Testing, Field Errands, and Web Technical categories.';
    canonicalPath = isTaskDetail ? pathname : '/tasks';
    jsonLd = [
      orgSchema,
      { '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, url: `${baseUrl}${canonicalPath}` },
    ];
  } else if (lower === '/contact' || lower === '/support' || lower === '/support-portal') {
    title = `${siteName} Customer Support Portal`;
    description = `Access live phone, WhatsApp support, FAQs, and ticket tracking in the ${siteName} Customer Support Portal.`;
    canonicalPath = lower === '/support-portal' ? '/support-portal' : '/contact';
    jsonLd = [
      orgSchema,
      { '@context': 'https://schema.org', '@type': 'ContactPage', name: title, url: `${baseUrl}${canonicalPath}` },
    ];
  } else if (lower === '/policies') {
    title = `Policies, Rules & Legal Governance Centre | ${siteName}`;
    description =
      'Browse published SWAS TASKS marketplace rules, privacy protections, refund policies, user conduct, and KES payout governance.';
    canonicalPath = '/policies';
    jsonLd = [
      orgSchema,
      { '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, url: `${baseUrl}/policies` },
    ];
  } else if (
    lower.startsWith('/policies/') ||
    lower === '/terms' ||
    lower === '/privacy' ||
    lower === '/refund' ||
    lower === '/guidelines'
  ) {
    const slugMap: Record<string, string> = {
      '/terms': 'terms-and-conditions',
      '/privacy': 'privacy',
      '/refund': 'refund',
      '/guidelines': 'user-conduct',
    };
    const slug = slugMap[lower] || decodeURIComponent(pathname.slice('/policies/'.length));
    const readable = input.policyTitle || formatSlugLabel(slug);
    title = `${readable} | ${siteName} Policies`;
    description = (
      input.policyDescription ||
      `Official ${readable} governance policy published by ${siteName}.`
    ).slice(0, 160);
    canonicalPath = `/policies/${slug}`;
    ogType = 'article';
    jsonLd = [
      orgSchema,
      {
        '@context': 'https://schema.org',
        '@type': 'Article',
        headline: readable,
        description,
        dateModified: input.policyUpdatedAt,
        datePublished: input.policyEffectiveDate,
        author: { '@type': 'Organization', name: siteName },
        mainEntityOfPage: `${baseUrl}${canonicalPath}`,
      },
    ];
  }

  const canonicalUrl = `${baseUrl}${canonicalPath}`;
  document.title = title;
  upsertMeta('name', 'description', description);
  upsertMeta('name', 'robots', 'index, follow');
  upsertCanonical(canonicalUrl);
  upsertMeta('property', 'og:title', title);
  upsertMeta('property', 'og:description', description);
  upsertMeta('property', 'og:type', ogType);
  upsertMeta('property', 'og:url', canonicalUrl);
  upsertMeta('property', 'og:site_name', siteName);
  upsertMeta('property', 'og:image', ogImageUrl);
  upsertMeta('name', 'twitter:card', 'summary_large_image');
  upsertMeta('name', 'twitter:title', title);
  upsertMeta('name', 'twitter:description', description);
  upsertMeta('name', 'twitter:image', ogImageUrl);
  upsertJsonLd(jsonLd);
}
