import React, { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, RefreshCw, Save, ShieldCheck } from 'lucide-react';
import { apiFetch } from '../../services/firestoreService';

interface FirebaseUsagePayload {
  usage: {
    databaseId: string;
    projectId: string;
    processStartedAt: string;
    uptimeSeconds: number;
    windowStartedAt: string;
    totals: {
      reads: number;
      writes: number;
      deletes: number;
      queries: number;
      listCalls: number;
      listDocsReturned: number;
      estimatedBilledReads: number;
      cacheHits: number;
      dedupedInFlight: number;
      cacheHitRatePercent: number;
    };
    currentHour: {
      reads: number;
      writes: number;
      deletes: number;
      queries: number;
      listDocsReturned: number;
    };
    cache: {
      size: number;
      ttlSeconds: number;
      collections: string[];
    };
    topCollections: Array<{
      collection: string;
      reads: number;
      writes: number;
      deletes: number;
      queries: number;
      listCalls: number;
      cacheHits: number;
      totalOps: number;
    }>;
  };
  thresholds: {
    dailyReadCapReference: number;
    dailyWriteCapReference: number;
    dailyDeleteCapReference: number;
    dailyRealtimeUpdatesReference: number;
    warningThresholds: number[];
    alertEmailEnabled: boolean;
  };
  alerts: Array<{
    metric: 'reads' | 'writes' | 'deletes';
    observed: number;
    referenceCap: number;
    percent: number;
    highestThresholdCrossed: number;
    severity: 'info' | 'warning' | 'critical';
    message: string;
  }>;
  notes: string[];
}

