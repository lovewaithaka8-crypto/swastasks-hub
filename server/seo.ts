import type { Request } from 'express';
import {
  OFFICIAL_PLATFORM_EMAIL,
  OFFICIAL_PLATFORM_NAME,
  OFFICIAL_PLATFORM_URL,
  OFFICIAL_PUBLIC_URL,
} from '../src/config/platformIdentity.ts';
import { POLICIES, findPolicyBySlug } from '../src/data/policies.ts';
import { serverConfig } from './config.ts';

export interface RouteSeoMetadata {
  title: string;
  description: string;
  canonicalPath: string;
  robots: string;
  isPrivate: boolean;
  ogType: 'website' | 'article';
  jsonLd: Record<string, unknown> | Array<Record<string, unknown>>;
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
  '/api',
];

export function normalizePathname(rawPath: string): string {
  const withoutQuery = (rawPath || '/').split('?')[0].split('#')[0] || '/';
  const cleaned = withoutQuery.replace(/\/+$/, '');
  return cleaned || '/';
}

export function isPrivatePath(rawPath: string): boolean {
  const pathname = normalizePathname(rawPath).toLowerCase();
  return PRIVATE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export function resolvePublicBaseUrl(req?: Request): string {
  const configuredPublic = (serverConfig.publicWebsiteUrl || '').trim();
  if (configuredPublic) {
    try {
      return new URL(configuredPublic).origin;
    } catch {
      // ignore invalid URL
    }
  }

  if (req) {
    const forwardedHost = req.headers['x-forwarded-host'];
    const hostHeader = Array.isArray(forwardedHost)
      ? forwardedHost[0]
      : forwardedHost || req.headers.host || '';
    const cleanHost = String(hostHeader).split(',')[0].trim();
    if (cleanHost) {
      const forwardedProto = req.headers['x-forwarded-proto'];
      const protoRaw = Array.isArray(forwardedProto)
        ? forwardedProto[0]
        : forwardedProto || req.protocol || '';
      const isLocal =
        cleanHost.startsWith('localhost') ||
        cleanHost.startsWith('127.0.0.1') ||
        cleanHost.startsWith('0.0.0.0');
      const proto = protoRaw
        ? String(protoRaw).split(',')[0].trim()
        : isLocal
        ? 'http'
        : 'https';
      return `${proto}://${cleanHost}`;
    }
  }

  return OFFICIAL_PLATFORM_URL || OFFICIAL_PUBLIC_URL;
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function getRouteSeoMetadata(rawPath: string, baseUrl: string): RouteSeoMetadata {
  const pathname = normalizePathname(rawPath);
  const lower = pathname.toLowerCase();

  if (isPrivatePath(pathname)) {
    return {
      title: `${OFFICIAL_PLATFORM_NAME} – Central Control Centre`,
      description: `Private account workspace and operations portal for ${OFFICIAL_PLATFORM_NAME}.`,
      canonicalPath: pathname,
      robots: 'noindex, nofollow, noarchive',
      isPrivate: true,
      ogType: 'website',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: `${OFFICIAL_PLATFORM_NAME} Workspace`,
        url: `${baseUrl}${pathname}`,
      },
    };
  }

  const orgSchema = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: OFFICIAL_PLATFORM_NAME,
    url: baseUrl,
    email: OFFICIAL_PLATFORM_EMAIL,
    sameAs: [OFFICIAL_PLATFORM_URL, OFFICIAL_PUBLIC_URL].filter(Boolean),
    description:
      'Two-sided task marketplace connecting clients and independent workers in Kenya and East Africa with structured bidding, assignment oversight, and verified KES payouts.',
  };

  const websiteSchema = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: OFFICIAL_PLATFORM_NAME,
    url: baseUrl,
    potentialAction: {
      '@type': 'SearchAction',
      target: `${baseUrl}/tasks?q={search_term_string}`,
      'query-input': 'required name=search_term_string',
    },
  };

  if (lower === '/about') {
    return {
      title: `About ${OFFICIAL_PLATFORM_NAME} – Task Marketplace & KES Financial Governance`,
      description:
        'Learn how SWAS TASKS separates client and worker workspaces, verifies task deliverables, and tracks Kenyan Shilling (KES) payouts cleanly.',
      canonicalPath: '/about',
      robots: 'index, follow',
      isPrivate: false,
      ogType: 'website',
      jsonLd: [
        orgSchema,
        {
          '@context': 'https://schema.org',
          '@type': 'AboutPage',
          name: `About ${OFFICIAL_PLATFORM_NAME}`,
          url: `${baseUrl}/about`,
        },
      ],
    };
  }

  if (lower === '/how' || lower === '/how-it-works') {
    return {
      title: `How ${OFFICIAL_PLATFORM_NAME} Works – Four-Stage Task & Bidding Workflow`,
      description:
        'See how clients post structured task briefs, workers submit KES bids, assignments complete delivery review, and payouts settle transparently.',
      canonicalPath: '/how-it-works',
      robots: 'index, follow',
      isPrivate: false,
      ogType: 'website',
      jsonLd: [
        orgSchema,
        {
          '@context': 'https://schema.org',
          '@type': 'WebPage',
          name: `How ${OFFICIAL_PLATFORM_NAME} Works`,
          url: `${baseUrl}/how-it-works`,
        },
      ],
    };
  }

  if (lower === '/tasks' || lower.startsWith('/tasks/') || lower === '/categories') {
    const isTaskDetail = lower.startsWith('/tasks/');
    return {
      title: isTaskDetail
        ? `Task Details & Open Briefs | ${OFFICIAL_PLATFORM_NAME} Marketplace`
        : `Browse Open Tasks in KES | ${OFFICIAL_PLATFORM_NAME} Marketplace`,
      description:
        'Explore live open tasks across Data & Research, Content & Copywriting, Design & Media, QA & Testing, Field Errands, and Web & Technical work in Kenya.',
      canonicalPath: isTaskDetail ? pathname : '/tasks',
      robots: 'index, follow',
      isPrivate: false,
      ogType: 'website',
      jsonLd: [
        orgSchema,
        websiteSchema,
        {
          '@context': 'https://schema.org',
          '@type': 'CollectionPage',
          name: 'Open Tasks Marketplace',
          url: `${baseUrl}${isTaskDetail ? pathname : '/tasks'}`,
        },
      ],
    };
  }

  if (lower === '/contact' || lower === '/support') {
    return {
      title: `Contact ${OFFICIAL_PLATFORM_NAME} Support | Official Help & Operations`,
      description: `Reach official ${OFFICIAL_PLATFORM_NAME} support at ${OFFICIAL_PLATFORM_EMAIL} for marketplace, billing, and verification inquiries.`,
      canonicalPath: '/contact',
      robots: 'index, follow',
      isPrivate: false,
      ogType: 'website',
      jsonLd: [
        orgSchema,
        {
          '@context': 'https://schema.org',
          '@type': 'ContactPage',
          name: `Contact ${OFFICIAL_PLATFORM_NAME}`,
          url: `${baseUrl}/contact`,
        },
      ],
    };
  }

  if (lower === '/policies') {
    return {
      title: `Policies, Legal & Compliance Centre | ${OFFICIAL_PLATFORM_NAME}`,
      description:
        'Review SWAS TASKS marketplace rules, user conduct standards, privacy policy, refund governance, earnings, and KES withdrawal compliance documents.',
      canonicalPath: '/policies',
      robots: 'index, follow',
      isPrivate: false,
      ogType: 'website',
      jsonLd: [
        orgSchema,
        {
          '@context': 'https://schema.org',
          '@type': 'CollectionPage',
          name: 'Policies & Legal Governance Centre',
          url: `${baseUrl}/policies`,
        },
      ],
    };
  }

  const shortcutSlugMap: Record<string, string> = {
    '/terms': 'terms-and-conditions',
    '/privacy': 'privacy',
    '/refund': 'refund',
    '/guidelines': 'user-conduct',
  };
  const policyLookup =
    shortcutSlugMap[lower] ||
    (lower.startsWith('/policies/') ? decodeURIComponent(pathname.slice('/policies/'.length)) : '');

  if (policyLookup) {
    const doc = findPolicyBySlug(POLICIES, policyLookup);
    if (doc && (doc.status === 'published' || doc.status === 'updated')) {
      return {
        title: `${doc.title} | ${OFFICIAL_PLATFORM_NAME} Policies`,
        description: doc.summary.slice(0, 160),
        canonicalPath: `/policies/${doc.slug}`,
        robots: 'index, follow',
        isPrivate: false,
        ogType: 'article',
        jsonLd: [
          orgSchema,
          {
            '@context': 'https://schema.org',
            '@type': 'Article',
            headline: doc.title,
            description: doc.summary,
            dateModified: doc.lastUpdatedDate,
            datePublished: doc.effectiveDate,
            author: {
              '@type': 'Organization',
              name: OFFICIAL_PLATFORM_NAME,
            },
            publisher: {
              '@type': 'Organization',
              name: OFFICIAL_PLATFORM_NAME,
            },
            mainEntityOfPage: `${baseUrl}/policies/${doc.slug}`,
          },
        ],
      };
    }

    return {
      title: `Policy Not Found | ${OFFICIAL_PLATFORM_NAME}`,
      description: 'Requested SWAS TASKS governance document could not be found.',
      canonicalPath: '/policies',
      robots: 'noindex, follow',
      isPrivate: false,
      ogType: 'website',
      jsonLd: orgSchema,
    };
  }

  // Default Home (/)
  return {
    title: `${OFFICIAL_PLATFORM_NAME} – Hire Reliable Talent & Bid on Tasks in KES`,
    description:
      'SWAS TASKS is a two-sided Kenyan task marketplace connecting project clients and independent workers with competitive KES bidding, assignment tracking, and verified payouts.',
    canonicalPath: '/',
    robots: 'index, follow',
    isPrivate: false,
    ogType: 'website',
    jsonLd: [orgSchema, websiteSchema],
  };
}

