import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  Target,
  CheckCircle2,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Download,
  Search,
  Repeat,
  ScanBarcode,
  RefreshCw,
} from 'lucide-react';
import { useUiStore } from '@/store/uiStore';
import { getVisionSummary, getVisionResults, getVisionShifts } from '@/api/vision.api';
import type { VisionSummaryResponse, VisionInspectionRecord, VisionShiftDto } from '@/api/vision.api';

type ResultsTab = 'inspections' | 'repeat';

function formatIst(ts?: string | null) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function downloadCsv(filename: string, headers: string[], rows: (string | number | null | undefined)[][]) {
  const escapeCell = (v: unknown) => {
    const s = String(v ?? '');
    return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function VisionInspectionResultsPage() {
  const setPageTitle = useUiStore((s: any) => s.setPageTitle);

  const [tab, setTab] = useState<ResultsTab>('inspections');
  const [search, setSearch] = useState('');
  const [shiftFilter, setShiftFilter] = useState<string>('ALL');
  const [configuredShifts, setConfiguredShifts] = useState<VisionShiftDto[]>([]);
  const [summary, setSummary] = useState<VisionSummaryResponse | null>(null);
  const [results, setResults] = useState<VisionInspectionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedRow, setExpandedRow] = useState<string | null>(null);

  useEffect(() => {
    setPageTitle('Vision Results');
    getVisionShifts().then(setConfiguredShifts).catch(() => {});
  }, [setPageTitle]);

  const fetchCore = useCallback(async () => {
    try {
      const [sumRes, resList] = await Promise.all([
        getVisionSummary(),
        getVisionResults({ search: search || undefined }),
      ]);
      setSummary(sumRes);
      setResults(resList);
    } catch (err) {
      console.error('Failed to fetch vision results', err);
    } finally {
      setLoading(false);
    }
  }, [search]);

  useEffect(() => {
    fetchCore();
    const t = setInterval(fetchCore, 15000);
    const onLive = () => fetchCore();
    window.addEventListener('aqs-vision-live-update', onLive);
    return () => {
      clearInterval(t);
      window.removeEventListener('aqs-vision-live-update', onLive);
    };
  }, [fetchCore]);

  const shiftOptions = useMemo(() => {
    const names = new Set<string>();
    for (const s of configuredShifts) {
      names.add(`${s.shiftName} (${s.startTime} - ${s.endTime})`);
    }
    for (const r of results) {
      if (r.shiftName) names.add(r.shiftName);
    }
    return Array.from(names);
  }, [configuredShifts, results]);

  const filteredByShift = useMemo(() => {
    if (shiftFilter === 'ALL') return results;
    return results.filter((r) => (r.shiftName || '').toLowerCase().includes(shiftFilter.toLowerCase()));
  }, [results, shiftFilter]);

  const repeatResults = useMemo(() => filteredByShift.filter((r) => Boolean(r.isRepeatNc)), [filteredByShift]);
  const activeRows = tab === 'repeat' ? repeatResults : filteredByShift;

  const handleExport = () => {
    downloadCsv(
      `aqs_vision_${tab}_${new Date().toISOString().slice(0, 10)}.csv`,
      ['Inspected At (IST)', 'Part ID', 'Data Matrix', 'Scan Attempt', 'Repeat NC', 'Prior NC', 'Operator', 'Shift', 'Result', 'Defects'],
      activeRows.map((r) => [
        formatIst(r.inspectedAt),
        r.partId,
        r.dataMatrix,
        r.scanAttempt,
        r.isRepeatNc ? 'YES' : 'NO',
        r.priorNcCode || '',
        r.operatorName || 'Unassigned',
        r.shiftName || '',
        r.overallResult,
        r.defectsFound,
      ])
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22, maxWidth: 1180, margin: '0 auto' }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ fontSize: 18, fontWeight: 700, color: 'var(--charcoal)', margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Target size={19} color="var(--copper-bronze)" />
            AQS-Vision Inspection Results
          </h2>
          <p style={{ fontSize: 12, color: 'var(--ash)', margin: '4px 0 0' }}>
            Real-time optical inspection log and repeat-NC traceability
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={fetchCore}
            style={{ minHeight: 36, padding: '0 12px', fontSize: 12, gap: 6 }}
          >
            <RefreshCw size={13} /> Refresh
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleExport}
            disabled={activeRows.length === 0}
            style={{ minHeight: 36, padding: '0 12px', fontSize: 12, gap: 6 }}
          >
            <Download size={13} /> Export CSV
          </button>
          <Link
            to="/pqc/auto-vision-inspection"
            className="btn btn-primary"
            style={{ minHeight: 36, padding: '0 14px', fontSize: 12, gap: 6, textDecoration: 'none' }}
          >
            <ScanBarcode size={14} /> Open Station
          </Link>
        </div>
      </div>

      {/* Minimalist KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 14 }}>
        <div className="card" style={{ padding: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ash)' }}>
            Total Inspected
          </div>
          <div className="font-mono" style={{ fontSize: 26, fontWeight: 700, color: 'var(--charcoal)', marginTop: 6 }}>
            {summary?.totalInspections ?? results.length}
          </div>
        </div>
        <div className="card" style={{ padding: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--status-completed)' }}>
            First-Pass Yield
          </div>
          <div className="font-mono" style={{ fontSize: 26, fontWeight: 700, color: 'var(--status-completed)', marginTop: 6 }}>
            {summary ? `${summary.firstPassYieldPct.toFixed(1)}%` : '—'}
          </div>
        </div>
        <div className="card" style={{ padding: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--status-rejected)' }}>
            Failed (NC)
          </div>
          <div className="font-mono" style={{ fontSize: 26, fontWeight: 700, color: 'var(--status-rejected)', marginTop: 6 }}>
            {summary?.failedCount ?? 0}
          </div>
        </div>
        <div className="card" style={{ padding: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--copper-bronze)' }}>
            Repeat-NC Scans
          </div>
          <div className="font-mono" style={{ fontSize: 26, fontWeight: 700, color: 'var(--copper-bronze)', marginTop: 6 }}>
            {summary?.repeatNcScans ?? repeatResults.length}
          </div>
        </div>
      </div>

      {/* Clean 2-Tab Switcher + Search */}
      <div className="card" style={{ padding: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div
          style={{
            display: 'inline-flex',
            padding: 4,
            borderRadius: 10,
            background: 'var(--linen)',
            border: '1px solid var(--silk)',
            gap: 4,
          }}
        >
          <button
            type="button"
            onClick={() => setTab('inspections')}
            style={{
              padding: '6px 14px',
              borderRadius: 6,
              border: 'none',
              background: tab === 'inspections' ? '#FFFFFF' : 'transparent',
              color: tab === 'inspections' ? 'var(--charcoal)' : 'var(--slate)',
              fontWeight: tab === 'inspections' ? 700 : 500,
              fontSize: 12,
              cursor: 'pointer',
              boxShadow: tab === 'inspections' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            }}
          >
            Inspection Log ({results.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('repeat')}
            style={{
              padding: '6px 14px',
              borderRadius: 6,
              border: 'none',
              background: tab === 'repeat' ? 'var(--copper-bronze)' : 'transparent',
              color: tab === 'repeat' ? '#FFFFFF' : 'var(--slate)',
              fontWeight: tab === 'repeat' ? 700 : 500,
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            Repeat-NC Report ({repeatResults.length})
          </button>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', flex: '1 1 320px', justifyContent: 'flex-end' }}>
          <select
            className="input"
            style={{ minHeight: 34, fontSize: 12, width: 200 }}
            value={shiftFilter}
            onChange={(e) => setShiftFilter(e.target.value)}
          >
            <option value="ALL">All Shifts</option>
            {shiftOptions.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <div style={{ position: 'relative', flex: '1 1 200px', maxWidth: 300 }}>
            <Search size={14} color="var(--ash)" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }} />
            <input
              className="input input-mono"
              style={{ paddingLeft: 32, minHeight: 34, fontSize: 12 }}
              placeholder="Search Data Matrix, Part ID, Operator..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
      </div>

      {/* Inspection Table */}
      <div className="table-container" style={{ border: '1px solid var(--silk)' }}>
        <table>
          <thead>
            <tr>
              <th>Inspected At (IST)</th>
              <th>Data Matrix / Part</th>
              <th>Attempt</th>
              <th>Operator &amp; Shift</th>
              <th>Verdict</th>
              <th style={{ textAlign: 'right' }}>Details</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={6} style={{ textAlign: 'center', padding: 40, color: 'var(--ash)' }}>
                  Loading inspection logs...
                </td>
              </tr>
            ) : activeRows.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ textAlign: 'center', padding: 40, color: 'var(--ash)' }}>
                  {tab === 'repeat' ? 'No repeat-NC scans recorded.' : 'No inspections recorded yet.'}
                </td>
              </tr>
            ) : (
              activeRows.map((r) => (
                <React.Fragment key={r.id}>
                  <tr
                    onClick={() => setExpandedRow(expandedRow === r.id ? null : r.id)}
                    style={{
                      cursor: 'pointer',
                      borderBottom: '1px solid var(--silk)',
                      background: expandedRow === r.id ? 'var(--bone-white)' : 'transparent',
                    }}
                  >
                    <td className="font-mono" style={{ fontSize: 12, color: 'var(--slate)' }}>
                      {formatIst(r.inspectedAt)}
                    </td>
                    <td>
                      <div className="font-mono" style={{ fontSize: 13, fontWeight: 600, color: 'var(--charcoal)' }}>
                        {r.dataMatrix || r.partId}
                      </div>
                      {r.isRepeatNc && (
                        <span className="badge badge-rework" style={{ marginTop: 4, gap: 4, fontSize: 9.5 }}>
                          <Repeat size={10} /> REPEAT-NC · PRIOR {r.priorNcCode}
                        </span>
                      )}
                    </td>
                    <td className="font-mono" style={{ fontSize: 12 }}>#{r.scanAttempt || 1}</td>
                    <td>
                      <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--charcoal)' }}>
                        {r.operatorName || 'Unassigned'}
                      </div>
                      <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)' }}>
                        {r.shiftName || '—'}
                      </div>
                    </td>
                    <td>
                      {r.overallResult === 'PASS' ? (
                        <span className="badge badge-completed" style={{ gap: 4 }}>
                          <CheckCircle2 size={12} /> PASS
                        </span>
                      ) : (
                        <span className="badge badge-rejected" style={{ gap: 4 }}>
                          <AlertTriangle size={12} /> FAIL ({r.defectsFound})
                        </span>
                      )}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {expandedRow === r.id ? <ChevronUp size={16} color="var(--ash)" /> : <ChevronDown size={16} color="var(--ash)" />}
                    </td>
                  </tr>

                  {expandedRow === r.id && (
                    <tr>
                      <td colSpan={6} style={{ padding: '16px 24px', background: 'var(--bone-white)', borderBottom: '1px solid var(--silk)' }}>
                        <div className="font-mono" style={{ fontSize: 11, fontWeight: 600, color: 'var(--ash)', marginBottom: 10 }}>
                          CHECKPOINT VERIFICATION BREAKDOWN
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
                          {(r.checkpoints || [])
                            .filter((cp) => {
                              const cid = (cp.checkpointId || '').toUpperCase();
                              const cname = (cp.checkpointName || cp.name || '').toLowerCase();
                              return cid !== 'THD_M6_1' && cid !== 'THD_M6_2' && !cname.includes('(inferred)');
                            })
                            .map((cp, idx) => {
                              const status = cp.resultStatus || cp.result || 'PASS';
                              const pass = status === 'PASS';
                              const displayName =
                                (cp.checkpointId || '').toUpperCase() === 'THD_M6_3'
                                  ? 'M6 Threaded Hole'
                                  : cp.checkpointName || cp.name;
                              return (
                                <div
                                  key={cp.id || idx}
                                  style={{
                                    padding: '10px 14px',
                                    borderRadius: 8,
                                    background: 'white',
                                    border: `1px solid ${pass ? 'var(--silk)' : 'rgba(139, 58, 58, 0.35)'}`,
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    gap: 10,
                                  }}
                                >
                                  <div>
                                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--charcoal)' }}>
                                      {displayName}
                                    </div>
                                    <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)' }}>
                                      {cp.balloon || '—'} · Expects {cp.expectedClass}
                                    </div>
                                  </div>
                                  <div style={{ textAlign: 'right' }}>
                                    <div
                                      className="font-mono"
                                      style={{ fontSize: 11, fontWeight: 600, color: pass ? 'var(--status-completed)' : 'var(--status-rejected)' }}
                                    >
                                      {cp.aiClass} ({Math.round((cp.aiConfidence || 0) * 100)}%)
                                    </div>
                                    {cp.defectType && (
                                      <div className="font-mono" style={{ fontSize: 10, color: 'var(--status-rejected)' }}>
                                        {cp.defectType}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
