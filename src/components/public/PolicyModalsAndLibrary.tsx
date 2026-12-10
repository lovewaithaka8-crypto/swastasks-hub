import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  Printer,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  PolicyCategory,
  PolicyDocument,
  PolicyRevision,
} from '../../data/policies';
import { applyRouteSeo } from '../../lib/seo';

interface LoadedPolicyBundle {
  categories: PolicyCategory[];
  policies: PolicyDocument[];
  revisions: PolicyRevision[];
  findPolicyBySlug: (policies: PolicyDocument[], slug?: string | null) => PolicyDocument | null | undefined;
}

function localFindPolicy(
  policies: PolicyDocument[],
  slug?: string | null
): PolicyDocument | undefined {
  if (!slug) return undefined;
  const clean = slug.trim().toLowerCase();
  return policies.find(
    (p) => p.slug.toLowerCase() === clean || p.id.toLowerCase() === clean
  );
}

export function getPolicyStatusBadge(status: PolicyDocument['status']): {
  text: string;
  classes: string;
} {
  switch (status) {
    case 'updated':
      return {
        text: 'Updated',
        classes: 'text-[#1265c8] bg-[#e9f2ff] border-[#b7cff0]',
      };
    case 'draft':
      return {
        text: 'Draft',
        classes: 'text-[#9a6700] bg-[#fff8e6] border-[#f0d590]',
      };
    case 'archived':
      return {
        text: 'Archived',
        classes: 'text-[#5b6d85] bg-[#f1f4f9] border-[#dce5f0]',
      };
    default:
      return {
        text: 'Published',
        classes: 'text-[#15966b] bg-[#ebf9f4] border-[#b8e6d5]',
      };
  }
}

interface QuickPolicyModalProps {
  policy: PolicyDocument | null;
  onClose: () => void;
  onViewFullCentre?: (slug: string) => void;
}