export function generateRobotsTxt(baseUrl: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return [
    'User-agent: *',
    'Allow: /',
    'Allow: /about',
    'Allow: /how-it-works',
    'Allow: /tasks',
    'Allow: /policies',
    'Allow: /contact',
    'Disallow: /client',
    'Disallow: /client/',
    'Disallow: /worker',
    'Disallow: /worker/',
    'Disallow: /control-centre',
    'Disallow: /control-centre/',
    'Disallow: /staff',
    'Disallow: /staff/',
    'Disallow: /login',
    'Disallow: /forgot-password',
    'Disallow: /register',
    'Disallow: /signup',
    'Disallow: /join',
    'Disallow: /join/',
    'Disallow: /invitation',
    'Disallow: /invitation/',
    'Disallow: /verify-email',
    'Disallow: /auth',
    'Disallow: /__/auth',
    'Disallow: /api',
    'Disallow: /api/',
    '',
    `Sitemap: ${cleanBase}/sitemap.xml`,
    '',
  ].join('\n');
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function generateSitemapXml(baseUrl: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const today = new Date().toISOString().slice(0, 10);

  const staticRoutes: Array<{ path: string; changefreq: string; priority: string; lastmod: string }> = [
    { path: '/', changefreq: 'daily', priority: '1.0', lastmod: today },
    { path: '/tasks', changefreq: 'hourly', priority: '0.9', lastmod: today },
    { path: '/how-it-works', changefreq: 'monthly', priority: '0.8', lastmod: today },
    { path: '/about', changefreq: 'monthly', priority: '0.8', lastmod: today },
    { path: '/policies', changefreq: 'weekly', priority: '0.7', lastmod: today },
    { path: '/contact', changefreq: 'monthly', priority: '0.6', lastmod: today },
  ];

  const policyRoutes = POLICIES.filter(
    (p) => p.status === 'published' || p.status === 'updated'
  ).map((p) => ({
    path: `/policies/${encodeURIComponent(p.slug)}`,
    changefreq: 'monthly',
    priority: '0.5',
    lastmod: /^\d{4}-\d{2}-\d{2}$/.test(p.lastUpdatedDate) ? p.lastUpdatedDate : today,
  }));

  const entries = [...staticRoutes, ...policyRoutes]
    .map(
      (item) =>
        `  <url>\n    <loc>${escapeXml(`${cleanBase}${item.path}`)}</loc>\n    <lastmod>${escapeXml(item.lastmod)}</lastmod>\n    <changefreq>${item.changefreq}</changefreq>\n    <priority>${item.priority}</priority>\n  </url>`
    )
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    entries,
    '</urlset>',
    '',
  ].join('\n');
}

