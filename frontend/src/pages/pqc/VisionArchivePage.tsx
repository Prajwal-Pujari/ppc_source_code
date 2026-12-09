import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Archive,
  Download,
  HardDrive,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { useUiStore } from '@/store/uiStore';
import {
  getVisionArchives,
  triggerVisionBackupNow,
  rotateVisionColdArchive,
  getVisionArchiveDownloadUrl,
  restoreVisionArchiveFromPath,
  searchVisionColdArchives,
} from '@/api/vision.api';
import type {
  VisionArchiveListResponse,
  ColdArchiveSearchResponse,
} from '@/api/vision.api';

function formatIst(ts?: string | null) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function VisionArchivePage() {
  const setPageTitle = useUiStore((s: any) => s.setPageTitle);

  const [archives, setArchives] = useState<VisionArchiveListResponse | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Deep Cold-Archive Search State
  const [query, setQuery] = useState('');
  const [year, setYear] = useState('');
  const [resultFilter, setResultFilter] = useState<'ALL' | 'PASS' | 'FAIL'>('ALL');
  const [searching, setSearching] = useState(false);
  const [searchRes, setSearchRes] = useState<ColdArchiveSearchResponse | null>(null);

  useEffect(() => {
    setPageTitle('Archive & Backups');
  }, [setPageTitle]);

  const loadArchives = useCallback(async () => {
    try {
      const data = await getVisionArchives();
      setArchives(data);
    } catch (err) {
      console.error('Failed to load archives', err);
    }
  }, []);

  useEffect(() => {
    loadArchives();
  }, [loadArchives]);

  const handleBackupNow = async () => {
    setBusy('backup');
    setNotice(null);
    try {
      const res = await triggerVisionBackupNow();
      setNotice({
        type: 'ok',
        text: `Backup saved: ${res.archiveFile || res.csvFile} (${res.inspectionsCount ?? 0} inspections)`,
      });
      await loadArchives();
    } catch (e: any) {
      setNotice({ type: 'err', text: e?.response?.data?.error || 'Backup failed.' });
    } finally {
      setBusy(null);
    }
  };

  const handleColdRotate = async () => {
    const ok = window.confirm(
      'Move inspections older than 365 days into compressed Cold Archive (.json.gz) and free those rows from the hot database?\n\nYou can still search them anytime below.'
    );
    if (!ok) return;
    setBusy('cold');
    setNotice(null);
    try {
      const res = await rotateVisionColdArchive(365, true);
      setNotice({ type: 'ok', text: res.message || 'Cold archive rotation complete.' });
      await loadArchives();
    } catch (e: any) {
      setNotice({ type: 'err', text: e?.response?.data?.error || 'Cold archive failed.' });
    } finally {
      setBusy(null);
    }
  };

  const handleRestore = async (relativePath: string, filename: string) => {
    const ok = window.confirm(
      `Restore missing records from "${filename}"?\n\nExisting records in PostgreSQL will be preserved (no duplicates).`
    );
    if (!ok) return;
    setBusy(relativePath);
    setNotice(null);
    try {
      const res = await restoreVisionArchiveFromPath(relativePath);
      setNotice({ type: 'ok', text: res.message });
    } catch (e: any) {
      setNotice({ type: 'err', text: e?.response?.data?.error || 'Restore failed.' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24, maxWidth: 1120, margin: '0 auto' }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ fontSize: 18, fontWeight: 700, color: 'var(--charcoal)', margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <HardDrive size={19} color="var(--copper-bronze)" />
            Archive Vault &amp; Deep History Search
          </h2>
          <p style={{ fontSize: 12, color: 'var(--ash)', margin: '4px 0 0' }}>
            {archives?.backupDir || '/var/backups/ppc-vision'} · {archives?.schedule || 'Daily 02:00 AM IST'}
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Link
            to="/settings"
            className="btn btn-secondary"
            style={{ minHeight: 36, padding: '0 12px', fontSize: 12, gap: 6, textDecoration: 'none' }}
          >
            <Settings size={13} /> Folder Settings
          </Link>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy !== null}
            onClick={handleColdRotate}
            style={{ minHeight: 36, padding: '0 12px', fontSize: 12, gap: 6 }}
          >
            Cold-Archive (&gt;365d)
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy !== null}
            onClick={handleBackupNow}
            style={{ minHeight: 36, padding: '0 14px', fontSize: 12, gap: 6 }}
          >
            <Archive size={13} /> {busy === 'backup' ? 'Backing Up...' : 'Run Backup Now'}
          </button>
        </div>
      </div>

      {notice && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 8,
            background: notice.type === 'ok' ? '#f0fdf4' : '#fef2f2',
            border: `1px solid ${notice.type === 'ok' ? '#bbf7d0' : '#fecaca'}`,
            color: notice.type === 'ok' ? '#166534' : '#991b1b',
            fontSize: 12,
            fontWeight: 500,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          {notice.type === 'ok' ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
          <span>{notice.text}</span>
        </div>
      )}

      {/* On-Demand Deep Cold-Archive Search */}
      <div className="card" style={{ padding: 22 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
          <div>
            <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
              Deep Cold-Archive Search (5–10+ Year History)
            </h3>
            <p style={{ fontSize: 11, color: 'var(--ash)', margin: '3px 0 0' }}>
              Streams compressed archives on demand without slowing down daily inspection screens
            </p>
          </div>
          {searchRes && (
            <span className="badge badge-queued font-mono" style={{ fontSize: 11 }}>
              {searchRes.matchCount} match(es) · {searchRes.filesScanned} file(s) · {searchRes.durationMs} ms
            </span>
          )}
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setSearching(true);
            try {
              const res = await searchVisionColdArchives({
                query: query.trim(),
                year,
                result: resultFilter,
                limit: 150,
              });
              setSearchRes(res);
            } catch (err: any) {
              setNotice({ type: 'err', text: err?.response?.data?.error || 'Archive search failed.' });
            } finally {
              setSearching(false);
            }
          }}
          style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}
        >
          <div style={{ position: 'relative', flex: '1 1 240px' }}>
            <Search size={14} color="var(--ash)" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }} />
            <input
              className="input input-mono"
              style={{ paddingLeft: 32, minHeight: 36, fontSize: 12 }}
              placeholder="Search historical Data Matrix, Part ID, Operator, NC Code..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <input
            className="input input-mono"
            style={{ width: 100, minHeight: 36, fontSize: 12 }}
            placeholder="Year"
            value={year}
            onChange={(e) => setYear(e.target.value.replace(/[^0-9]/g, '').slice(0, 4))}
          />
          <select
            className="input"
            style={{ width: 115, minHeight: 36, fontSize: 12 }}
            value={resultFilter}
            onChange={(e) => setResultFilter(e.target.value as 'ALL' | 'PASS' | 'FAIL')}
          >
            <option value="ALL">All Results</option>
            <option value="PASS">PASS Only</option>
            <option value="FAIL">FAIL Only</option>
          </select>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={searching}
            style={{ minHeight: 36, padding: '0 16px', fontSize: 12, gap: 6 }}
          >
            <Search size={13} /> {searching ? 'Scanning...' : 'Search Archives'}
          </button>
        </form>

        {searchRes && (
          <div className="table-container" style={{ marginTop: 16, border: '1px solid var(--silk)' }}>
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
                {searchRes.matches.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', padding: 24, color: 'var(--ash)' }}>
                      No historical archive records matched.
                    </td>
                  </tr>
                ) : (
                  searchRes.matches.map((m, i) => (
                    <tr key={`${m.dataMatrix}-${m.inspectedAt}-${i}`} style={{ borderBottom: '1px solid var(--silk)' }}>
                      <td className="font-mono" style={{ fontSize: 11 }}>{formatIst(m.inspectedAt)}</td>
                      <td>
                        <div className="font-mono" style={{ fontSize: 12, fontWeight: 600, color: 'var(--charcoal)' }}>
                          {m.dataMatrix || m.partId}
                        </div>
                        <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)' }}>
                          Attempt #{m.scanAttempt}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontSize: 12 }}>{m.operatorName || 'Unassigned'}</div>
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

      {/* Stored Backup Files */}
      <div className="card" style={{ padding: 22 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div>
            <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
              Stored Backup Files ({archives?.totalFiles ?? 0})
            </h3>
            <p style={{ fontSize: 11, color: 'var(--ash)', margin: '2px 0 0' }}>
              Total size: {formatBytes(archives?.totalSizeBytes ?? 0)}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={loadArchives}
            style={{ minHeight: 32, padding: '0 12px', fontSize: 11, gap: 5 }}
          >
            <RefreshCw size={12} /> Refresh
          </button>
        </div>

        <div className="table-container" style={{ border: '1px solid var(--silk)' }}>
          <table>
            <thead>
              <tr>
                <th>Archive File</th>
                <th>Type</th>
                <th style={{ textAlign: 'right' }}>Size</th>
                <th>Saved At (IST)</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {!archives || archives.files.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', padding: 32, color: 'var(--ash)' }}>
                    No archive files yet. Click <strong>Run Backup Now</strong> above.
                  </td>
                </tr>
              ) : (
                archives.files.map((f) => (
                  <tr key={f.relativePath} style={{ borderBottom: '1px solid var(--silk)' }}>
                    <td className="font-mono" style={{ fontSize: 12, fontWeight: 600, color: 'var(--charcoal)' }}>
                      {f.relativePath}
                    </td>
                    <td>
                      <span className={f.type === 'GZIP_ARCHIVE' ? 'badge badge-pending' : 'badge badge-completed'}>
                        {f.type === 'GZIP_ARCHIVE' ? 'JSON.GZ' : 'CSV'}
                      </span>
                    </td>
                    <td className="font-mono" style={{ textAlign: 'right', fontSize: 12 }}>
                      {formatBytes(f.sizeBytes)}
                    </td>
                    <td className="font-mono" style={{ fontSize: 11, color: 'var(--slate)' }}>
                      {formatIst(f.modifiedAt)}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', gap: 6 }}>
                        {f.type === 'GZIP_ARCHIVE' && (
                          <button
                            type="button"
                            className="btn btn-secondary"
                            disabled={busy !== null}
                            onClick={() => handleRestore(f.relativePath, f.filename)}
                            style={{ minHeight: 28, padding: '0 10px', fontSize: 11, gap: 5 }}
                          >
                            <RotateCcw size={11} /> Restore
                          </button>
                        )}
                        <a
                          href={getVisionArchiveDownloadUrl(f.relativePath)}
                          download={f.filename}
                          className="btn btn-secondary"
                          style={{ minHeight: 28, padding: '0 10px', fontSize: 11, gap: 5, textDecoration: 'none' }}
                        >
                          <Download size={11} /> Download
                        </a>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