export const QuickPolicyModal: React.FC<QuickPolicyModalProps> = ({
  policy,
  onClose,
  onViewFullCentre,
}) => {
  useEffect(() => {
    if (!policy) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [policy, onClose]);

  if (!policy) return null;
  const badge = getPolicyStatusBadge(policy.status);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0b203d]/65 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="policy-modal-title"
    >
      <div className="bg-white border border-[#dce5f0] rounded-[16px] shadow-[0_24px_64px_rgba(11,32,61,0.3)] max-w-3xl w-full max-h-[88vh] flex flex-col overflow-hidden">
        <div className="px-4 sm:px-6 py-4 border-b border-[#dce5f0] flex items-start justify-between gap-4 bg-[#f8fbff]">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-[#5b6d85] tabular-nums">
              <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${badge.classes}`}>
                {badge.text}
              </span>
              <span>Version {policy.version}</span>
              <span>&middot;</span>
              <span>Effective {policy.effectiveDate}</span>
              <span>&middot;</span>
              <span>{policy.categoryTitle}</span>
            </div>
            <h2
              id="policy-modal-title"
              className="mt-1.5 font-display text-[18px] sm:text-[20px] font-bold text-[#102b50]"
            >
              {policy.title}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close policy reader"
            className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-[9px] border border-[#dce5f0] text-[#42556f] hover:bg-[#e9f2ff] hover:text-[#1265c8] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-5">
          <p className="text-[14px] text-[#172b46] bg-[#f3f6fa] border border-[#dce5f0] rounded-[10px] p-4 leading-relaxed">
            {policy.summary}
          </p>

          {policy.pendingAdminReviewItems.length > 0 ? (
            <div className="p-4 rounded-[10px] bg-[#fffaf0] border border-[#eed497] space-y-1.5">
              <p className="text-[12px] font-semibold uppercase tracking-wide text-[#8a5d00]">
                Administrator Review Items
              </p>
              <p className="text-[13px] text-[#5c430d]">
                The items below are explicitly flagged pending final platform legal or business configuration:
              </p>
              <ul className="list-disc pl-5 text-[13px] text-[#5c430d] space-y-1">
                {policy.pendingAdminReviewItems.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {policy.sections.map((section) => (
            <section key={section.id} className="space-y-2">
              <h3 className="text-[16px] font-semibold text-[#102b50]">{section.heading}</h3>
              {section.paragraphs.map((para, idx) => (
                <p key={idx} className="text-[14px] text-[#2a3f5d] leading-relaxed">
                  {para}
                </p>
              ))}
              {section.bullets && section.bullets.length > 0 ? (
                <ul className="list-disc pl-5 space-y-1.5 text-[13px] text-[#2a3f5d] leading-relaxed">
                  {section.bullets.map((bullet, idx) => (
                    <li key={idx}>{bullet}</li>
                  ))}
                </ul>
              ) : null}
            </section>
          ))}
        </div>

        <div className="px-4 sm:px-6 py-4 border-t border-[#dce5f0] bg-[#f8fbff] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <span className="text-[12px] text-[#5b6d85]">
            SWAS TASKS Official Governance &middot; sswastasksorg@gmail.com
          </span>
          <div className="flex flex-wrap items-center gap-2.5">
            {onViewFullCentre ? (
              <button
                type="button"
                onClick={() => {
                  const slug = policy.slug;
                  onClose();
                  onViewFullCentre(slug);
                }}
                className="min-h-[40px] px-4 py-2 rounded-[9px] border border-[#dce5f0] bg-white text-[13px] font-semibold text-[#1265c8] hover:bg-[#e9f2ff] cursor-pointer"
              >
                Open in Policy Centre
              </button>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] px-4 py-2 rounded-[9px] border border-[#dce5f0] bg-white text-[13px] font-semibold text-[#172b46] hover:bg-[#f3f6fa] cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface PolicyLibraryPageProps {
  activeSlug: string | null;
  categories?: PolicyCategory[];
  policies?: PolicyDocument[];
  revisions?: PolicyRevision[];
  onOpenPolicy: (slug: string | null) => void;
}

export const PolicyLibraryPage: React.FC<PolicyLibraryPageProps> = ({
  activeSlug,
  categories: propCategories,
  policies: propPolicies,
  revisions: propRevisions,
  onOpenPolicy,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'updated'>('all');
  const [activeTab, setActiveTab] = useState<'library' | 'updates'>('library');
  const [loadedBundle, setLoadedBundle] = useState<LoadedPolicyBundle | null>(null);
  const [bundleLoading, setBundleLoading] = useState(
    !(propCategories && propPolicies && propRevisions)
  );

  useEffect(() => {
    if (propCategories && propPolicies && propRevisions) {
      setBundleLoading(false);
      return;
    }
    let active = true;
    setBundleLoading(true);
    import('../../data/policies')
      .then((mod) => {
        if (!active) return;
        setLoadedBundle({
          categories: mod.POLICY_CATEGORIES,
          policies: mod.POLICIES,
          revisions: mod.POLICY_REVISIONS,
          findPolicyBySlug: mod.findPolicyBySlug,
        });
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setBundleLoading(false);
      });
    return () => {
      active = false;
    };
  }, [propCategories, propPolicies, propRevisions]);

  const categories = propCategories ?? loadedBundle?.categories ?? [];
  const policies = propPolicies ?? loadedBundle?.policies ?? [];
  const revisions = propRevisions ?? loadedBundle?.revisions ?? [];
  const findPolicy = loadedBundle?.findPolicyBySlug ?? localFindPolicy;

  const activePolicy = useMemo(
    () => findPolicy(policies, activeSlug),
    [findPolicy, policies, activeSlug]
  );

  useEffect(() => {
    if (activePolicy) {
      applyRouteSeo({
        pathname: `/policies/${activePolicy.slug}`,
        policyTitle: activePolicy.title,
        policyDescription: activePolicy.summary,
        policyEffectiveDate: activePolicy.effectiveDate,
        policyUpdatedAt: activePolicy.lastUpdatedDate,
      });
    }
  }, [activePolicy]);

  const handlePolicyAnchor = (
    e: React.MouseEvent<HTMLAnchorElement>,
    slug: string | null
  ) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    onOpenPolicy(slug);
  };

  const countByCategory = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of policies) {
      map.set(p.categoryId, (map.get(p.categoryId) || 0) + 1);
    }
    return map;
  }, [policies]);

  const filteredPolicies = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return policies.filter((p) => {
      if (selectedCategory !== 'all' && p.categoryId !== selectedCategory) return false;
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (!q) return true;
      if (
        p.title.toLowerCase().includes(q) ||
        p.summary.toLowerCase().includes(q) ||
        p.categoryTitle.toLowerCase().includes(q) ||
        p.slug.toLowerCase().includes(q)
      ) {
        return true;
      }
      return p.sections.some(
        (s) =>
          s.heading.toLowerCase().includes(q) ||
          s.paragraphs.some((para) => para.toLowerCase().includes(q)) ||
          (s.bullets && s.bullets.some((b) => b.toLowerCase().includes(q)))
      );
    });
  }, [policies, selectedCategory, statusFilter, searchQuery]);

  const groupedPolicies = useMemo(() => {
    const map = new Map<string, PolicyDocument[]>();
    for (const p of filteredPolicies) {
      const list = map.get(p.categoryId) || [];
      list.push(p);
      map.set(p.categoryId, list);
    }
    return categories
      .map((cat) => ({ category: cat, items: map.get(cat.id) || [] }))
      .filter((entry) => entry.items.length > 0);
  }, [categories, filteredPolicies]);

  const featuredRevisions = useMemo(() => {
    return revisions
      .filter((r) =>
        [
          'terms-and-conditions',
          'privacy',
          'user-conduct',
          'earnings',
          'withdrawals',
          'appeals',
          'staff-conduct',
          'refund',
        ].includes(r.policyId)
      )
      .slice(0, 40);
  }, [revisions]);

  if (bundleLoading && policies.length === 0) {
    return (
      <div className="max-w-[1160px] mx-auto px-5 py-12">
        <div className="swas-card rounded-[14px] p-8 text-center space-y-2">
          <p className="text-[15px] font-semibold text-[#102b50]">
            Loading SWAS TASKS Policy Centre...
          </p>
          <p className="swas-desc">Fetching governance documents and version history.</p>
        </div>
      </div>
    );
  }

  if (activeSlug) {
    if (!activePolicy) {
      return (
        <div className="max-w-[960px] mx-auto px-5 py-12">
          <a
            href="/policies"
            onClick={(e) => handlePolicyAnchor(e, null)}
            className="inline-flex items-center gap-2 min-h-[40px] text-[14px] font-semibold text-[#1265c8] hover:text-[#0d4fa5]"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to SWAS TASKS Policy Centre
          </a>
          <div className="mt-6 swas-card rounded-[14px] p-6 sm:p-8 space-y-3">
            <h1 className="swas-heading-page">Policy Document Not Found</h1>
            <p className="swas-body">
              The requested policy document ({activeSlug}) is unavailable, drafted, or archived.
              Browse all active platform rules in the Policy Centre library.
            </p>
            <a
              href="/policies"
              onClick={(e) => handlePolicyAnchor(e, null)}
              className="inline-flex items-center min-h-[40px] px-4 py-2 rounded-[9px] swas-btn-primary swas-btn-text"
            >
              Browse All Policies
            </a>
          </div>
        </div>
      );
    }

    const badge = getPolicyStatusBadge(activePolicy.status);
    const policyRevs = revisions.filter((r) => r.policyId === activePolicy.id);
    const relatedDocs = activePolicy.relatedPolicySlugs
      .map((slug) => findPolicy(policies, slug))
      .filter((doc): doc is PolicyDocument => Boolean(doc));

    const scrollToSection = (sectionId: string) => {
      const el = document.getElementById(`sec-${sectionId}`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    return (
      <div className="max-w-[1160px] mx-auto px-5 py-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <nav
            aria-label="Policy breadcrumb"
            className="flex flex-wrap items-center gap-2 text-[13px] text-[#5b6d85]"
          >
            <a
              href="/policies"
              onClick={(e) => handlePolicyAnchor(e, null)}
              className="inline-flex items-center gap-1.5 min-h-[36px] font-semibold text-[#1265c8] hover:text-[#0d4fa5]"
            >
              <ArrowLeft className="w-4 h-4" />
              Policy Centre
            </a>
            <span aria-hidden="true">/</span>
            <span>{activePolicy.categoryTitle}</span>
            <span aria-hidden="true">/</span>
            <span className="text-[#172b46] font-medium">{activePolicy.title}</span>
          </nav>

          <button
            type="button"
            onClick={() => window.print()}
            className="no-print inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-[8px] border border-[#dce5f0] bg-white text-[13px] font-medium text-[#42556f] hover:text-[#1265c8] cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            Print Document
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <aside className="no-print lg:col-span-4 lg:sticky lg:top-24 space-y-4">
            <div className="swas-card rounded-[14px] p-5 space-y-3">
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5b6d85]">
                Table of Contents
              </p>
              <nav className="space-y-1">
                {activePolicy.sections.map((section) => (
                  <button
                    key={section.id}
                    type="button"
                    onClick={() => scrollToSection(section.id)}
                    className="w-full text-left px-2.5 py-1.5 rounded-[8px] text-[13px] text-[#42556f] hover:bg-[#e9f2ff] hover:text-[#1265c8] transition-colors cursor-pointer"
                  >
                    {section.heading}
                  </button>
                ))}
              </nav>
            </div>

            {relatedDocs.length > 0 ? (
              <div className="swas-card rounded-[14px] p-5 space-y-2.5">
                <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5b6d85]">
                  Related Policies
                </p>
                <div className="space-y-1.5">
                  {relatedDocs.map((rel) => (
                    <a
                      key={rel.id}
                      href={`/policies/${rel.slug}`}
                      onClick={(e) => handlePolicyAnchor(e, rel.slug)}
                      className="w-full flex items-center justify-between gap-2 min-h-[40px] px-2.5 py-2 rounded-[8px] bg-[#f8fbff] border border-[#e3ebf5] text-left text-[13px] font-medium text-[#172b46] hover:border-[#1265c8] hover:text-[#1265c8]"
                    >
                      <span className="truncate">{rel.title}</span>
                      <ChevronRight className="w-4 h-4 shrink-0 text-[#75869d]" />
                    </a>
                  ))}
                </div>
              </div>
            ) : null}
          </aside>

          <article className="lg:col-span-8 space-y-5">
            <div className="swas-card rounded-[16px] p-6 md:p-8 space-y-5">
              <div className="space-y-3 border-b border-[#dce5f0] pb-5">
                <div className="flex flex-wrap items-center gap-2 text-[12px] text-[#5b6d85] tabular-nums">
                  <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${badge.classes}`}>
                    {badge.text}
                  </span>
                  <span>Version {activePolicy.version}</span>
                  <span>&middot;</span>
                  <span>Effective: {activePolicy.effectiveDate}</span>
                  <span>&middot;</span>
                  <span>Last Updated: {activePolicy.lastUpdatedDate}</span>
                </div>
                <h1 className="font-display text-[26px] md:text-[30px] font-bold text-[#102b50] leading-tight">
                  {activePolicy.title}
                </h1>
                <p className="text-[15px] text-[#2a3f5d] leading-relaxed">
                  {activePolicy.summary}
                </p>
              </div>

              {activePolicy.pendingAdminReviewItems.length > 0 ? (
                <div className="p-4 rounded-[10px] bg-[#fffaf0] border border-[#eed497] space-y-1.5">
                  <p className="text-[12px] font-semibold uppercase tracking-wide text-[#8a5d00]">
                    Administrator Review Items
                  </p>
                  <ul className="list-disc pl-5 text-[13px] text-[#5c430d] space-y-1">
                    {activePolicy.pendingAdminReviewItems.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="space-y-6">
                {activePolicy.sections.map((section) => (
                  <section
                    key={section.id}
                    id={`sec-${section.id}`}
                    className="scroll-mt-24 space-y-2.5"
                  >
                    <h2 className="text-[17px] font-semibold text-[#102b50]">
                      {section.heading}
                    </h2>
                    {section.paragraphs.map((para, idx) => (
                      <p key={idx} className="text-[14px] text-[#2a3f5d] leading-relaxed">
                        {para}
                      </p>
                    ))}
                    {section.bullets && section.bullets.length > 0 ? (
                      <ul className="list-disc pl-5 space-y-1.5 text-[14px] text-[#2a3f5d] leading-relaxed">
                        {section.bullets.map((bullet, idx) => (
                          <li key={idx}>{bullet}</li>
                        ))}
                      </ul>
                    ) : null}
                  </section>
                ))}
              </div>

              <div className="pt-5 border-t border-[#dce5f0] space-y-3">
                <h3 className="text-[14px] font-semibold text-[#102b50]">
                  Document Version History
                </h3>
                {policyRevs.length === 0 ? (
                  <p className="text-[13px] text-[#5b6d85]">
                    Version {activePolicy.version} &middot; Effective {activePolicy.effectiveDate} &middot;{' '}
                    Initial published governance baseline.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {policyRevs.map((rev) => (
                      <div
                        key={rev.id}
                        className="p-3 rounded-[9px] bg-[#f8fbff] border border-[#dce5f0] text-[13px] space-y-1"
                      >
                        <div className="flex flex-wrap items-center gap-2 font-semibold text-[#102b50] tabular-nums">
                          <span>Version {rev.version}</span>
                          <span>&middot;</span>
                          <span>Effective {rev.effectiveDate}</span>
                          {rev.materialChange ? (
                            <span className="text-[#1265c8]">&middot; Material Change</span>
                          ) : null}
                        </div>
                        <p className="text-[#42556f]">{rev.changeReason}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </article>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1160px] mx-auto px-5 py-8 space-y-7">
      <div className="swas-card rounded-[16px] p-6 md:p-8 bg-gradient-to-br from-[#102b50] to-[#163a6b] text-white border-0">
        <div className="max-w-3xl space-y-3">
          <div className="flex items-center gap-2 text-[#a8cbff] text-[12px] font-semibold uppercase tracking-[0.08em]">
            <ShieldCheck className="w-4 h-4" />
            <span>SWAS TASKS Legal &amp; Governance</span>
          </div>
          <h1 className="font-display text-[26px] md:text-[32px] font-bold leading-tight text-white">
            Legal, Policies, Rules &amp; Compliance Centre
          </h1>
          <p className="text-[14px] md:text-[15px] text-[#dce7f5] leading-relaxed">
            Explore {policies.length} published governance documents across {categories.length}{' '}
            categories covering platform conduct, registration, tasks, financial centres,
            workplaces, fraud protection, appeals, privacy, staff oversight, and legal dispute
            resolution. Official compliance inquiries: sswastasksorg@gmail.com.
          </p>
          <div className="pt-2 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setActiveTab('library')}
              className={`px-4 py-2 rounded-[9px] text-[13px] font-semibold cursor-pointer ${
                activeTab === 'library'
                  ? 'bg-white text-[#102b50]'
                  : 'bg-white/15 text-white hover:bg-white/25'
              }`}
            >
              Policy Library ({policies.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('updates')}
              className={`px-4 py-2 rounded-[9px] text-[13px] font-semibold cursor-pointer ${
                activeTab === 'updates'
                  ? 'bg-white text-[#102b50]'
                  : 'bg-white/15 text-white hover:bg-white/25'
              }`}
            >
              Policy Updates &amp; Announcements
            </button>
          </div>
        </div>
      </div>

      {activeTab === 'updates' ? (
        <div className="swas-card rounded-[14px] p-6 space-y-4">
          <div className="flex items-center justify-between gap-3 border-b border-[#dce5f0] pb-4">
            <div>
              <h2 className="swas-heading-section">
                Recent Policy Updates &amp; Version Announcements
              </h2>
              <p className="swas-desc">
                Chronological publication log of policy revisions and newly effective governance
                standards.
              </p>
            </div>
          </div>

          <div className="divide-y divide-[#e3ebf5]">
            {featuredRevisions.map((rev) => (
              <div
                key={rev.id}
                className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-[12px] text-[#5b6d85] tabular-nums">
                    <span className="font-semibold text-[#1265c8]">v{rev.version}</span>
                    <span>&middot;</span>
                    <span>Effective {rev.effectiveDate}</span>
                    <span>&middot;</span>
                    <span>{rev.categoryTitle}</span>
                    {rev.requiresReacceptance ? (
                      <>
                        <span>&middot;</span>
                        <span className="text-[#9a6700] font-semibold">
                          Re-acceptance Required
                        </span>
                      </>
                    ) : null}
                  </div>
                  <p className="text-[15px] font-semibold text-[#102b50]">{rev.policyTitle}</p>
                  <p className="text-[13px] text-[#42556f]">{rev.changeReason}</p>
                </div>

                <a
                  href={`/policies/${rev.policyId}`}
                  onClick={(e) => handlePolicyAnchor(e, rev.policyId)}
                  className="inline-flex items-center justify-center min-h-[40px] px-3.5 py-2 rounded-[8px] border border-[#dce5f0] bg-[#f8fbff] text-[13px] font-semibold text-[#1265c8] hover:bg-[#e9f2ff] shrink-0"
                >
                  Read Policy
                </a>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <aside className="lg:col-span-4 space-y-3">
            <div className="swas-card rounded-[14px] p-4 space-y-3">
              <label className="block swas-label">Search All Policies</label>
              <div className="relative">
                <Search className="w-4 h-4 text-[#75869d] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search rules, fees, appeals, crypto..."
                  className="w-full pl-9 pr-3 py-2 swas-input bg-[#f8fbff] border border-[#dce5f0] rounded-[9px]"
                />
              </div>

              <div className="flex items-center gap-1.5 pt-1">
                {(['all', 'published', 'updated'] as const).map((status) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => setStatusFilter(status)}
                    className={`px-2.5 py-1 rounded-[7px] text-[12px] font-semibold capitalize cursor-pointer ${
                      statusFilter === status
                        ? 'bg-[#1265c8] text-white'
                        : 'bg-[#f3f6fa] text-[#42556f] hover:bg-[#e9f2ff]'
                    }`}
                  >
                    {status}
                  </button>
                ))}
              </div>
            </div>

            <div className="swas-card rounded-[14px] p-3 space-y-1">
              <button
                type="button"
                onClick={() => setSelectedCategory('all')}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-[9px] text-[13px] font-medium cursor-pointer ${
                  selectedCategory === 'all'
                    ? 'bg-[#e9f2ff] text-[#1265c8] font-semibold'
                    : 'text-[#42556f] hover:bg-[#f3f6fa]'
                }`}
              >
                <span>All Categories</span>
                <span className="tabular-nums text-[12px]">{policies.length}</span>
              </button>

              {categories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setSelectedCategory(cat.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-[9px] text-left text-[13px] font-medium cursor-pointer ${
                    selectedCategory === cat.id
                      ? 'bg-[#e9f2ff] text-[#1265c8] font-semibold'
                      : 'text-[#42556f] hover:bg-[#f3f6fa]'
                  }`}
                >
                  <span className="truncate">
                    {cat.code}. {cat.title}
                  </span>
                  <span className="tabular-nums text-[12px] shrink-0">
                    {countByCategory.get(cat.id) || 0}
                  </span>
                </button>
              ))}
            </div>
          </aside>

          <div className="lg:col-span-8 space-y-6">
            {groupedPolicies.length === 0 ? (
              <div className="swas-card rounded-[14px] p-8 text-center space-y-2">
                <p className="text-[15px] font-semibold text-[#102b50]">
                  No matching policies found
                </p>
                <p className="swas-desc">
                  Try clearing your search keywords or switching category filters.
                </p>
              </div>
            ) : (
              groupedPolicies.map(({ category, items }) => (
                <section
                  key={category.id}
                  className="swas-card rounded-[14px] p-5 md:p-6 space-y-4"
                >
                  <div className="border-b border-[#dce5f0] pb-3">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="swas-heading-section">
                        {category.code}. {category.title}
                      </h2>
                      <span className="text-[12px] font-medium text-[#5b6d85] tabular-nums">
                        {items.length} {items.length === 1 ? 'document' : 'documents'}
                      </span>
                    </div>
                    <p className="mt-1 swas-desc">{category.description}</p>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {items.map((policy) => {
                      const badge = getPolicyStatusBadge(policy.status);
                      return (
                        <a
                          key={policy.id}
                          href={`/policies/${policy.slug}`}
                          onClick={(e) => handlePolicyAnchor(e, policy.slug)}
                          className="text-left p-4 rounded-[11px] border border-[#dce5f0] bg-[#fcfdff] hover:border-[#1265c8] hover:bg-[#f7fbff] transition-colors flex flex-col justify-between gap-2.5"
                        >
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2 text-[11px] text-[#5b6d85] tabular-nums">
                              <span
                                className={`px-1.5 py-0.5 rounded border font-semibold ${badge.classes}`}
                              >
                                {badge.text}
                              </span>
                              <span>
                                v{policy.version} &middot; {policy.effectiveDate}
                              </span>
                            </div>
                            <h3 className="text-[14px] font-semibold text-[#102b50] leading-snug">
                              {policy.title}
                            </h3>
                            <p className="text-[12px] text-[#5b6d85] line-clamp-2 leading-relaxed">
                              {policy.summary}
                            </p>
                          </div>

                          <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#1265c8]">
                            Read full policy <ChevronRight className="w-3.5 h-3.5" />
                          </span>
                        </a>
                      );
                    })}
                  </div>
                </section>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