export function injectRouteSeoHtml(html: string, urlPath: string, baseUrl: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const meta = getRouteSeoMetadata(urlPath, cleanBase);
  const canonicalUrl = `${cleanBase}${meta.canonicalPath}`;
  const ogImageUrl = `${cleanBase}/assets/images/hero_marketplace_workspace_1795470718131.jpg`;
  const jsonLdString = JSON.stringify(meta.jsonLd).replace(/</g, '\\u003c');

  let updated = html;

  updated = updated.replace(
    /<title>[\s\S]*?<\/title>/i,
    `<title>${escapeText(meta.title)}</title>`
  );

  const metaTagsBlock = [
    `<meta name="description" content="${escapeAttr(meta.description)}" />`,
    `<meta name="robots" content="${escapeAttr(meta.robots)}" />`,
    `<link rel="canonical" href="${escapeAttr(canonicalUrl)}" />`,
    `<meta property="og:title" content="${escapeAttr(meta.title)}" />`,
    `<meta property="og:description" content="${escapeAttr(meta.description)}" />`,
    `<meta property="og:type" content="${meta.ogType}" />`,
    `<meta property="og:url" content="${escapeAttr(canonicalUrl)}" />`,
    `<meta property="og:site_name" content="${escapeAttr(OFFICIAL_PLATFORM_NAME)}" />`,
    `<meta property="og:image" content="${escapeAttr(ogImageUrl)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeAttr(meta.title)}" />`,
    `<meta name="twitter:description" content="${escapeAttr(meta.description)}" />`,
    `<meta name="twitter:image" content="${escapeAttr(ogImageUrl)}" />`,
    `<script id="swas-jsonld" type="application/ld+json">${jsonLdString}</script>`,
  ].join('\n    ');

  // Remove any static fallback tags before injecting clean route-specific metadata
  updated = updated
    .replace(/\s*<meta\s+name="description"[^>]*>/gi, '')
    .replace(/\s*<meta\s+name="robots"[^>]*>/gi, '')
    .replace(/\s*<link\s+rel="canonical"[^>]*>/gi, '')
    .replace(/\s*<meta\s+property="og:(?:title|description|type|url|site_name|image)"[^>]*>/gi, '')
    .replace(/\s*<meta\s+name="twitter:(?:card|title|description|image)"[^>]*>/gi, '')
    .replace(/\s*<script[^>]*id="swas-jsonld"[^>]*>[\s\S]*?<\/script>/gi, '');

  updated = updated.replace(/<\/head>/i, `    ${metaTagsBlock}\n  </head>`);
  return updated;
}
