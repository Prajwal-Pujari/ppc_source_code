import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Lock,
  RefreshCw,
  Repeat,
  Search,
  Unlock,
  X,
} from 'lucide-react';
import { useUiStore } from '@/store/uiStore';
import { getVisionNcs, clearVisionNc, getNfcUsers } from '@/api/vision.api';
import type { VisionNcEscalation, VisionNfcUser } from '@/api/vision.api';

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

function downloadNcCsv(rows: VisionNcEscalation[]) {
  const headers = [
    'NC Code',
    'Status',
    'Data Matrix',
    'Part ID',
    'Missing Operation',
    'Balloon',
    'AI Class',
    'AI Confidence %',
    'Operator',
    'Shift',
    'Station',
    'Repeat Scans',
    'Escalated At (IST)',
    'Disposition',
    'Cleared By',
    'Clearance Remarks',
    'Cleared At (IST)',
  ];
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [
    headers.map(esc).join(','),
    ...rows.map((nc) =>
      [
        nc.ncCode,
        nc.status,
        nc.dataMatrix,
        nc.partId,
        nc.missingOperationName,
        nc.balloon || '',
        nc.aiClass || '',
        nc.aiConfidence != null ? Math.round(nc.aiConfidence * 100) : '',
        nc.operatorName || 'Unassigned',
        nc.shiftName || '',
        nc.stationName || '',
        nc.repeatScanCount || 0,
        formatIst(nc.escalatedAt),
        nc.disposition || '',
        nc.clearedByName || '',
        nc.clearanceRemarks || '',
        formatIst(nc.clearedAt),
      ]
        .map(esc)
        .join(',')
    ),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `aqs_vision_nc_records_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export default function NcRecordsPage() {
  const setPageTitle = useUiStore((s: any) => s.setPageTitle);

  const [records, setRecords] = useState<VisionNcEscalation[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'LOCKED' | 'CLEARED' | 'REPEAT'>('ALL');
  const [search, setSearch] = useState('');

  // Higher-Authority Clearance Modal State
  const [clearingTarget, setClearingTarget] = useState<VisionNcEscalation | null>(null);
  const [clearNfcUid, setClearNfcUid] = useState('');
  const [clearPin, setClearPin] = useState('');
  const [clearDisposition, setClearDisposition] = useState('QUARANTINED');
  const [clearRemarks, setClearRemarks] = useState('');
  const [clearError, setClearError] = useState<string | null>(null);
  const [submittingClear, setSubmittingClear] = useState(false);
  const [nfcUsers, setNfcUsers] = useState<VisionNfcUser[]>([]);

  useEffect(() => {
    setPageTitle('NC Records');
    getNfcUsers().then(setNfcUsers).catch(() => {});
  }, [setPageTitle]);

  const matchedAuthority = useMemo(() => {
    const uid = clearNfcUid.trim().toUpperCase();
    if (!uid) return null;
    return (
      nfcUsers.find(
        (u) =>
          (u.nfcUid && u.nfcUid.toUpperCase() === uid) ||
          (u.employeeCode && u.employeeCode.toUpperCase() === uid)
      ) || null
    );
  }, [clearNfcUid, nfcUsers]);

  const fetchNcs = useCallback(async () => {
    try {
      const list = await getVisionNcs({ status: 'ALL' });
      setRecords(list);
    } catch (err) {
      console.error('Failed to fetch Vision NC records', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchNcs();
    const timer = setInterval(fetchNcs, 15000);
    const onLive = () => fetchNcs();
    window.addEventListener('aqs-vision-live-update', onLive);
    return () => {
      clearInterval(timer);
      window.removeEventListener('aqs-vision-live-update', onLive);
    };
  }, [fetchNcs]);

  const stats = useMemo(() => {
    const locked = records.filter((r) => r.status === 'LOCKED').length;
    const cleared = records.filter((r) => r.status === 'CLEARED').length;
    const repeat = records.filter((r) => (r.repeatScanCount || 0) > 0).length;
    return { total: records.length, locked, cleared, repeat };
  }, [records]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return records.filter((nc) => {
      if (statusFilter === 'LOCKED' && nc.status !== 'LOCKED') return false;
      if (statusFilter === 'CLEARED' && nc.status !== 'CLEARED') return false;
      if (statusFilter === 'REPEAT' && !(nc.repeatScanCount > 0)) return false;
      if (!q) return true;
      return (
        (nc.ncCode || '').toLowerCase().includes(q) ||
        (nc.dataMatrix || '').toLowerCase().includes(q) ||
        (nc.partId || '').toLowerCase().includes(q) ||
        (nc.missingOperationName || '').toLowerCase().includes(q) ||
        (nc.operatorName || '').toLowerCase().includes(q) ||
        (nc.shiftName || '').toLowerCase().includes(q) ||
        (nc.disposition || '').toLowerCase().includes(q)
      );
    });
  }, [records, statusFilter, search]);

  const handleClearSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clearingTarget) return;
    if (!clearRemarks.trim()) {
      setClearError('Please enter the reason / corrective action remarks before clearing.');
      return;
    }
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
      await fetchNcs();
    } catch (err: any) {
      setClearError(err?.response?.data?.error || 'Authorization rejected. Check RFID badge or PIN.');
    } finally {
      setSubmittingClear(false);
    }
  };

  // Global USB RFID tap capture while Clear NC Modal is open:
  // Captures the badge UID and displays the Administrator/Supervisor details WITHOUT prematurely submitting
  // so the authority can pick Disposition, enter PIN/Reason, and click Clear.
  useEffect(() => {
    if (!clearingTarget) return;
    let buf = '';
    let lastTs = 0;
    const onKey = (e: KeyboardEvent) => {
      const now = Date.now();
      const gap = now - lastTs;
      if (e.key === 'Enter') {
        const uid = buf.trim();
        buf = '';
        if (uid.length >= 6 && uid.length <= 20 && /^[0-9A-Za-z]+$/.test(uid) && gap < 120) {
          e.preventDefault();
          e.stopPropagation();
          setClearNfcUid(uid);
          setClearError(null);
        }
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        buf = gap > 90 ? e.key : buf + e.key;
        lastTs = now;
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [clearingTarget]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ fontSize: 18, fontWeight: 700, color: 'var(--charcoal)', margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={19} color="var(--status-rejected)" />
            AQS-Vision Non-Conformance (NC) Records
          </h2>
          <p style={{ fontSize: 12, color: 'var(--ash)', margin: '4px 0 0' }}>
            Live optical defect escalations, missing machining operations, and Higher-Authority clearances
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={fetchNcs}
            style={{ minHeight: 36, padding: '0 12px', fontSize: 12, gap: 6 }}
          >
            <RefreshCw size={13} /> Refresh
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => downloadNcCsv(filtered)}
            disabled={filtered.length === 0}
            style={{ minHeight: 36, padding: '0 14px', fontSize: 12, gap: 6 }}
          >
            <Download size={13} /> Export CSV ({filtered.length})
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 14 }}>
        <div className="card" style={{ padding: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ash)' }}>
            Total NC Records
          </div>
          <div className="font-mono" style={{ fontSize: 26, fontWeight: 700, color: 'var(--charcoal)', marginTop: 6 }}>
            {stats.total}
          </div>
        </div>
        <div
          className="card"
          style={{
            padding: 16,
            borderColor: stats.locked > 0 ? 'rgba(139, 58, 58, 0.45)' : 'var(--silk)',
            background: stats.locked > 0 ? '#FDF7F7' : 'var(--warm-white)',
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--status-rejected)' }}>
            Active Line-Stops
          </div>
          <div className="font-mono" style={{ fontSize: 26, fontWeight: 700, color: 'var(--status-rejected)', marginTop: 6 }}>
            {stats.locked}
          </div>
        </div>
        <div className="card" style={{ padding: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--status-completed)' }}>
            Cleared NCs
          </div>
          <div className="font-mono" style={{ fontSize: 26, fontWeight: 700, color: 'var(--status-completed)', marginTop: 6 }}>
            {stats.cleared}
          </div>
        </div>
        <div className="card" style={{ padding: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--copper-bronze)' }}>
            Repeat-NC Parts
          </div>
          <div className="font-mono" style={{ fontSize: 26, fontWeight: 700, color: 'var(--copper-bronze)', marginTop: 6 }}>
            {stats.repeat}
          </div>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="card" style={{ padding: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {(
            [
              { id: 'ALL', label: `All (${stats.total})` },
              { id: 'LOCKED', label: `Locked (${stats.locked})` },
              { id: 'CLEARED', label: `Cleared (${stats.cleared})` },
              { id: 'REPEAT', label: `Repeat-NC (${stats.repeat})` },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setStatusFilter(f.id)}
              style={{
                padding: '6px 12px',
                borderRadius: 8,
                border: `1px solid ${statusFilter === f.id ? 'var(--copper-bronze)' : 'var(--silk)'}`,
                background: statusFilter === f.id ? 'var(--copper-bronze)' : 'var(--bone-white)',
                color: statusFilter === f.id ? '#FFFFFF' : 'var(--slate)',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div style={{ position: 'relative', flex: '1 1 240px', maxWidth: 360 }}>
          <Search size={14} color="var(--ash)" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }} />
          <input
            type="text"
            className="input input-mono"
            style={{ paddingLeft: 32, minHeight: 34, fontSize: 12 }}
            placeholder="Search NC code, Data Matrix, operation, operator..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {/* Actual Vision NC Table */}
      <div className="table-container" style={{ border: '1px solid var(--silk)' }}>
        <table>
          <thead>
            <tr>
              <th>NC Code &amp; Status</th>
              <th>Data Matrix &amp; Time (IST)</th>
              <th>Missing Operation / Defect</th>
              <th>Operator &amp; Shift</th>
              <th>Repeat Scans</th>
              <th>Disposition &amp; Clearance</th>
              <th style={{ textAlign: 'right' }}>Action</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', padding: 40, color: 'var(--ash)' }}>
                  Loading NC records...
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', padding: 40, color: 'var(--ash)' }}>
                  No Vision NC records match the current filter.
                </td>
              </tr>
            ) : (
              filtered.map((nc) => {
                const isLocked = nc.status === 'LOCKED';
                return (
                  <tr
                    key={nc.id}
                    style={{
                      borderBottom: '1px solid var(--silk)',
                      background: isLocked ? '#FDF7F7' : 'transparent',
                    }}
                  >
                    <td>
                      <div className="font-mono" style={{ fontWeight: 700, fontSize: 12, color: 'var(--charcoal)' }}>
                        {nc.ncCode}
                      </div>
                      <span
                        className={isLocked ? 'badge badge-rejected' : 'badge badge-completed'}
                        style={{ marginTop: 4, gap: 4, fontSize: 10 }}
                      >
                        {isLocked ? <Lock size={10} /> : <CheckCircle2 size={10} />}
                        {nc.status}
                      </span>
                    </td>
                    <td>
                      <div className="font-mono" style={{ fontWeight: 600, fontSize: 12, color: 'var(--charcoal)' }}>
                        {nc.dataMatrix}
                      </div>
                      <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)', marginTop: 2 }}>
                        {formatIst(nc.escalatedAt)}
                      </div>
                    </td>
                    <td>
                      <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--status-rejected)' }}>
                        {nc.missingOperationName}
                      </div>
                      <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)', marginTop: 2 }}>
                        {nc.balloon || nc.partId} · {nc.aiClass || nc.defectType || 'DEFECT'}
                        {nc.aiConfidence != null ? ` (${Math.round(nc.aiConfidence * 100)}%)` : ''}
                      </div>
                    </td>
                    <td>
                      <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--charcoal)' }}>
                        {nc.operatorName || 'Unassigned'}
                      </div>
                      <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)', marginTop: 2 }}>
                        {nc.shiftName || '—'} · {nc.stationName || 'STATION-1'}
                      </div>
                    </td>
                    <td>
                      {nc.repeatScanCount > 0 ? (
                        <span className="badge badge-rework" style={{ gap: 4, fontSize: 10 }}>
                          <Repeat size={10} /> {nc.repeatScanCount} repeat(s)
                        </span>
                      ) : (
                        <span className="font-mono" style={{ fontSize: 12, color: 'var(--ash)' }}>0</span>
                      )}
                    </td>
                    <td>
                      {nc.status === 'CLEARED' ? (
                        <div>
                          <span className="badge badge-queued" style={{ fontSize: 10 }}>
                            {nc.disposition || 'CLEARED'}
                          </span>
                          <div style={{ fontSize: 11, color: 'var(--charcoal)', marginTop: 4 }}>
                            {nc.clearedByName || 'Authority'} ({nc.clearedByRole || 'ADMIN'})
                          </div>
                          {nc.clearanceRemarks && (
                            <div style={{ fontSize: 11, color: 'var(--ash)', marginTop: 2, maxWidth: 240 }}>
                              {nc.clearanceRemarks}
                            </div>
                          )}
                          <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)', marginTop: 2 }}>
                            {formatIst(nc.clearedAt)}
                          </div>
                        </div>
                      ) : (
                        <span style={{ fontSize: 11, color: 'var(--status-rejected)', fontWeight: 600 }}>
                          Pending Higher Authority Clearance
                        </span>
                      )}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {isLocked ? (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            setClearingTarget(nc);
                            setClearError(null);
                          }}
                          style={{
                            minHeight: 30,
                            padding: '0 12px',
                            fontSize: 11,
                            gap: 5,
                            background: 'var(--status-rejected)',
                            color: '#FFFFFF',
                          }}
                        >
                          <Unlock size={12} /> Clear NC
                        </button>
                      ) : (
                        <span style={{ fontSize: 11, color: 'var(--ash)' }}>Closed</span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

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
            style={{
              width: 480,
              maxWidth: '94vw',
              padding: 26,
              background: 'var(--bone-white)',
              border: '1.5px solid var(--status-rejected)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <div className="font-mono" style={{ fontSize: 10, color: 'var(--status-rejected)', fontWeight: 700 }}>
                  HIGHER AUTHORITY NC CLEARANCE
                </div>
                <h3 style={{ fontSize: 16, fontWeight: 700, color: 'var(--charcoal)', margin: '2px 0 0' }}>
                  {clearingTarget.ncCode} · {clearingTarget.dataMatrix}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setClearingTarget(null)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ash)' }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleClearSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--slate)', marginBottom: 4 }}>
                  Supervisor / Admin RFID Badge Tap
                </label>
                <input
                  autoFocus
                  className="input input-mono"
                  placeholder="Tap Admin / Supervisor RFID card..."
                  value={clearNfcUid}
                  onChange={(e) => setClearNfcUid(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.preventDefault();
                  }}
                />
                {clearNfcUid.trim() && (
                  <div
                    style={{
                      marginTop: 6,
                      padding: '8px 10px',
                      borderRadius: 8,
                      fontSize: 11,
                      background: matchedAuthority ? '#ECFDF5' : '#FFFBEB',
                      border: `1px solid ${matchedAuthority ? '#A7F3D0' : '#FDE68A'}`,
                      color: matchedAuthority ? '#065F46' : '#92400E',
                      fontWeight: 600,
                    }}
                  >
                    {matchedAuthority
                      ? `Identified: ${matchedAuthority.fullName} (${matchedAuthority.role}) · Badge ${clearNfcUid.trim()}`
                      : `Card ${clearNfcUid.trim()} tapped (not linked to an Admin/Supervisor in Users yet)`}
                  </div>
                )}
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--slate)', marginBottom: 4 }}>
                  Master Key or Authority PIN
                </label>
                <input
                  type="password"
                  className="input input-mono"
                  placeholder="Enter Master Key or PIN..."
                  value={clearPin}
                  onChange={(e) => setClearPin(e.target.value)}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--slate)', marginBottom: 4 }}>
                  Disposition
                </label>
                <select className="input" value={clearDisposition} onChange={(e) => setClearDisposition(e.target.value)}>
                  <option value="QUARANTINED">Quarantined (Red Bin)</option>
                  <option value="REWORK">Sent for Rework / Re-Tapping</option>
                  <option value="SCRAP">Scrapped</option>
                  <option value="FALSE_ALARM_OVERRIDE">Verified OK (False Alarm Override)</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--slate)', marginBottom: 4 }}>
                  Reason / Clearance Remarks *
                </label>
                <textarea
                  className="input"
                  rows={3}
                  required
                  placeholder="Enter reason / corrective action before clearing..."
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
