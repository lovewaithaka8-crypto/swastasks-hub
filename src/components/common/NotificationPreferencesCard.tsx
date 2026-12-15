import React, { useEffect, useState } from 'react';
import { Bell, CheckCircle2, Lock, Mail, Save, ShieldCheck } from 'lucide-react';
import {
  fetchUserEmailPreferences,
  updateUserEmailPreferences,
} from '../../services/firestoreService';
import type { EmailPreferenceRecord } from '../../types/admin';

interface NotificationPreferencesCardProps {
  role: 'client' | 'worker';
}

const MANDATORY_ALERTS = [
  'Account Verification & Login Alerts',
  'Password Reset & Email Change Security',
  'Job Assignments, Portal Updates & Submissions',
  'Wallet Deposits, Approvals & Withdrawals',
];

export function NotificationPreferencesCard({ role }: NotificationPreferencesCardProps) {
  const [prefs, setPrefs] = useState<EmailPreferenceRecord | null>(null);
  const [taskRecommendations, setTaskRecommendations] = useState(true);
  const [platformAnnouncements, setPlatformAnnouncements] = useState(true);
  const [promotionalEmails, setPromotionalEmails] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchUserEmailPreferences()
      .then((res) => {
        if (!active) return;
        setPrefs(res.preferences);
        setTaskRecommendations(res.preferences.taskRecommendations);
        setPlatformAnnouncements(res.preferences.platformAnnouncements);
        setPromotionalEmails(res.preferences.promotionalEmails);
      })
      .catch((err) => {
        if (!active) return;
        setNotice({
          type: 'err',
          text: err instanceof Error ? err.message : 'Unable to load email notification preferences.',
        });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      const res = await updateUserEmailPreferences({
        taskRecommendations,
        platformAnnouncements,
        promotionalEmails,
      });
      setPrefs(res.preferences);
      setNotice({
        type: 'ok',
        text: 'SWAS MAIL notification preferences saved.',
      });
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update notification preferences.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSave} className="swas-card rounded-[13px] p-6 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="swas-heading-card flex items-center gap-2">
            <Mail className="w-4 h-4 text-[#1265c8]" />
            <span>SWAS MAIL Email Preferences</span>
          </h3>
          <p className="swas-desc mt-0.5">
            Automated alerts arrive from <span className="font-mono text-[#172b46]">sswastasksorg@gmail.com</span>.
          </p>
        </div>
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#eaf8f2] text-[#15966b] text-[11px] font-semibold shrink-0">
          <ShieldCheck className="w-3.5 h-3.5" />
          Verified Sender
        </span>
      </div>

      {/* Mandatory Notifications (Locked ON) */}
      <div className="rounded-[10px] bg-[#f7faff] border border-[#dce5f0] p-3.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] font-semibold text-[#172b46] flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-[#1265c8]" />
            Mandatory Security &amp; Transaction Alerts
          </span>
          <span className="text-[11px] font-semibold text-[#15966b] uppercase">Always On</span>
        </div>
        <ul className="space-y-1 text-[12px] text-[#42556f]">
          {MANDATORY_ALERTS.map((item) => (
            <li key={item} className="flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-[#15966b] shrink-0" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* Optional Preferences */}
      {loading ? (
        <p className="text-[12px] text-[#5b6d85]">Loading optional notification settings...</p>
      ) : (
        <div className="space-y-2.5">
          {role === 'worker' ? (
            <label className="flex items-start justify-between gap-3 p-3 rounded-[10px] border border-[#dce5f0] hover:bg-[#f9fbfe] cursor-pointer">
              <div>
                <p className="text-[13px] font-semibold text-[#172b46] flex items-center gap-1.5">
                  <Bell className="w-3.5 h-3.5 text-[#1265c8]" />
                  Skill-Matched Task Recommendations
                </p>
                <p className="text-[12px] text-[#5b6d85]">
                  Receive automated alerts when new open tasks match your skills.
                </p>
              </div>
              <input
                type="checkbox"
                checked={taskRecommendations}
                onChange={(e) => setTaskRecommendations(e.target.checked)}
                className="mt-1 h-4 w-4 accent-[#1265c8]"
              />
            </label>
          ) : null}

          <label className="flex items-start justify-between gap-3 p-3 rounded-[10px] border border-[#dce5f0] hover:bg-[#f9fbfe] cursor-pointer">
            <div>
              <p className="text-[13px] font-semibold text-[#172b46]">
                Platform Announcements &amp; Product Updates
              </p>
              <p className="text-[12px] text-[#5b6d85]">
                Optional feature rollouts, policy digests, and operational notices.
              </p>
            </div>
            <input
              type="checkbox"
              checked={platformAnnouncements}
              onChange={(e) => setPlatformAnnouncements(e.target.checked)}
              className="mt-1 h-4 w-4 accent-[#1265c8]"
            />
          </label>

          <label className="flex items-start justify-between gap-3 p-3 rounded-[10px] border border-[#dce5f0] hover:bg-[#f9fbfe] cursor-pointer">
            <div>
              <p className="text-[13px] font-semibold text-[#172b46]">
                Promotional &amp; Partner Offers
              </p>
              <p className="text-[12px] text-[#5b6d85]">
                Periodic referral bonuses and seasonal marketplace incentives.
              </p>
            </div>
            <input
              type="checkbox"
              checked={promotionalEmails}
              onChange={(e) => setPromotionalEmails(e.target.checked)}
              className="mt-1 h-4 w-4 accent-[#1265c8]"
            />
          </label>
        </div>
      )}

      {notice ? (
        <div
          className={`p-3 rounded-[9px] border text-[12px] ${
            notice.type === 'ok'
              ? 'bg-[#eaf8f2] border-[#bce8d4] text-[#15966b]'
              : 'bg-[#fff2f2] border-[#f2c6c6] text-[#b42318]'
          }`}
        >
          {notice.text}
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-3 pt-1">
        <span className="text-[11px] text-[#5b6d85]">
          {prefs?.updatedAt ? `Updated ${new Date(prefs.updatedAt).toLocaleDateString()}` : ''}
        </span>
        <button
          type="submit"
          disabled={loading || saving}
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1265c8] hover:bg-[#0d52a7] text-white swas-btn-text rounded-[9px] cursor-pointer disabled:opacity-50 whitespace-nowrap"
        >
          <Save className="w-3.5 h-3.5" />
          {saving ? 'Saving...' : 'Save Preferences'}
        </button>
      </div>
    </form>
  );
}
