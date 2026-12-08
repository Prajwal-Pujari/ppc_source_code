import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  Target,
  CheckCircle2,
  AlertTriangle,
  Lock,
  Unlock,
  ChevronDown,
  ChevronUp,
  Download,
  Search,
  Nfc,
  Repeat,
  ScanBarcode,
  Save,
  X,
  HardDrive,
  Archive,
} from 'lucide-react';
import { useUiStore } from '@/store/uiStore';
import { useAuthStore } from '@/store/authStore';
import {
  getVisionSummary,
  getVisionResults,
  getVisionNcs,
  clearVisionNc,
  getNfcUsers,
  updateUserNfcBadge,
  getNfcShiftSessions,
  getVisionArchives,
  triggerVisionBackupNow,
  rotateVisionColdArchive,
  getVisionArchiveDownloadUrl,
  searchVisionColdArchives,
} from '@/api/vision.api';
import type {
  VisionSummaryResponse,
  VisionInspectionRecord,
  VisionNcEscalation,
  VisionNfcUser,
  VisionNfcShiftSession,
  VisionArchiveListResponse,
  ColdArchiveSearchResponse,
} from '@/api/vision.api';

type ResultsTab = 'inspections' | 'ncs' | 'repeat' | 'nfc' | 'archive';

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
  const currentUser = useAuthStore((s) => s.user);

  const [tab, setTab] = useState<ResultsTab>('inspections');
  const [search, setSearch] = useState('');
  const [ncFilter, setNcFilter] = useState<'ALL' | 'LOCKED' | 'CLEARED'>('ALL');

  const [summary, setSummary] = useState<VisionSummaryResponse | null>(null);
  const [results, setResults] = useState<VisionInspectionRecord[]>([]);
  const [repeatResults, setRepeatResults] = useState<VisionInspectionRecord[]>([]);
  const [ncs, setNcs] = useState<VisionNcEscalation[]>([]);
  const [nfcUsers, setNfcUsers] = useState<VisionNfcUser[]>([]);
  const [shiftSessions, setShiftSessions] = useState<VisionNfcShiftSession[]>([]);
  const [archives, setArchives] = useState<VisionArchiveListResponse | null>(null);
  const [archiveBusy, setArchiveBusy] = useState<string | null>(null);
  const [archiveNotice, setArchiveNotice] = useState<string | null>(null);
  const [coldQuery, setColdQuery] = useState('');
  const [coldYear, setColdYear] = useState('');
  const [coldResultFilter, setColdResultFilter] = useState<'ALL' | 'PASS' | 'FAIL'>('ALL');
  const [coldSearching, setColdSearching] = useState(false);
  const [coldSearchRes, setColdSearchRes] = useState<ColdArchiveSearchResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const [expandedRow, setExpandedRow] = useState<string | null>(null);

  // Clearance modal state
  const [clearingTarget, setClearingTarget] = useState<VisionNcEscalation | null>(null);
  const [clearNfcUid, setClearNfcUid] = useState('');
  const [clearPin, setClearPin] = useState('');
  const [clearDisposition, setClearDisposition] = useState('QUARANTINED');
  const [clearRemarks, setClearRemarks] = useState('');
  const [clearError, setClearError] = useState<string | null>(null);
  const [submittingClear, setSubmittingClear] = useState(false);

  // NFC user editing state
  const [nfcDrafts, setNfcDrafts] = useState<Record<string, { nfcUid: string; authorityPin: string }>>({});
  const [nfcSaveMsg, setNfcSaveMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [savingUserId, setSavingUserId] = useState<string | null>(null);

  useEffect(() => {
    setPageTitle('Vision Results & NC Audit');
  }, [setPageTitle]);

  const fetchCore = useCallback(async () => {
    try {
      const [sumRes, resList, ncList] = await Promise.all([
        getVisionSummary(),
        getVisionResults({ search: search || undefined }),
        getVisionNcs({ status: ncFilter, search: search || undefined }),
      ]);
      setSummary(sumRes);
      setResults(resList);
      setRepeatResults(resList.filter((r) => Boolean(r.isRepeatNc)));
      setNcs(ncList);
    } catch (err) {
      console.error('Failed to fetch vision audit data', err);
    } finally {
      setLoading(false);
    }
  }, [search, ncFilter]);

  const fetchSecondary = useCallback(async () => {
    try {
      const [usersList, sessList, archRes] = await Promise.all([
        getNfcUsers(),
        getNfcShiftSessions(),
        getVisionArchives(),
      ]);
      setNfcUsers(usersList);
      setShiftSessions(sessList);
      setArchives(archRes);
      setNfcDrafts((prev) => {
        const next = { ...prev };
        for (const u of usersList) {
          if (!next[u.id]) {
            next[u.id] = { nfcUid: u.nfcUid || '', authorityPin: '' };
          }
        }
        return next;
      });
    } catch (err) {
      console.error('Failed to fetch secondary vision data', err);
    }
  }, []);

  const fetchAll = useCallback(async () => {
    await Promise.all([fetchCore(), fetchSecondary()]);
  }, [fetchCore, fetchSecondary]);

  useEffect(() => {
    fetchCore();
    const t = setInterval(fetchCore, 15000); // Lightweight fallback; instant updates arrive via WebSocket
    const onLive = () => {
      fetchCore();
    };
    window.addEventListener('aqs-vision-live-update', onLive);
    return () => {
      clearInterval(t);
      window.removeEventListener('aqs-vision-live-update', onLive);
    };
  }, [fetchCore]);

  useEffect(() => {
    fetchSecondary();
  }, [fetchSecondary, tab]);

  const handleClearNcSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clearingTarget) return;
    setSubmittingClear(true);
    setClearError(null);
    try {
      await clearVisionNc(clearingTarget.id, {
        nfcUid: clearNfcUid.trim() || undefined,
        authorityPin: clearPin.trim() || undefined,
        disposition: clearDisposition,
        remarks: clearRemarks.trim(),
      });
      setClearingTarget(null);
      setClearNfcUid('');
      setClearPin('');
      setClearRemarks('');
      await fetchAll();
    } catch (err: any) {
      setClearError(err?.response?.data?.error || 'Authorization rejected.');
    } finally {
      setSubmittingClear(false);
    }
  };

  const handleSaveUserNfc = async (userId: string) => {
    const draft = nfcDrafts[userId];
    if (!draft) return;
    setSavingUserId(userId);
    setNfcSaveMsg(null);
    try {
      await updateUserNfcBadge(userId, {
        nfcUid: draft.nfcUid,
        ...(draft.authorityPin.trim() ? { authorityPin: draft.authorityPin.trim() } : {}),
      });
      setNfcDrafts((prev) => ({
        ...prev,
        [userId]: { ...prev[userId], authorityPin: '' },
      }));
      setNfcSaveMsg({ type: 'ok', text: 'Updated NFC badge / authority PIN in PostgreSQL.' });
      await fetchAll();
    } catch (err: any) {
      setNfcSaveMsg({ type: 'err', text: err?.response?.data?.error || 'Could not update NFC assignment.' });
    } finally {
      setSavingUserId(null);
    }
  };

  const exportInspectionsCsv = (rowsToExport: VisionInspectionRecord[], filename: string) => {
    downloadCsv(
      filename,
      ['Timestamp (IST)', 'Part ID', 'Data Matrix', 'Scan Attempt', 'Repeat NC', 'Prior NC Code', 'Operator', 'Shift', 'Result', 'Defects', 'Part Similarity'],
      rowsToExport.map((r) => [
        formatIst(r.inspectedAt),
        r.partId,
        r.dataMatrix,
        r.scanAttempt,
        r.isRepeatNc ? 'YES' : 'NO',
        r.priorNcCode || '',
        r.operatorName || '',
        r.shiftName || '',
        r.overallResult,
        r.defectsFound,
        r.partSimilarity != null ? `${Math.round(r.partSimilarity * 100)}%` : '',
      ])
    );
  };

  const exportNcsCsv = () => {
    downloadCsv(
      `vision_nc_escalations_${new Date().toISOString().slice(0, 10)}.csv`,
      ['NC Code', 'Status', 'Data Matrix', 'Missing Operation', 'Balloon', 'AI Class', 'Confidence', 'Operator', 'Shift', 'Repeat Scans', 'Escalated At', 'Cleared By', 'Disposition', 'Remarks', 'Cleared At'],
      ncs.map((n) => [
        n.ncCode,
        n.status,
        n.dataMatrix,
        n.missingOperationName,
        n.balloon || '',
        n.aiClass || '',
        n.aiConfidence != null ? `${Math.round(n.aiConfidence * 100)}%` : '',
        n.operatorName || '',
        n.shiftName || '',
        n.repeatScanCount,
        formatIst(n.escalatedAt),
        n.clearedByName || '',
        n.disposition || '',
        n.clearanceRemarks || '',
        formatIst(n.clearedAt),
      ])
    );
  };

  const isAuthority = currentUser?.role === 'ADMIN' || currentUser?.role === 'SUPERVISOR';

  return (
    <div style={{ maxWidth: 1380, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Header */}
      <div
        className="card"
        style={{
          padding: '16px 22px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 16,
          border: '1px solid var(--silk)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <div
            style={{
              width: 42,
              height: 42,
              borderRadius: 10,
              background: 'linear-gradient(135deg, var(--copper-bronze), var(--copper-dark))',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'white',
            }}
          >
            <Target size={20} strokeWidth={1.75} />
          </div>
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 600, color: 'var(--charcoal)', letterSpacing: '-0.02em', margin: 0 }}>
              Vision Audit, NC Escalations & NFC Registry
            </h2>
            <p style={{ fontSize: 12, color: 'var(--ash)', margin: '2px 0 0' }}>
              PostgreSQL Production Traceability · Higher-Authority Clearances · Repeat-NC Tracking
            </p>
          </div>
        </div>

        <Link
          to="/pqc/auto-vision-inspection"
          className="btn btn-primary"
          style={{ minHeight: 38, gap: 8, textDecoration: 'none' }}
        >
          <ScanBarcode size={15} /> Open Live Inspection Console
        </Link>
      </div>

      {/* Live KPI Summary Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: 14 }}>
        <div className="card" style={{ padding: 16, border: '1px solid var(--silk)' }}>
          <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)', textTransform: 'uppercase' }}>Total Inspected</div>
          <div className="font-mono" style={{ fontSize: 24, fontWeight: 700, color: 'var(--charcoal)', marginTop: 4 }}>
            {summary?.totalInspections ?? '—'}
          </div>
          <div style={{ fontSize: 11, color: 'var(--ash)', marginTop: 2 }}>
            {summary?.passedCount ?? 0} pass · {summary?.failedCount ?? 0} fail
          </div>
        </div>

        <div className="card" style={{ padding: 16, border: '1px solid var(--silk)' }}>
          <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)', textTransform: 'uppercase' }}>First-Pass Yield</div>
          <div className="font-mono" style={{ fontSize: 24, fontWeight: 700, color: 'var(--status-completed)', marginTop: 4 }}>
            {summary ? `${summary.firstPassYieldPct.toFixed(1)}%` : '—'}
          </div>
          <div style={{ fontSize: 11, color: 'var(--ash)', marginTop: 2 }}>Sabre Turbine Housing</div>
        </div>

        <div
          className="card"
          style={{
            padding: 16,
            border: (summary?.lockedNcCount || 0) > 0 ? '1.5px solid var(--status-rejected)' : '1px solid var(--silk)',
            background: (summary?.lockedNcCount || 0) > 0 ? '#FDF7F7' : 'var(--warm-white)',
          }}
        >
          <div className="font-mono" style={{ fontSize: 10, color: 'var(--status-rejected)', textTransform: 'uppercase' }}>Active Line Locks</div>
          <div className="font-mono" style={{ fontSize: 24, fontWeight: 700, color: 'var(--status-rejected)', marginTop: 4 }}>
            {summary?.lockedNcCount ?? 0}
          </div>
          <div style={{ fontSize: 11, color: 'var(--ash)', marginTop: 2 }}>
            {summary?.totalNcEscalations ?? 0} total NC escalations
          </div>
        </div>

        <div className="card" style={{ padding: 16, border: '1px solid var(--silk)' }}>
          <div className="font-mono" style={{ fontSize: 10, color: 'var(--copper-bronze)', textTransform: 'uppercase' }}>Repeat-NC Parts</div>
          <div className="font-mono" style={{ fontSize: 24, fontWeight: 700, color: 'var(--copper-bronze)', marginTop: 4 }}>
            {summary?.repeatNcScans ?? 0}
          </div>
          <div style={{ fontSize: 11, color: 'var(--ash)', marginTop: 2 }}>
            {summary?.repeatNcParts ?? 0} NC parts returned for re-scan
          </div>
        </div>
      </div>

      {/* Navigation Tabs & Search/Export Toolbar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div
          style={{
            display: 'inline-flex',
            background: 'var(--linen)',
            padding: 4,
            borderRadius: 10,
            border: '1px solid var(--silk)',
            gap: 4,
            flexWrap: 'wrap',
          }}
        >
          {[
            { id: 'inspections' as const, label: `Inspection Log (${results.length})` },
            { id: 'ncs' as const, label: `NC Escalations (${ncs.length})` },
            { id: 'repeat' as const, label: `Repeat-NC Report (${repeatResults.length})` },
            { id: 'nfc' as const, label: `NFC Workers & Shifts` },
            { id: 'archive' as const, label: `Archive & Backups (${archives?.totalFiles ?? 0})` },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              style={{
                padding: '8px 14px',
                borderRadius: 8,
                border: 'none',
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: tab === t.id ? 600 : 500,
                background: tab === t.id ? 'white' : 'transparent',
                color: tab === t.id ? 'var(--charcoal)' : 'var(--slate)',
                boxShadow: tab === t.id ? 'var(--shadow-card)' : 'none',
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab !== 'nfc' && tab !== 'archive' && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ position: 'relative' }}>
              <Search size={14} color="var(--ash)" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }} />
              <input
                className="input"
                placeholder="Search Data Matrix, NC code, operator..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ minHeight: 36, paddingLeft: 32, width: 260 }}
              />
            </div>

            {tab === 'ncs' && (
              <select
                className="input"
                value={ncFilter}
                onChange={(e) => setNcFilter(e.target.value as any)}
                style={{ width: 130, minHeight: 36 }}
              >
                <option value="ALL">All NCs</option>
                <option value="LOCKED">Locked Only</option>
                <option value="CLEARED">Cleared Only</option>
              </select>
            )}

            <button
              className="btn btn-secondary"
              style={{ minHeight: 36, padding: '0 12px', gap: 6, fontSize: 12 }}
              onClick={() => {
                if (tab === 'ncs') exportNcsCsv();
                else if (tab === 'repeat') exportInspectionsCsv(repeatResults, `repeat_nc_report_${new Date().toISOString().slice(0, 10)}.csv`);
                else exportInspectionsCsv(results, `vision_inspections_${new Date().toISOString().slice(0, 10)}.csv`);
              }}
            >
              <Download size={14} /> Export CSV
            </button>
          </div>
        )}
      </div>

      {/* ================================================================== */}
      {/* TAB 1 & TAB 3: INSPECTION LOG / REPEAT-NC REPORT                   */}
      {/* ================================================================== */}
      {(tab === 'inspections' || tab === 'repeat') && (
        <div className="table-container" style={{ border: '1px solid var(--silk)' }}>
          <table>
            <thead>
              <tr>
                <th>Date / Time (IST)</th>
                <th>Data Matrix</th>
                <th>Scan #</th>
                <th>Operator & Shift</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {loading && results.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: 36, color: 'var(--ash)' }}>
                    Loading records from PostgreSQL...
                  </td>
                </tr>
              ) : (tab === 'repeat' ? repeatResults : results).length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: 40, color: 'var(--ash)' }}>
                    {tab === 'repeat'
                      ? 'No Repeat-NC part re-scans recorded yet. Whenever a previously rejected Data Matrix returns after REWORK, it is automatically logged here.'
                      : 'No optical inspection records found.'}
                  </td>
                </tr>
              ) : (
                (tab === 'repeat' ? repeatResults : results).map((r) => (
                  <React.Fragment key={r.id}>
                    <tr
                      onClick={() => setExpandedRow(expandedRow === r.id ? null : r.id)}
                      style={{
                        cursor: 'pointer',
                        background: expandedRow === r.id ? 'var(--bone-white)' : 'transparent',
                        borderBottom: '1px solid var(--silk)',
                      }}
                    >
                      <td className="font-mono" style={{ fontSize: 12 }}>{formatIst(r.inspectedAt)}</td>
                      <td>
                        <div className="font-mono" style={{ fontWeight: 600, color: 'var(--charcoal)' }}>
                          {r.dataMatrix || r.partId}
                        </div>
                        {r.isRepeatNc && (
                          <span
                            className="badge badge-rework"
                            style={{ marginTop: 4, gap: 4, fontSize: 9.5 }}
                          >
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
                          {r.shiftName || '—'} {r.operatorNfcUid ? `· NFC ${r.operatorNfcUid}` : ''}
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
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10 }}>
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
      )}

      {/* ================================================================== */}
      {/* TAB 2: NC ESCALATIONS & HIGHER-AUTHORITY CLEARANCES                */}
      {/* ================================================================== */}
      {tab === 'ncs' && (
        <div className="table-container" style={{ border: '1px solid var(--silk)' }}>
          <table>
            <thead>
              <tr>
                <th>NC Code & Status</th>
                <th>Data Matrix</th>
                <th>Missing Operation</th>
                <th>Operator & Shift</th>
                <th>Repeat Scans</th>
                <th>Clearance / Disposition</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {ncs.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', padding: 40, color: 'var(--ash)' }}>
                    No Vision NC escalations recorded.
                  </td>
                </tr>
              ) : (
                ncs.map((nc) => {
                  const isLocked = nc.status === 'LOCKED';
                  return (
                    <tr key={nc.id} style={{ borderBottom: '1px solid var(--silk)', background: isLocked ? '#FDF7F7' : 'transparent' }}>
                      <td>
                        <div className="font-mono" style={{ fontWeight: 700, color: 'var(--charcoal)' }}>{nc.ncCode}</div>
                        <span className={isLocked ? 'badge badge-rejected' : 'badge badge-completed'} style={{ marginTop: 4, gap: 4 }}>
                          {isLocked ? <Lock size={10} /> : <Unlock size={10} />}
                          {nc.status}
                        </span>
                      </td>
                      <td>
                        <div className="font-mono" style={{ fontWeight: 600, color: 'var(--charcoal)' }}>{nc.dataMatrix}</div>
                        <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)' }}>{formatIst(nc.escalatedAt)}</div>
                      </td>
                      <td>
                        <div style={{ fontWeight: 600, color: 'var(--status-rejected)' }}>{nc.missingOperationName}</div>
                        <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)' }}>
                          {nc.balloon || '—'} · {nc.aiClass} ({Math.round((nc.aiConfidence || 0) * 100)}%)
                        </div>
                      </td>
                      <td>
                        <div style={{ fontSize: 13 }}>{nc.operatorName || 'Unassigned'}</div>
                        <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)' }}>{nc.shiftName || '—'}</div>
                      </td>
                      <td className="font-mono" style={{ fontWeight: 600, color: nc.repeatScanCount > 0 ? 'var(--copper-bronze)' : 'var(--ash)' }}>
                        {nc.repeatScanCount > 0 ? `${nc.repeatScanCount} repeat(s)` : '0'}
                      </td>
                      <td>
                        {nc.status === 'CLEARED' ? (
                          <div style={{ fontSize: 12 }}>
                            <div style={{ fontWeight: 600, color: 'var(--charcoal)' }}>
                              {nc.disposition} · {nc.clearedByName}
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--ash)' }}>{nc.clearanceRemarks || '—'}</div>
                          </div>
                        ) : (
                          <span style={{ fontSize: 12, color: 'var(--status-rejected)', fontWeight: 500 }}>
                            Awaiting Higher Authority
                          </span>
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6 }}>
                          {isLocked ? (
                            <button
                              className="btn"
                              style={{
                                minHeight: 30,
                                padding: '0 10px',
                                fontSize: 11,
                                background: 'var(--status-rejected)',
                                color: 'white',
                                gap: 4,
                              }}
                              onClick={() => {
                                setClearingTarget(nc);
                                setClearError(null);
                              }}
                            >
                              <Unlock size={12} /> Clear
                            </button>
                          ) : (
                            <span style={{ fontSize: 11, color: 'var(--ash)' }}>Closed</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ================================================================== */}
      {/* TAB 4: NFC WORKER BADGE REGISTRY & SHIFT TAP-IN LOG                */}
      {/* ================================================================== */}
      {tab === 'nfc' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Nfc size={18} color="var(--copper-bronze)" />
                <div>
                  <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
                    AQS-Vision User NFC Badge & Higher-Authority PIN Assignment
                  </h3>
                  <div style={{ fontSize: 12, color: 'var(--ash)' }}>
                    Click an NFC UID field and tap a physical RFID/NFC card on your USB reader to bind it directly to that user in PostgreSQL.
                  </div>
                </div>
              </div>
              {nfcSaveMsg && (
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 500,
                    color: nfcSaveMsg.type === 'ok' ? 'var(--status-completed)' : 'var(--status-rejected)',
                  }}
                >
                  {nfcSaveMsg.text}
                </span>
              )}
            </div>

            <div className="table-container" style={{ boxShadow: 'none', border: '1px solid var(--silk)' }}>
              <table>
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Role</th>
                    <th>NFC Badge UID</th>
                    <th>Authority PIN (Admin / Supervisor)</th>
                    <th>Save</th>
                  </tr>
                </thead>
                <tbody>
                  {nfcUsers.map((u) => {
                    const draft = nfcDrafts[u.id] || { nfcUid: u.nfcUid || '', authorityPin: '' };
                    const canClearNc = u.role === 'ADMIN' || u.role === 'SUPERVISOR';
                    return (
                      <tr key={u.id} style={{ borderBottom: '1px solid var(--silk)' }}>
                        <td>
                          <div style={{ fontWeight: 600, color: 'var(--charcoal)' }}>{u.fullName}</div>
                          <div className="font-mono" style={{ fontSize: 11, color: 'var(--ash)' }}>
                            @{u.username} {u.employeeCode ? `· ${u.employeeCode}` : ''}
                          </div>
                        </td>
                        <td>
                          <span className={canClearNc ? 'badge badge-in-progress' : 'badge badge-pending'}>
                            {u.role.replace('_', ' ')}
                          </span>
                        </td>
                        <td>
                          <input
                            className="input input-mono"
                            placeholder="Tap NFC card or type UID..."
                            value={draft.nfcUid}
                            onChange={(e) =>
                              setNfcDrafts((prev) => ({
                                ...prev,
                                [u.id]: { ...draft, nfcUid: e.target.value },
                              }))
                            }
                            style={{ minHeight: 34, maxWidth: 230 }}
                          />
                        </td>
                        <td>
                          {canClearNc ? (
                            <input
                              type="password"
                              className="input input-mono"
                              placeholder={u.hasAuthorityPin ? 'PIN configured (enter to change)' : 'Set 4-6 digit PIN...'}
                              value={draft.authorityPin}
                              onChange={(e) =>
                                setNfcDrafts((prev) => ({
                                  ...prev,
                                  [u.id]: { ...draft, authorityPin: e.target.value },
                                }))
                              }
                              style={{ minHeight: 34, maxWidth: 230 }}
                            />
                          ) : (
                            <span style={{ fontSize: 11, color: 'var(--ash)' }}>Operator level</span>
                          )}
                        </td>
                        <td>
                          <button
                            className="btn btn-secondary"
                            disabled={savingUserId === u.id}
                            onClick={() => handleSaveUserNfc(u.id)}
                            style={{ minHeight: 34, padding: '0 12px', fontSize: 12, gap: 6 }}
                          >
                            <Save size={13} /> {savingUserId === u.id ? 'Saving...' : 'Save'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Shift Tap-In History */}
          <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
            <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 12 }}>
              Worker NFC Shift Tap-In Audit Trail
            </h3>
            <div className="table-container" style={{ boxShadow: 'none', border: '1px solid var(--silk)' }}>
              <table>
                <thead>
                  <tr>
                    <th>Operator</th>
                    <th>NFC UID</th>
                    <th>Shift</th>
                    <th>Station</th>
                    <th>Tapped In (IST)</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {shiftSessions.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: 'center', padding: 28, color: 'var(--ash)' }}>
                        No NFC shift tap-ins logged yet.
                      </td>
                    </tr>
                  ) : (
                    shiftSessions.map((s) => (
                      <tr key={s.id} style={{ borderBottom: '1px solid var(--silk)' }}>
                        <td style={{ fontWeight: 500, color: 'var(--charcoal)' }}>{s.operatorName}</td>
                        <td className="font-mono" style={{ fontSize: 12 }}>{s.nfcUid}</td>
                        <td style={{ fontSize: 12 }}>{s.shiftName}</td>
                        <td className="font-mono" style={{ fontSize: 12 }}>{s.stationName}</td>
                        <td className="font-mono" style={{ fontSize: 12 }}>{formatIst(s.tappedInAt)}</td>
                        <td>
                          <span className={s.isActive ? 'badge badge-completed' : 'badge badge-pending'}>
                            {s.isActive ? 'ACTIVE ON SHIFT' : 'SIGNED OUT'}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* TAB 5: MULTI-YEAR ARCHIVING & ALLOCATED BACKUP FOLDER              */}
      {/* ================================================================== */}
      {tab === 'archive' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <HardDrive size={20} color="var(--copper-bronze)" />
                <div>
                  <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
                    Multi-Year Tamper-Proof Archive & Backup Vault
                  </h3>
                  <div className="font-mono" style={{ fontSize: 11, color: 'var(--ash)', marginTop: 2 }}>
                    Allocated Folder: {archives?.backupDir || '/var/backups/ppc-vision'} · {archives?.schedule || 'Daily 02:00 AM IST'}
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  className="btn btn-primary"
                  disabled={archiveBusy !== null}
                  style={{ minHeight: 36, gap: 6, fontSize: 12 }}
                  onClick={async () => {
                    setArchiveBusy('backup');
                    setArchiveNotice(null);
                    try {
                      const res = await triggerVisionBackupNow();
                      setArchiveNotice(`Backup written to ${res.archiveFile} (SHA-256: ${String(res.sha256).slice(0, 14)}...)`);
                      await fetchAll();
                    } catch (e: any) {
                      setArchiveNotice(e?.response?.data?.error || 'Backup failed.');
                    } finally {
                      setArchiveBusy(null);
                    }
                  }}
                >
                  <Archive size={14} /> {archiveBusy === 'backup' ? 'Backing up...' : 'Run Backup Now'}
                </button>
                <button
                  className="btn btn-secondary"
                  disabled={archiveBusy !== null}
                  style={{ minHeight: 36, gap: 6, fontSize: 12 }}
                  onClick={async () => {
                    const ok = window.confirm(
                      'Move inspections older than 365 days into compressed Cold Archive (.json.gz) and free those rows from the hot database?\n\nYou will still be able to search them anytime using Deep Cold-Archive Search below.'
                    );
                    if (!ok) return;
                    setArchiveBusy('cold');
                    setArchiveNotice(null);
                    try {
                      const res = await rotateVisionColdArchive(365, true);
                      setArchiveNotice(res.message || 'Cold archive rotation complete.');
                      await fetchAll();
                    } catch (e: any) {
                      setArchiveNotice(e?.response?.data?.error || 'Cold archive failed.');
                    } finally {
                      setArchiveBusy(null);
                    }
                  }}
                >
                  Cold-Archive &amp; Free Space (&gt;365d)
                </button>
              </div>
            </div>

            {archiveNotice && (
              <div style={{ marginTop: 12, padding: '10px 14px', borderRadius: 8, background: 'var(--status-completed-bg)', color: 'var(--status-completed)', fontSize: 12, fontWeight: 500 }}>
                {archiveNotice}
              </div>
            )}
          </div>

          {/* ── On-Demand Deep Cold-Archive Search (5–10+ Year History) ── */}
          <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
              <div>
                <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
                  Deep Cold-Archive Search (Multi-Year History)
                </h3>
                <p style={{ fontSize: 11, color: 'var(--ash)', margin: '3px 0 0' }}>
                  Streams compressed archives on demand without loading old years into the fast hot database.
                </p>
              </div>
              {coldSearchRes && (
                <span className="badge badge-queued font-mono" style={{ fontSize: 11 }}>
                  {coldSearchRes.matchCount} match(es) · {coldSearchRes.filesScanned} file(s) · {coldSearchRes.recordsScanned} recs · {coldSearchRes.durationMs} ms
                </span>
              )}
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setColdSearching(true);
                try {
                  const res = await searchVisionColdArchives({
                    query: coldQuery.trim(),
                    year: coldYear,
                    result: coldResultFilter,
                    limit: 150,
                  });
                  setColdSearchRes(res);
                } catch (err: any) {
                  setArchiveNotice(err?.response?.data?.error || 'Cold archive search failed.');
                } finally {
                  setColdSearching(false);
                }
              }}
              style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}
            >
              <div style={{ position: 'relative', flex: '1 1 240px' }}>
                <Search size={14} color="var(--ash)" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }} />
                <input
                  className="input input-mono"
                  style={{ paddingLeft: 32, minHeight: 36, fontSize: 12 }}
                  placeholder="Search 1–10 yr old Data Matrix, Part ID, Operator, NC Code..."
                  value={coldQuery}
                  onChange={(e) => setColdQuery(e.target.value)}
                />
              </div>
              <input
                className="input input-mono"
                style={{ width: 100, minHeight: 36, fontSize: 12 }}
                placeholder="Year (2026)"
                value={coldYear}
                onChange={(e) => setColdYear(e.target.value.replace(/[^0-9]/g, '').slice(0, 4))}
              />
              <select
                className="input"
                style={{ width: 115, minHeight: 36, fontSize: 12 }}
                value={coldResultFilter}
                onChange={(e) => setColdResultFilter(e.target.value as 'ALL' | 'PASS' | 'FAIL')}
              >
                <option value="ALL">All Results</option>
                <option value="PASS">PASS Only</option>
                <option value="FAIL">FAIL Only</option>
              </select>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={coldSearching}
                style={{ minHeight: 36, padding: '0 16px', fontSize: 12, gap: 6 }}
              >
                <Search size={13} /> {coldSearching ? 'Scanning Archives...' : 'Search Cold Archives'}
              </button>
            </form>

            {coldSearchRes && (
              <div className="table-container" style={{ marginTop: 14, border: '1px solid var(--silk)' }}>
                <table>
                  <thead>
                    <tr>
                      <th>Inspected At (IST)</th>
                      <th>Data Matrix / Part</th>
                      <th>Operator &amp; Shift</th>
                      <th>Verdict</th>
                      <th>Source Archive</th>
                    </tr>
                  </thead>
                  <tbody>
                    {coldSearchRes.matches.length === 0 ? (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', padding: 24, color: 'var(--ash)' }}>
                          No historical archive records matched your filter.
                        </td>
                      </tr>
                    ) : (
                      coldSearchRes.matches.map((m, i) => (
                        <tr key={`${m.dataMatrix}-${m.inspectedAt}-${i}`} style={{ borderBottom: '1px solid var(--silk)' }}>
                          <td className="font-mono" style={{ fontSize: 11 }}>{formatIst(m.inspectedAt)}</td>
                          <td>
                            <div className="font-mono" style={{ fontSize: 12, fontWeight: 600, color: 'var(--charcoal)' }}>
                              {m.dataMatrix || m.partId}
                            </div>
                            <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)' }}>
                              {m.partId} · Attempt #{m.scanAttempt}
                            </div>
                          </td>
                          <td>
                            <div style={{ fontSize: 12, color: 'var(--charcoal)' }}>{m.operatorName || 'Unassigned'}</div>
                            <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)' }}>{m.shiftName || '—'}</div>
                          </td>
                          <td>
                            {m.overallResult === 'PASS' ? (
                              <span className="badge badge-completed">PASS</span>
                            ) : (
                              <span className="badge badge-rejected">FAIL ({m.defectsFound})</span>
                            )}
                          </td>
                          <td className="font-mono" style={{ fontSize: 10, color: 'var(--ash)' }}>
                            {m.sourceArchive}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="table-container" style={{ border: '1px solid var(--silk)' }}>
            <table>
              <thead>
                <tr>
                  <th>Archive File</th>
                  <th>Type</th>
                  <th>Size</th>
                  <th>Saved At (IST)</th>
                  <th>Download</th>
                </tr>
              </thead>
              <tbody>
                {!archives || archives.files.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', padding: 36, color: 'var(--ash)' }}>
                      No archive files yet. Click <strong>Run Backup Now</strong> above (or wait for the automatic 02:00 AM IST daily backup).
                    </td>
                  </tr>
                ) : (
                  archives.files.map((f) => (
                    <tr key={f.relativePath} style={{ borderBottom: '1px solid var(--silk)' }}>
                      <td className="font-mono" style={{ fontSize: 12, fontWeight: 600, color: 'var(--charcoal)' }}>{f.relativePath}</td>
                      <td>
                        <span className={f.type === 'GZIP_ARCHIVE' ? 'badge badge-pending' : 'badge badge-completed'}>
                          {f.type === 'GZIP_ARCHIVE' ? 'GZIP JSON' : 'CSV'}
                        </span>
                      </td>
                      <td className="font-mono" style={{ fontSize: 12 }}>{(f.sizeBytes / 1024).toFixed(1)} KB</td>
                      <td className="font-mono" style={{ fontSize: 12 }}>{formatIst(f.modifiedAt)}</td>
                      <td>
                        <a
                          href={getVisionArchiveDownloadUrl(f.relativePath)}
                          className="btn btn-secondary"
                          style={{ minHeight: 28, padding: '0 10px', fontSize: 11, gap: 5, textDecoration: 'none' }}
                        >
                          <Download size={12} /> Download
                        </a>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Higher-Authority Clearance Modal */}
      {clearingTarget && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(28, 26, 24, 0.5)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
          }}
          onClick={() => setClearingTarget(null)}
        >
          <div
            className="card"
            style={{ width: 480, maxWidth: '94vw', padding: 26, background: 'var(--bone-white)', border: '1.5px solid var(--status-rejected)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <div className="font-mono" style={{ fontSize: 10, color: 'var(--status-rejected)', fontWeight: 700 }}>
                  HIGHER AUTHORITY NC CLEARANCE
                </div>
                <h3 style={{ fontSize: 17, fontWeight: 700, color: 'var(--charcoal)', margin: '2px 0 0' }}>
                  {clearingTarget.ncCode} · {clearingTarget.dataMatrix}
                </h3>
              </div>
              <button onClick={() => setClearingTarget(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ash)' }}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleClearNcSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--slate)', marginBottom: 4 }}>Supervisor NFC Badge Tap</label>
                <input
                  className="input input-mono"
                  placeholder="Tap Supervisor NFC badge..."
                  value={clearNfcUid}
                  onChange={(e) => setClearNfcUid(e.target.value)}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--slate)', marginBottom: 4 }}>Master Key or Authority PIN</label>
                <input
                  type="password"
                  className="input input-mono"
                  placeholder="Enter Master Key or PIN..."
                  value={clearPin}
                  onChange={(e) => setClearPin(e.target.value)}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--slate)', marginBottom: 4 }}>Disposition</label>
                <select className="input" value={clearDisposition} onChange={(e) => setClearDisposition(e.target.value)}>
                  <option value="QUARANTINED">Quarantined (Red Bin)</option>
                  <option value="REWORK">Sent for Rework / Re-Tapping</option>
                  <option value="SCRAP">Scrapped</option>
                  <option value="FALSE_ALARM_OVERRIDE">Verified OK (False Alarm Override)</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--slate)', marginBottom: 4 }}>Clearance Remarks *</label>
                <textarea
                  className="input"
                  rows={3}
                  required
                  placeholder="Document containment / corrective action..."
                  value={clearRemarks}
                  onChange={(e) => setClearRemarks(e.target.value)}
                  style={{ padding: 10 }}
                />
              </div>
              {clearError && <div style={{ fontSize: 12, color: 'var(--status-rejected)' }}>{clearError}</div>}
              <button
                type="submit"
                className="btn"
                disabled={submittingClear}
                style={{ background: 'var(--status-rejected)', color: 'white', gap: 8 }}
              >
                <Unlock size={15} /> {submittingClear ? 'Authorizing...' : 'Clear NC Lock & Resume Line'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
