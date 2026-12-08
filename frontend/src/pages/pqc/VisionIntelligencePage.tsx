import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Repeat,
  Users,
  TrendingUp,
  RefreshCw,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  AreaChart,
  Area,
  Legend,
} from 'recharts';
import { useUiStore } from '@/store/uiStore';
import {
  getVisionSummary,
  getVisionResults,
  getVisionNcs,
} from '@/api/vision.api';
import type {
  VisionSummaryResponse,
  VisionInspectionRecord,
  VisionNcEscalation,
} from '@/api/vision.api';

export default function VisionIntelligencePage() {
  const setPageTitle = useUiStore((s: any) => s.setPageTitle);
  const [summary, setSummary] = useState<VisionSummaryResponse | null>(null);
  const [results, setResults] = useState<VisionInspectionRecord[]>([]);
  const [ncs, setNcs] = useState<VisionNcEscalation[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setPageTitle('Vision Intelligence');
  }, [setPageTitle]);

  const loadData = async () => {
    try {
      const [s, r, n] = await Promise.all([
        getVisionSummary(),
        getVisionResults(),
        getVisionNcs({ status: 'ALL' }),
      ]);
      setSummary(s);
      setResults(r);
      setNcs(n);
    } catch (e) {
      console.error('Failed to load Vision Intelligence', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    const t = setInterval(loadData, 20000); // Fallback; instant updates arrive via WebSocket
    const onLive = () => {
      loadData();
    };
    window.addEventListener('aqs-vision-live-update', onLive);
    return () => {
      clearInterval(t);
      window.removeEventListener('aqs-vision-live-update', onLive);
    };
  }, []);

  // Defect Pareto by Missing Operation
  const defectPareto = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const nc of ncs) {
      const key = nc.missingOperationName || 'Unspecified Defect';
      counts[key] = (counts[key] || 0) + 1;
    }
    return Object.entries(counts)
      .map(([operation, count]) => ({ operation, count }))
      .sort((a, b) => b.count - a.count);
  }, [ncs]);

  // Daily Pass vs NC Trend
  const dailyTrend = useMemo(() => {
    const byDay: Record<string, { day: string; pass: number; fail: number; repeatNc: number }> = {};
    for (const r of results) {
      const d = r.inspectedAt
        ? new Date(r.inspectedAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' })
        : 'Unknown';
      if (!byDay[d]) byDay[d] = { day: d, pass: 0, fail: 0, repeatNc: 0 };
      if (r.overallResult === 'PASS') byDay[d].pass += 1;
      else byDay[d].fail += 1;
      if (r.isRepeatNc) byDay[d].repeatNc += 1;
    }
    return Object.values(byDay).reverse().slice(-14);
  }, [results]);

  // Shift-Wise Performance
  const shiftStats = useMemo(() => {
    const map: Record<string, { shift: string; total: number; pass: number; fail: number; repeat: number }> = {};
    for (const r of results) {
      const key = r.shiftName || 'Unassigned Shift';
      if (!map[key]) map[key] = { shift: key, total: 0, pass: 0, fail: 0, repeat: 0 };
      map[key].total += 1;
      if (r.overallResult === 'PASS') map[key].pass += 1;
      else map[key].fail += 1;
      if (r.isRepeatNc) map[key].repeat += 1;
    }
    return Object.values(map).sort((a, b) => b.total - a.total);
  }, [results]);

  // Operator Leaderboard
  const operatorStats = useMemo(() => {
    const map: Record<string, { operator: string; total: number; pass: number; fail: number }> = {};
    for (const r of results) {
      const key = r.operatorName || 'Unassigned';
      if (!map[key]) map[key] = { operator: key, total: 0, pass: 0, fail: 0 };
      map[key].total += 1;
      if (r.overallResult === 'PASS') map[key].pass += 1;
      else map[key].fail += 1;
    }
    return Object.values(map).sort((a, b) => b.total - a.total);
  }, [results]);

  return (
    <div style={{ maxWidth: 1360, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Header */}
      <div
        className="card"
        style={{
          padding: '16px 20px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12,
          border: '1px solid var(--silk)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div
            style={{
              width: 40,
              height: 40,
              borderRadius: 10,
              background: 'linear-gradient(135deg, var(--copper-bronze), var(--copper-dark))',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'white',
            }}
          >
            <TrendingUp size={20} />
          </div>
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
              AQS-Vision Intelligence
            </h2>
            <p style={{ fontSize: 12, color: 'var(--ash)', margin: '2px 0 0' }}>
              Live Defect Pareto, Shift Yield, Repeat-NC Rate & Operator Accountability
            </p>
          </div>
        </div>
        <button className="btn btn-secondary" onClick={loadData} style={{ minHeight: 36, gap: 6, fontSize: 12 }}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      {/* KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))', gap: 14 }}>
        <div className="card" style={{ padding: 16, border: '1px solid var(--silk)' }}>
          <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <Activity size={12} color="var(--copper-bronze)" /> TOTAL SCANNED
          </div>
          <div className="font-mono" style={{ fontSize: 26, fontWeight: 700, color: 'var(--charcoal)', marginTop: 4 }}>
            {summary?.totalInspections ?? 0}
          </div>
          <div style={{ fontSize: 11, color: 'var(--ash)' }}>All-time optical inspections</div>
        </div>

        <div className="card" style={{ padding: 16, border: '1px solid var(--silk)' }}>
          <div className="font-mono" style={{ fontSize: 10, color: 'var(--status-completed)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <CheckCircle2 size={12} /> FIRST-PASS YIELD
          </div>
          <div className="font-mono" style={{ fontSize: 26, fontWeight: 700, color: 'var(--status-completed)', marginTop: 4 }}>
            {summary ? `${summary.firstPassYieldPct.toFixed(1)}%` : '—'}
          </div>
          <div style={{ fontSize: 11, color: 'var(--ash)' }}>
            {summary?.passedCount ?? 0} passed · {summary?.failedCount ?? 0} failed
          </div>
        </div>

        <div className="card" style={{ padding: 16, border: '1px solid var(--silk)' }}>
          <div className="font-mono" style={{ fontSize: 10, color: 'var(--status-rejected)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangle size={12} /> NC ESCALATIONS
          </div>
          <div className="font-mono" style={{ fontSize: 26, fontWeight: 700, color: 'var(--status-rejected)', marginTop: 4 }}>
            {summary?.totalNcEscalations ?? 0}
          </div>
          <div style={{ fontSize: 11, color: 'var(--ash)' }}>
            {summary?.lockedNcCount ?? 0} currently locked
          </div>
        </div>

        <div className="card" style={{ padding: 16, border: '1px solid var(--silk)' }}>
          <div className="font-mono" style={{ fontSize: 10, color: 'var(--copper-bronze)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <Repeat size={12} /> REPEAT-NC REWORK
          </div>
          <div className="font-mono" style={{ fontSize: 26, fontWeight: 700, color: 'var(--copper-bronze)', marginTop: 4 }}>
            {summary?.repeatNcScans ?? 0}
          </div>
          <div style={{ fontSize: 11, color: 'var(--ash)' }}>
            {summary?.repeatNcParts ?? 0} returning NC parts
          </div>
        </div>
      </div>

      {/* Charts Row */}
      <div className="grid-2-cols-tablet" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
        <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
          <h3 style={{ fontSize: 14, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 14 }}>
            Daily Inspection Volume (Pass vs NC)
          </h3>
          {loading || dailyTrend.length === 0 ? (
            <div style={{ padding: 48, textAlign: 'center', color: 'var(--ash)', fontSize: 12 }}>
              No daily trend data yet.
            </div>
          ) : (
            <div style={{ width: '100%', height: 240 }}>
              <ResponsiveContainer>
                <AreaChart data={dailyTrend}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E8E2D9" />
                  <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#8C857D' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#8C857D' }} />
                  <Tooltip />
                  <Legend />
                  <Area type="monotone" dataKey="pass" name="PASS" stroke="#3A6B4A" fill="#EBF4EE" strokeWidth={2} />
                  <Area type="monotone" dataKey="fail" name="NC FAIL" stroke="#8B3A3A" fill="#F8EEEE" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
          <h3 style={{ fontSize: 14, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 14 }}>
            NC Defect Pareto (By Missing Operation)
          </h3>
          {defectPareto.length === 0 ? (
            <div style={{ padding: 48, textAlign: 'center', color: 'var(--ash)', fontSize: 12 }}>
              Zero NC defects recorded — 100% clean run.
            </div>
          ) : (
            <div style={{ width: '100%', height: 240 }}>
              <ResponsiveContainer>
                <BarChart data={defectPareto} layout="vertical" margin={{ left: 20 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E8E2D9" />
                  <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: '#8C857D' }} />
                  <YAxis type="category" dataKey="operation" width={140} tick={{ fontSize: 11, fill: '#4A4540' }} />
                  <Tooltip />
                  <Bar dataKey="count" name="NC Count" fill="#8B3A3A" radius={[0, 6, 6, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Shift & Operator Breakdown Tables */}
      <div className="grid-2-cols-tablet" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
        <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
          <h3 style={{ fontSize: 14, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 12 }}>
            Shift-Wise Quality Summary
          </h3>
          <div className="table-container" style={{ boxShadow: 'none', border: '1px solid var(--silk)' }}>
            <table>
              <thead>
                <tr>
                  <th>Shift</th>
                  <th>Total</th>
                  <th>Pass</th>
                  <th>NC</th>
                  <th>Yield</th>
                </tr>
              </thead>
              <tbody>
                {shiftStats.length === 0 ? (
                  <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--ash)', padding: 24 }}>No data yet</td></tr>
                ) : (
                  shiftStats.map((s) => (
                    <tr key={s.shift} style={{ borderBottom: '1px solid var(--silk)' }}>
                      <td style={{ fontWeight: 600, color: 'var(--charcoal)' }}>{s.shift}</td>
                      <td className="font-mono">{s.total}</td>
                      <td className="font-mono" style={{ color: 'var(--status-completed)' }}>{s.pass}</td>
                      <td className="font-mono" style={{ color: 'var(--status-rejected)' }}>{s.fail}</td>
                      <td className="font-mono" style={{ fontWeight: 600 }}>
                        {s.total ? `${((s.pass / s.total) * 100).toFixed(1)}%` : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <Users size={15} color="var(--copper-bronze)" />
            <h3 style={{ fontSize: 14, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
              Operator Accountability
            </h3>
          </div>
          <div className="table-container" style={{ boxShadow: 'none', border: '1px solid var(--silk)' }}>
            <table>
              <thead>
                <tr>
                  <th>Operator</th>
                  <th>Inspected</th>
                  <th>Pass</th>
                  <th>NC</th>
                  <th>Yield</th>
                </tr>
              </thead>
              <tbody>
                {operatorStats.length === 0 ? (
                  <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--ash)', padding: 24 }}>No data yet</td></tr>
                ) : (
                  operatorStats.map((o) => (
                    <tr key={o.operator} style={{ borderBottom: '1px solid var(--silk)' }}>
                      <td style={{ fontWeight: 600, color: 'var(--charcoal)' }}>{o.operator}</td>
                      <td className="font-mono">{o.total}</td>
                      <td className="font-mono" style={{ color: 'var(--status-completed)' }}>{o.pass}</td>
                      <td className="font-mono" style={{ color: 'var(--status-rejected)' }}>{o.fail}</td>
                      <td className="font-mono" style={{ fontWeight: 600 }}>
                        {o.total ? `${((o.pass / o.total) * 100).toFixed(1)}%` : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
