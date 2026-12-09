import { useCallback, useEffect, useState } from 'react';
import { Nfc, RefreshCw, Save, CheckCircle2, AlertCircle, Clock } from 'lucide-react';
import { useUiStore } from '@/store/uiStore';
import {
  getNfcUsers,
  updateUserNfcBadge,
  getNfcShiftSessions,
} from '@/api/vision.api';
import type { VisionNfcUser, VisionNfcShiftSession } from '@/api/vision.api';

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

export default function VisionNfcShiftsPage() {
  const setPageTitle = useUiStore((s: any) => s.setPageTitle);

  const [users, setUsers] = useState<VisionNfcUser[]>([]);
  const [sessions, setSessions] = useState<VisionNfcShiftSession[]>([]);
  const [drafts, setDrafts] = useState<Record<string, { nfcUid: string; authorityPin: string }>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setPageTitle('NFC / RFID & Shifts');
  }, [setPageTitle]);

  const loadData = useCallback(async () => {
    try {
      const [uList, sList] = await Promise.all([getNfcUsers(), getNfcShiftSessions()]);
      setUsers(uList);
      setSessions(sList);
      setDrafts((prev) => {
        const next = { ...prev };
        for (const u of uList) {
          if (!next[u.id]) {
            next[u.id] = { nfcUid: u.nfcUid || '', authorityPin: '' };
          }
        }
        return next;
      });
    } catch (err) {
      console.error('Failed to load NFC/RFID & Shift data', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSaveBadge = async (userId: string) => {
    const draft = drafts[userId];
    if (!draft) return;
    setSavingId(userId);
    setNotice(null);
    try {
      await updateUserNfcBadge(userId, {
        nfcUid: draft.nfcUid.trim(),
        authorityPin: draft.authorityPin.trim() || undefined,
      });
      setNotice({ type: 'ok', text: 'RFID / NFC badge and PIN saved.' });
      setDrafts((prev) => ({ ...prev, [userId]: { ...prev[userId], authorityPin: '' } }));
      await loadData();
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.response?.data?.error || 'Failed to save badge.' });
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24, maxWidth: 1120, margin: '0 auto' }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ fontSize: 18, fontWeight: 700, color: 'var(--charcoal)', margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Nfc size={19} color="var(--copper-bronze)" />
            RFID / NFC Badges &amp; Shift Sessions
          </h2>
          <p style={{ fontSize: 12, color: 'var(--ash)', margin: '4px 0 0' }}>
            Click a badge box, tap any 125 kHz RFID or 13.56 MHz NFC card on the USB reader, and save
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={loadData}
          style={{ minHeight: 36, padding: '0 14px', fontSize: 12, gap: 6 }}
        >
          <RefreshCw size={13} /> Refresh
        </button>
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

      {/* Registered Users & Badge Assignment */}
      <div className="card" style={{ padding: 22 }}>
        <div style={{ marginBottom: 16 }}>
          <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
            Worker &amp; Supervisor Badge Assignment
          </h3>
          <p style={{ fontSize: 11, color: 'var(--ash)', margin: '3px 0 0' }}>
            Supervisors and Admins with a registered badge or PIN can clear Hard NC Line-Stops
          </p>
        </div>

        <div className="table-container" style={{ border: '1px solid var(--silk)' }}>
          <table>
            <thead>
              <tr>
                <th>Employee</th>
                <th>Role</th>
                <th>RFID / NFC Badge UID</th>
                <th>Authority PIN (Optional)</th>
                <th style={{ textAlign: 'right' }}>Save</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', padding: 32, color: 'var(--ash)' }}>
                    Loading users...
                  </td>
                </tr>
              ) : users.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', padding: 32, color: 'var(--ash)' }}>
                    No users found.
                  </td>
                </tr>
              ) : (
                users.map((u) => {
                  const d = drafts[u.id] || { nfcUid: u.nfcUid || '', authorityPin: '' };
                  return (
                    <tr key={u.id} style={{ borderBottom: '1px solid var(--silk)' }}>
                      <td>
                        <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--charcoal)' }}>{u.fullName}</div>
                        <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)' }}>
                          {u.username} {u.employeeCode ? `· ${u.employeeCode}` : ''}
                        </div>
                      </td>
                      <td>
                        <span className="badge badge-queued" style={{ fontSize: 10 }}>
                          {u.role.replace('_', ' ')}
                        </span>
                      </td>
                      <td>
                        <input
                          className="input input-mono"
                          style={{ minHeight: 34, fontSize: 12, maxWidth: 220 }}
                          placeholder="Tap card to capture UID..."
                          value={d.nfcUid}
                          onChange={(e) =>
                            setDrafts((prev) => ({ ...prev, [u.id]: { ...d, nfcUid: e.target.value } }))
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="password"
                          className="input input-mono"
                          style={{ minHeight: 34, fontSize: 12, maxWidth: 160 }}
                          placeholder={u.hasAuthorityPin ? 'PIN saved (change)' : 'Set PIN'}
                          value={d.authorityPin}
                          onChange={(e) =>
                            setDrafts((prev) => ({ ...prev, [u.id]: { ...d, authorityPin: e.target.value } }))
                          }
                        />
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={savingId === u.id}
                          onClick={() => handleSaveBadge(u.id)}
                          style={{ minHeight: 32, padding: '0 12px', fontSize: 11, gap: 5 }}
                        >
                          <Save size={12} /> {savingId === u.id ? 'Saving...' : 'Save'}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recent Shift Tap-In Log */}
      <div className="card" style={{ padding: 22 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
          <Clock size={16} color="var(--copper-bronze)" />
          <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
            Recent Shift Sessions ({sessions.length})
          </h3>
        </div>

        <div className="table-container" style={{ border: '1px solid var(--silk)' }}>
          <table>
            <thead>
              <tr>
                <th>Operator</th>
                <th>Badge UID</th>
                <th>Shift &amp; Station</th>
                <th>Tapped In (IST)</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {sessions.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', padding: 28, color: 'var(--ash)' }}>
                    No shift tap-in sessions recorded yet.
                  </td>
                </tr>
              ) : (
                sessions.map((s) => (
                  <tr key={s.id} style={{ borderBottom: '1px solid var(--silk)' }}>
                    <td>
                      <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--charcoal)' }}>{s.operatorName}</div>
                      <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)' }}>{s.role}</div>
                    </td>
                    <td className="font-mono" style={{ fontSize: 12 }}>{s.nfcUid}</td>
                    <td>
                      <div style={{ fontSize: 12, color: 'var(--charcoal)' }}>{s.shiftName}</div>
                      <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)' }}>{s.stationName}</div>
                    </td>
                    <td className="font-mono" style={{ fontSize: 11, color: 'var(--slate)' }}>
                      {formatIst(s.tappedInAt)}
                    </td>
                    <td>
                      {s.isActive ? (
                        <span className="badge badge-completed">ACTIVE</span>
                      ) : (
                        <span className="badge badge-queued">SIGNED OUT</span>
                      )}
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