export function FirebaseQuotaMonitorCard() {
  const [data, setData] = useState<FirebaseUsagePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [readCap, setReadCap] = useState(50000);
  const [writeCap, setWriteCap] = useState(20000);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await apiFetch<FirebaseUsagePayload>('/api/v1/admin/system/firebase-usage');
      setData(res);
      setReadCap(res.thresholds.dailyReadCapReference);
      setWriteCap(res.thresholds.dailyWriteCapReference);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to load server Firestore telemetry.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveThresholds = async (e: React.FormEvent) => {
    e.preventDefault();
    if (reason.trim().length < 3) {
      setSaveMsg('Provide a brief reason (min 3 characters).');
      return;
    }
    setSaving(true);
    setSaveMsg(null);
    try {
      const res = await apiFetch<FirebaseUsagePayload>('/api/v1/admin/system/firebase-usage/thresholds', {
        method: 'PATCH',
        body: JSON.stringify({
          dailyReadCapReference: Number(readCap),
          dailyWriteCapReference: Number(writeCap),
          warningThresholds: [50, 70, 85, 95, 100],
          reason: reason.trim(),
        }),
      });
      setData(res);
      setReason('');
      setSaveMsg('Quota warning thresholds saved and audited.');
    } catch (e) {
      setSaveMsg(e instanceof Error ? e.message : 'Unable to update thresholds.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="typo-card-heading text-[#172B46] flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#1265C8]" />
            Firebase Usage &amp; Quota Monitor (Server-Observed)
          </h2>
          <p className="mt-0.5 typo-meta text-[#75869D]">
            Live Firestore REST telemetry, read-through config cache efficiency, and configurable Spark reference thresholds (50% / 70% / 85% / 95% / 100%).
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-[#172B46] rounded-md"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {err ? (
        <div className="p-3 rounded bg-red-50 border border-red-200 text-xs text-[#D34552]">{err}</div>
      ) : null}

      {data ? (
        <>
          {data.alerts.length > 0 ? (
            <div className="space-y-2">
              {data.alerts.map((a) => (
                <div
                  key={a.metric}
                  className={`p-3 rounded border text-xs flex items-center gap-2 ${
                    a.severity === 'critical'
                      ? 'bg-red-50 border-red-200 text-[#D34552]'
                      : a.severity === 'warning'
                      ? 'bg-amber-50 border-amber-200 text-[#B7791F]'
                      : 'bg-blue-50 border-blue-200 text-[#1265C8]'
                  }`}
                >
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{a.message}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-3 rounded bg-emerald-50 border border-emerald-200 text-xs text-[#15966B] flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>All server-observed Firestore operations are below the 50% warning threshold.</span>
            </div>
          )}

          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
            <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200">
              <p className="text-[#75869D]">Est. Billed Reads</p>
              <p className="mt-1 text-base font-semibold font-mono text-[#172B46]">
                {data.usage.totals.estimatedBilledReads.toLocaleString()}
              </p>
              <p className="text-[11px] text-[#75869D]">Ref cap: {data.thresholds.dailyReadCapReference.toLocaleString()}</p>
            </div>
            <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200">
              <p className="text-[#75869D]">Writes</p>
              <p className="mt-1 text-base font-semibold font-mono text-[#172B46]">
                {data.usage.totals.writes.toLocaleString()}
              </p>
              <p className="text-[11px] text-[#75869D]">Ref cap: {data.thresholds.dailyWriteCapReference.toLocaleString()}</p>
            </div>
            <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200">
              <p className="text-[#75869D]">Deletes</p>
              <p className="mt-1 text-base font-semibold font-mono text-[#172B46]">
                {data.usage.totals.deletes.toLocaleString()}
              </p>
              <p className="text-[11px] text-[#75869D]">Ref cap: {data.thresholds.dailyDeleteCapReference.toLocaleString()}</p>
            </div>
            <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200">
              <p className="text-[#75869D]">Config Cache Hits</p>
              <p className="mt-1 text-base font-semibold font-mono text-[#15966B]">
                {data.usage.totals.cacheHits.toLocaleString()} ({data.usage.totals.cacheHitRatePercent}%)
              </p>
              <p className="text-[11px] text-[#75869D]">Deduped: {data.usage.totals.dedupedInFlight}</p>
            </div>
            <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200">
              <p className="text-[#75869D]">Current Hour Ops</p>
              <p className="mt-1 text-base font-semibold font-mono text-[#172B46]">
                {(data.usage.currentHour.reads + data.usage.currentHour.writes).toLocaleString()}
              </p>
              <p className="text-[11px] text-[#75869D]">TTL cache: {data.usage.cache.ttlSeconds}s</p>
            </div>
          </div>

          {data.usage.topCollections.length > 0 ? (
            <div className="border border-slate-200 rounded-md overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-3 py-2 font-medium">Collection</th>
                      <th className="px-3 py-2 font-medium text-right">Reads</th>
                      <th className="px-3 py-2 font-medium text-right">Writes</th>
                      <th className="px-3 py-2 font-medium text-right">Lists / Queries</th>
                      <th className="px-3 py-2 font-medium text-right">Cache Hits</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.usage.topCollections.slice(0, 8).map((c) => (
                      <tr key={c.collection}>
                        <td className="px-3 py-1.5 font-mono text-[#172B46]">{c.collection}</td>
                        <td className="px-3 py-1.5 text-right font-mono">{c.reads}</td>
                        <td className="px-3 py-1.5 text-right font-mono">{c.writes}</td>
                        <td className="px-3 py-1.5 text-right font-mono">{c.listCalls + c.queries}</td>
                        <td className="px-3 py-1.5 text-right font-mono text-[#15966B]">{c.cacheHits}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          <form onSubmit={handleSaveThresholds} className="grid grid-cols-1 md:grid-cols-4 gap-3 pt-2 border-t border-slate-100 text-xs">
            <label className="block">
              <span className="text-[#75869D]">Daily Read Cap Ref</span>
              <input
                type="number"
                min={1000}
                value={readCap}
                onChange={(e) => setReadCap(Number(e.target.value))}
                className="mt-1 w-full px-2.5 py-1.5 border border-slate-200 rounded bg-white tabular-nums"
              />
            </label>
            <label className="block">
              <span className="text-[#75869D]">Daily Write Cap Ref</span>
              <input
                type="number"
                min={1000}
                value={writeCap}
                onChange={(e) => setWriteCap(Number(e.target.value))}
                className="mt-1 w-full px-2.5 py-1.5 border border-slate-200 rounded bg-white tabular-nums"
              />
            </label>
            <label className="block">
              <span className="text-[#75869D]">Audit Reason</span>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Reason for threshold change..."
                className="mt-1 w-full px-2.5 py-1.5 border border-slate-200 rounded bg-white"
              />
            </label>
            <div className="flex items-end">
              <button
                type="submit"
                disabled={saving}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 font-semibold text-white bg-[#102B50] hover:bg-[#172B46] rounded disabled:opacity-60"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : 'Save Thresholds'}
              </button>
            </div>
          </form>
          {saveMsg ? <p className="text-xs text-[#1265C8]">{saveMsg}</p> : null}

          <div className="text-[11px] text-[#75869D] space-y-0.5 pt-1">
            {data.notes.map((n, i) => (
              <p key={i}>• {n}</p>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
