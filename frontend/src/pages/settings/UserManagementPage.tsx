import { useState, useEffect, useRef } from 'react';
import {
  getUsersApi,
  updateUserApi,
  toggleUserPermissionApi,
  toggleCalibrationWorkerApi,
  updateUserSignatureApi,
} from '@/api/users.api';
import { getNfcUsers, updateUserNfcBadge, getNfcShiftSessions, getAuthAuditLogs } from '@/api/vision.api';
import type { VisionNfcShiftSession, AuthAuditLogItem } from '@/api/vision.api';
import { useAuthStore } from '@/store/authStore';
import { useNotificationStore } from '@/store/notificationStore';
import type { User, UserRole } from '@/types/domain.types';
import {
  ASSIGNABLE_SIDEBAR_MODULES,
  getDefaultPathsForRole,
  isSuperAdminUser,
  isDeveloperUser,
  parseAllowedSidebarPaths,
} from '@/lib/sidebarPermissions';
import {
  Plus,
  Shield,
  User as UserIcon,
  Settings2,
  RefreshCw,
  PenTool,
  Upload,
  Check,
  X,
  Nfc,
  Save,
  Clock,
  Eye,
  EyeOff,
  Mail,
  Phone,
  SlidersHorizontal,
  Lock,
  LayoutList,
} from 'lucide-react';
import UserCreateForm from './components/UserCreateForm';

interface EditDraft {
  fullName: string;
  email: string;
  phone: string;
  department: string;
  employeeCode: string;
  role: UserRole;
  useDefaultSidebar: boolean;
  allowedSidebarPaths: string[];
}

export default function UserManagementPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreateForm, setShowCreateForm] = useState(false);

  // Signature modal
  const [editingSignUser, setEditingSignUser] = useState<User | null>(null);
  const [signInput, setSignInput] = useState('');
  const [savingSign, setSavingSign] = useState(false);

  // Profile & Sidebar Access modal
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  // Inline RFID / NFC Badge & PIN drafts
  const [nfcDrafts, setNfcDrafts] = useState<Record<string, { nfcUid: string; authorityPin: string; hasPin: boolean }>>({});
  const [visiblePins, setVisiblePins] = useState<Record<string, boolean>>({});
  const [savingBadgeId, setSavingBadgeId] = useState<string | null>(null);

  // Shift & Audit logs
  const [shiftSessions, setShiftSessions] = useState<VisionNfcShiftSession[]>([]);
  const [authLogs, setAuthLogs] = useState<AuthAuditLogItem[]>([]);
  const [authRoleFilter, setAuthRoleFilter] = useState<string>('ALL');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const currentUser = useAuthStore((s) => s.user);
  const updateCurrentAuthUser = useAuthStore((s) => s.updateUser);
  const addNotification = useNotificationStore((s) => s.addNotification);

  const fetchUsers = async () => {
    setLoading(true);
    try {
      const [res, nfcList, sessList, auditList] = await Promise.all([
        getUsersApi(),
        getNfcUsers().catch(() => []),
        getNfcShiftSessions().catch(() => []),
        getAuthAuditLogs().catch(() => []),
      ]);
      setUsers(res.data);
      setShiftSessions(sessList);
      setAuthLogs(auditList);
      setNfcDrafts((prev) => {
        const next = { ...prev };
        for (const nu of nfcList) {
          next[nu.id] = {
            nfcUid: nu.nfcUid || '',
            authorityPin: nu.authorityPin || '',
            hasPin: Boolean(nu.hasAuthorityPin),
          };
        }
        return next;
      });
    } catch {
      addNotification('Error', 'Failed to load users', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchUsers();
  }, []);

  const handleSaveNfcBadge = async (userId: string) => {
    const draft = nfcDrafts[userId] || { nfcUid: '', authorityPin: '', hasPin: false };
    setSavingBadgeId(userId);
    try {
      await updateUserNfcBadge(userId, {
        nfcUid: draft.nfcUid.trim(),
        authorityPin: draft.authorityPin.trim() || undefined,
      });
      addNotification('Success', 'RFID / NFC badge & PIN saved for user', 'success');
      await fetchUsers();
    } catch (error: any) {
      addNotification('Error', error?.response?.data?.error || 'Failed to save RFID / NFC badge', 'error');
    } finally {
      setSavingBadgeId(null);
    }
  };

  const openEditModal = (u: User) => {
    const customPaths = parseAllowedSidebarPaths(u);
    const useDefault = customPaths === null;
    setEditingUser(u);
    setEditDraft({
      fullName: u.fullName || '',
      email: u.email || '',
      phone: u.phone || '',
      department: u.department || '',
      employeeCode: u.employeeCode || '',
      role: u.role,
      useDefaultSidebar: useDefault,
      allowedSidebarPaths: useDefault ? getDefaultPathsForRole(u.role) : customPaths,
    });
  };

  const toggleEditSidebarPath = (path: string) => {
    setEditDraft((prev) => {
      if (!prev) return prev;
      const exists = prev.allowedSidebarPaths.includes(path);
      return {
        ...prev,
        useDefaultSidebar: false,
        allowedSidebarPaths: exists
          ? prev.allowedSidebarPaths.filter((p) => p !== path)
          : [...prev.allowedSidebarPaths, path],
      };
    });
  };

  const handleSaveUserEdit = async () => {
    if (!editingUser || !editDraft) return;
    if (!editDraft.fullName.trim()) {
      addNotification('Validation', 'Full name cannot be empty', 'error');
      return;
    }
    if (editDraft.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(editDraft.email.trim())) {
      addNotification('Validation', 'Please enter a valid email address', 'error');
      return;
    }
    if (editDraft.phone.trim() && !/^\d{10}$/.test(editDraft.phone.trim())) {
      addNotification('Validation', 'Phone number must be 10 digits', 'error');
      return;
    }

    setSavingEdit(true);
    try {
      const targetIsSuper = isSuperAdminUser(editingUser);
      const res = await updateUserApi(editingUser.id, {
        fullName: editDraft.fullName.trim(),
        email: editDraft.email.trim(),
        phone: editDraft.phone.trim(),
        department: editDraft.department.trim(),
        employeeCode: editDraft.employeeCode.trim(),
        role: targetIsSuper ? 'ADMIN' : editDraft.role,
        useDefaultSidebar: targetIsSuper ? true : editDraft.useDefaultSidebar,
        allowedSidebarPaths: targetIsSuper || editDraft.useDefaultSidebar ? [] : editDraft.allowedSidebarPaths,
      });

      // Live-update current user's sidebar if they edited themselves
      if (currentUser?.id === editingUser.id && res.data) {
        updateCurrentAuthUser({
          fullName: res.data.fullName,
          email: res.data.email ?? null,
          role: res.data.role,
          isSuperAdmin: isSuperAdminUser(res.data),
          isDeveloper: isDeveloperUser(res.data),
          authorityTier: res.data.authorityTier,
          allowedSidebarPaths: parseAllowedSidebarPaths(res.data),
        });
      }

      addNotification('Success', `Updated profile & sidebar access for ${editDraft.fullName.trim()}`, 'success');
      setEditingUser(null);
      setEditDraft(null);
      await fetchUsers();
    } catch (error: any) {
      addNotification(
        'Error',
        error?.response?.data?.message || error?.response?.data?.error || 'Failed to update user',
        'error'
      );
    } finally {
      setSavingEdit(false);
    }
  };

  const handleTogglePermission = async (userId: string, currentStatus: boolean) => {
    try {
      await toggleUserPermissionApi(userId, !currentStatus);
      addNotification('Success', 'User permissions updated', 'success');
      fetchUsers();
    } catch (error: any) {
      addNotification('Error', error.response?.data?.message || 'Failed to update permissions', 'error');
    }
  };

  const handleToggleCalibration = async (userId: string, currentStatus: boolean) => {
    try {
      await toggleCalibrationWorkerApi(userId, !currentStatus);
      addNotification('Success', 'Calibration profession updated', 'success');
      fetchUsers();
    } catch (error: any) {
      addNotification('Error', error.response?.data?.message || 'Failed to update calibration status', 'error');
    }
  };

  const handleSaveSign = async () => {
    if (!editingSignUser) return;
    setSavingSign(true);
    try {
      await updateUserSignatureApi(editingSignUser.id, signInput);
      addNotification('Success', 'Signature updated successfully', 'success');
      setEditingSignUser(null);
      fetchUsers();
    } catch (error: any) {
      addNotification('Error', error.response?.data?.message || 'Failed to save signature', 'error');
    } finally {
      setSavingSign(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setSignInput(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const isAdmin = currentUser?.role === 'ADMIN';
  const canAddUser = isAdmin || currentUser?.role === 'SUPERVISOR';

  const getSidebarSummary = (u: User) => {
    if (isSuperAdminUser(u)) {
      return { text: 'All + AI Studio', custom: false, isSuper: true };
    }
    const customPaths = parseAllowedSidebarPaths(u);
    if (customPaths !== null) {
      return { text: `Custom (${customPaths.length})`, custom: true, isSuper: false };
    }
    const defCount = getDefaultPathsForRole(u.role).length;
    return { text: `Role Default (${defCount})`, custom: false, isSuper: false };
  };

  return (
    <div style={{ padding: 24, maxWidth: 1340, margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16, marginBottom: 24 }}>
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 700, color: 'var(--charcoal)', letterSpacing: '-0.02em', margin: '0 0 6px' }}>
            User Management &amp; Access Authority
          </h1>
          <p style={{ margin: 0, color: 'var(--slate)', fontSize: 13.5 }}>
            Manage employee profiles, NC alert emails, RFID/NFC cards, and individual sidebar permissions.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 10 }}>
          <button onClick={fetchUsers} className="btn btn-secondary" style={{ minHeight: 40, padding: '0 14px' }}>
            <RefreshCw size={15} />
          </button>
          {canAddUser && (
            <button onClick={() => setShowCreateForm((v) => !v)} className="btn btn-primary" style={{ minHeight: 40, gap: 8 }}>
              <Plus size={16} />
              {showCreateForm ? 'Close Form' : 'Add User'}
            </button>
          )}
        </div>
      </div>

      {/* Super-Admin Lock Notice */}
      <div
        style={{
          marginBottom: 20,
          padding: '10px 14px',
          borderRadius: 10,
          background: 'rgba(105, 64, 60, 0.06)',
          border: '1px solid rgba(105, 64, 60, 0.22)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
          fontSize: 12.5,
          color: 'var(--charcoal)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Lock size={14} color="var(--copper-bronze)" />
          <span>
            <strong>AI Model Studio (/pqc/vision-studio)</strong> is exclusively restricted to Super-Admins{' '}
            <code className="font-mono" style={{ color: 'var(--copper-bronze)', fontWeight: 600 }}>@prajwal</code> and{' '}
            <code className="font-mono" style={{ color: 'var(--copper-bronze)', fontWeight: 600 }}>@harish_natu</code>.
          </span>
        </div>
        <span style={{ fontSize: 11.5, color: 'var(--slate)' }}>
          Add emails below to pick Higher Authorities directly in <strong>Settings → Email Alerts</strong>.
        </span>
      </div>

      {showCreateForm && (
        <div style={{ marginBottom: 28 }}>
          <UserCreateForm
            onSuccess={() => {
              setShowCreateForm(false);
              fetchUsers();
            }}
            onCancel={() => setShowCreateForm(false)}
          />
        </div>
      )}

      <div className="table-container" style={{ background: 'white', borderRadius: 12, boxShadow: 'var(--shadow-card)', border: '1px solid var(--silk)' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ background: 'var(--bone-white)', borderBottom: '1px solid var(--silk)' }}>
              <th style={{ padding: '14px 18px' }}>Personnel &amp; Email</th>
              <th style={{ padding: '14px 16px' }}>Role &amp; Sidebar Access</th>
              <th style={{ padding: '14px 16px' }}>RFID / NFC Badge &amp; PIN</th>
              <th style={{ padding: '14px 14px' }}>Signature</th>
              <th style={{ padding: '14px 18px', textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={5} style={{ padding: 40, textAlign: 'center', color: 'var(--slate)' }}>
                  Loading personnel data...
                </td>
              </tr>
            ) : users.length === 0 ? (
              <tr>
                <td colSpan={5} style={{ padding: 40, textAlign: 'center', color: 'var(--slate)' }}>
                  No users found.
                </td>
              </tr>
            ) : (
              users.map((user) => {
                const isDev = isDeveloperUser(user);
                const isSuper = isSuperAdminUser(user);
                const callerIsDev = isDeveloperUser(currentUser);
                const callerIsSuper = isSuperAdminUser(currentUser);
                const canModifyRow = isDev
                  ? callerIsDev
                  : isSuper
                  ? callerIsDev || (callerIsSuper && currentUser?.id === user.id)
                  : canAddUser;
                const sidebarSummary = getSidebarSummary(user);
                const isHigherAuthority = user.role === 'ADMIN' || user.role === 'SUPERVISOR' || user.role === 'QUALITY_INSPECTOR';

                return (
                  <tr key={user.id} style={{ borderBottom: '1px solid var(--silk)' }}>
                    <td style={{ padding: '14px 18px' }}>
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                        <div
                          style={{
                            width: 38,
                            height: 38,
                            borderRadius: 19,
                            background: isDev
                              ? 'linear-gradient(135deg, #1C1A18, #38332E)'
                              : isSuper
                              ? 'linear-gradient(135deg, var(--copper-bronze), var(--copper-dark))'
                              : 'rgba(105, 64, 60, 0.10)',
                            border: isDev ? '1.5px solid rgba(229, 192, 123, 0.6)' : 'none',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                          }}
                        >
                          {isDev ? (
                            <Shield size={18} color="#E5C07B" />
                          ) : isSuper ? (
                            <Shield size={18} color="#fff" />
                          ) : (
                            <UserIcon size={18} color="var(--copper-bronze)" />
                          )}
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ fontWeight: 600, color: 'var(--charcoal)', fontSize: 14 }}>
                              {user.fullName}
                            </span>
                            {isDev ? (
                              <span
                                style={{
                                  fontSize: 9.5,
                                  fontWeight: 700,
                                  letterSpacing: '0.07em',
                                  padding: '2px 8px',
                                  borderRadius: 999,
                                  background: '#1C1A18',
                                  color: '#E5C07B',
                                  border: '1px solid rgba(229, 192, 123, 0.5)',
                                  textTransform: 'uppercase',
                                }}
                              >
                                Developer
                              </span>
                            ) : isSuper ? (
                              <span
                                style={{
                                  fontSize: 9.5,
                                  fontWeight: 700,
                                  letterSpacing: '0.06em',
                                  padding: '2px 7px',
                                  borderRadius: 999,
                                  background: 'var(--copper-bronze)',
                                  color: '#fff',
                                  textTransform: 'uppercase',
                                }}
                              >
                                Super Admin
                              </span>
                            ) : null}
                          </div>
                          <div className="font-mono" style={{ color: 'var(--ash)', fontSize: 11.5, marginTop: 2 }}>
                            @{user.username}
                            {user.employeeCode ? ` · ${user.employeeCode}` : ''}
                            {user.department ? ` · ${user.department}` : ''}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 4 }}>
                            {user.email ? (
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4,
                                  fontSize: 11.5,
                                  color: 'var(--copper-bronze)',
                                  fontWeight: 500,
                                }}
                              >
                                <Mail size={11} /> {user.email}
                              </span>
                            ) : (
                              <span style={{ fontSize: 11, color: isHigherAuthority ? '#B45309' : 'var(--ash)', fontStyle: 'italic' }}>
                                {isHigherAuthority ? 'No email set (needed for NC alerts)' : 'No email'}
                              </span>
                            )}
                            {user.phone && (
                              <span
                                className="font-mono"
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4,
                                  fontSize: 11,
                                  color: 'var(--slate)',
                                }}
                              >
                                <Phone size={11} /> {user.phone}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td style={{ padding: '14px 16px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                        {user.role === 'ADMIN' && <Shield size={13} color="var(--copper-bronze)" />}
                        {user.role === 'SUPERVISOR' && <Settings2 size={13} color="var(--slate)" />}
                        <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--charcoal)' }}>
                          {user.role.replace('_', ' ')}
                        </span>
                      </div>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          fontSize: 10.5,
                          fontWeight: 600,
                          padding: '3px 8px',
                          borderRadius: 6,
                          background: sidebarSummary.isSuper
                            ? 'rgba(105, 64, 60, 0.12)'
                            : sidebarSummary.custom
                              ? 'rgba(105, 64, 60, 0.08)'
                              : 'var(--linen)',
                          color: sidebarSummary.isSuper || sidebarSummary.custom ? 'var(--copper-bronze)' : 'var(--slate)',
                          border: `1px solid ${
                            sidebarSummary.isSuper || sidebarSummary.custom ? 'rgba(105, 64, 60, 0.28)' : 'var(--silk)'
                          }`,
                        }}
                      >
                        <LayoutList size={11} /> {sidebarSummary.text}
                      </span>
                    </td>

                    <td style={{ padding: '12px 16px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <Nfc size={14} color="var(--copper-bronze)" style={{ flexShrink: 0 }} />
                        <input
                          className="input input-mono"
                          style={{ minHeight: 30, fontSize: 11, width: 128, padding: '0 8px' }}
                          placeholder="Tap RFID/NFC..."
                          value={nfcDrafts[user.id]?.nfcUid ?? ''}
                          onChange={(e) =>
                            setNfcDrafts((prev) => ({
                              ...prev,
                              [user.id]: {
                                nfcUid: e.target.value,
                                authorityPin: prev[user.id]?.authorityPin || '',
                                hasPin: prev[user.id]?.hasPin || false,
                              },
                            }))
                          }
                        />
                        <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
                          <input
                            type={visiblePins[user.id] ? 'text' : 'password'}
                            className="input input-mono"
                            style={{
                              minHeight: 30,
                              fontSize: 11,
                              width: 104,
                              padding: '0 24px 0 8px',
                              borderColor: nfcDrafts[user.id]?.hasPin ? '#10B981' : undefined,
                            }}
                            placeholder={nfcDrafts[user.id]?.hasPin ? 'PIN set' : 'Set PIN'}
                            value={nfcDrafts[user.id]?.authorityPin ?? ''}
                            onChange={(e) =>
                              setNfcDrafts((prev) => ({
                                ...prev,
                                [user.id]: {
                                  nfcUid: prev[user.id]?.nfcUid || '',
                                  authorityPin: e.target.value,
                                  hasPin: prev[user.id]?.hasPin || false,
                                },
                              }))
                            }
                          />
                          <button
                            type="button"
                            onClick={() => setVisiblePins((prev) => ({ ...prev, [user.id]: !prev[user.id] }))}
                            title={visiblePins[user.id] ? 'Hide PIN' : 'Show PIN'}
                            style={{
                              position: 'absolute',
                              right: 4,
                              background: 'none',
                              border: 'none',
                              cursor: 'pointer',
                              color: 'var(--ash)',
                              padding: 2,
                              display: 'flex',
                            }}
                          >
                            {visiblePins[user.id] ? <EyeOff size={12} /> : <Eye size={12} />}
                          </button>
                        </div>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          disabled={savingBadgeId === user.id}
                          onClick={() => handleSaveNfcBadge(user.id)}
                          style={{ minHeight: 30, padding: '0 9px', fontSize: 11, gap: 4 }}
                          title="Save RFID/NFC Badge & PIN"
                        >
                          <Save size={12} /> {savingBadgeId === user.id ? '...' : 'Save'}
                        </button>
                      </div>
                      {nfcDrafts[user.id]?.hasPin && (
                        <div style={{ marginTop: 4 }}>
                          <span
                            style={{
                              fontSize: 9.5,
                              fontWeight: 700,
                              color: '#065F46',
                              background: '#ECFDF5',
                              border: '1px solid #A7F3D0',
                              borderRadius: 999,
                              padding: '1px 7px',
                            }}
                          >
                            AUTHORITY PIN SET (HASHED)
                          </span>
                        </div>
                      )}
                    </td>

                    <td style={{ padding: '14px 14px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {user.signatureUrl ? (
                          user.signatureUrl.startsWith('data:image') ? (
                            <img
                              src={user.signatureUrl}
                              alt="Sign"
                              style={{
                                height: 26,
                                maxWidth: 74,
                                objectFit: 'contain',
                                border: '1px solid var(--silk)',
                                borderRadius: 4,
                                padding: 2,
                                background: '#fff',
                              }}
                            />
                          ) : (
                            <span style={{ fontFamily: 'cursive', fontSize: 13, color: 'var(--charcoal)', fontWeight: 600 }}>
                              {user.signatureUrl}
                            </span>
                          )
                        ) : (
                          <span style={{ fontSize: 11.5, color: 'var(--ash)', fontStyle: 'italic' }}>No sign</span>
                        )}
                        {(isAdmin || currentUser?.id === user.id) && (
                          <button
                            onClick={() => {
                              setEditingSignUser(user);
                              setSignInput(user.signatureUrl || '');
                            }}
                            className="btn btn-secondary"
                            style={{ minHeight: 26, padding: '0 7px', fontSize: 11 }}
                            title="Edit Signature"
                          >
                            <PenTool size={12} />
                          </button>
                        )}
                      </div>
                    </td>

                    <td style={{ padding: '14px 18px', textAlign: 'right' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8 }}>
                        {canModifyRow ? (
                          <button
                            type="button"
                            onClick={() => openEditModal(user)}
                            className="btn btn-primary"
                            style={{ minHeight: 32, padding: '0 12px', fontSize: 11.5, gap: 6 }}
                          >
                            <SlidersHorizontal size={13} />
                            Edit &amp; Sidebar Access
                          </button>
                        ) : (
                          <span
                            className="font-mono"
                            style={{
                              fontSize: 10.5,
                              color: 'var(--ash)',
                              padding: '4px 8px',
                              borderRadius: 6,
                              border: '1px solid var(--silk)',
                            }}
                          >
                            {isDev ? 'Protected · Developer' : 'Protected · Super Admin'}
                          </span>
                        )}

                        {user.role === 'SUPERVISOR' && isAdmin && (
                          <label
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              fontSize: 11.5,
                              color: user.canManageUsers ? 'var(--status-completed)' : 'var(--ash)',
                              cursor: 'pointer',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={Boolean(user.canManageUsers)}
                              onChange={() => handleTogglePermission(user.id, user.canManageUsers)}
                              style={{ accentColor: 'var(--copper-bronze)' }}
                            />
                            Can Add Users
                          </label>
                        )}

                        {canAddUser && (
                          <label
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              fontSize: 11.5,
                              color: user.isCalibrationWorker ? 'var(--copper-bronze)' : 'var(--ash)',
                              cursor: 'pointer',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={Boolean(user.isCalibrationWorker)}
                              onChange={() => handleToggleCalibration(user.id, user.isCalibrationWorker || false)}
                              style={{ accentColor: 'var(--copper-bronze)' }}
                            />
                            Calibration Prof.
                          </label>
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

      {/* Edit User Profile, Email & Per-Employee Sidebar Authority Modal */}
      {editingUser && editDraft && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(28, 26, 24, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: 16,
          }}
        >
          <div
            style={{
              background: '#fff',
              borderRadius: 14,
              width: '100%',
              maxWidth: 660,
              maxHeight: '90vh',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxShadow: '0 24px 48px rgba(0,0,0,0.2)',
            }}
          >
            <div
              style={{
                padding: '18px 22px',
                borderBottom: '1px solid var(--silk)',
                background: 'var(--bone-white)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <div>
                <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: 'var(--charcoal)' }}>
                  Edit Profile &amp; Sidebar Authority — {editingUser.fullName}
                </h3>
                <div className="font-mono" style={{ fontSize: 11.5, color: 'var(--ash)', marginTop: 2 }}>
                  @{editingUser.username}
                  {isDeveloperUser(editingUser)
                    ? ' · DEVELOPER'
                    : isSuperAdminUser(editingUser)
                    ? ' · SUPER ADMIN'
                    : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingUser(null);
                  setEditDraft(null);
                }}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--slate)' }}
              >
                <X size={20} />
              </button>
            </div>

            <div style={{ padding: 22, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 18 }}>
              {/* Profile & Email Fields */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: 'var(--slate)', marginBottom: 5 }}>
                    Full Name *
                  </label>
                  <input
                    className="input"
                    value={editDraft.fullName}
                    onChange={(e) => setEditDraft({ ...editDraft, fullName: e.target.value })}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: 'var(--slate)', marginBottom: 5 }}>
                    Email Address (Higher Authority NC Alerts)
                  </label>
                  <input
                    type="email"
                    className="input"
                    placeholder="name@company.com"
                    value={editDraft.email}
                    onChange={(e) => setEditDraft({ ...editDraft, email: e.target.value })}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: 'var(--slate)', marginBottom: 5 }}>
                    Phone (10-digit)
                  </label>
                  <input
                    className="input input-mono"
                    maxLength={10}
                    placeholder="9876543210"
                    value={editDraft.phone}
                    onChange={(e) => setEditDraft({ ...editDraft, phone: e.target.value.replace(/\D/g, '').slice(0, 10) })}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: 'var(--slate)', marginBottom: 5 }}>
                    Department
                  </label>
                  <input
                    className="input"
                    placeholder="e.g. Quality / Production"
                    value={editDraft.department}
                    onChange={(e) => setEditDraft({ ...editDraft, department: e.target.value })}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: 'var(--slate)', marginBottom: 5 }}>
                    Employee Code
                  </label>
                  <input
                    className="input input-mono"
                    placeholder="e.g. EMP-001"
                    value={editDraft.employeeCode}
                    onChange={(e) => setEditDraft({ ...editDraft, employeeCode: e.target.value })}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: 'var(--slate)', marginBottom: 5 }}>
                    Role
                  </label>
                  <select
                    className="input"
                    disabled={!isAdmin || isSuperAdminUser(editingUser)}
                    value={editDraft.role}
                    onChange={(e) => {
                      const nextRole = e.target.value as UserRole;
                      setEditDraft({
                        ...editDraft,
                        role: nextRole,
                        allowedSidebarPaths: editDraft.useDefaultSidebar
                          ? getDefaultPathsForRole(nextRole)
                          : editDraft.allowedSidebarPaths,
                      });
                    }}
                  >
                    <option value="WORKER">Shop-Floor Operator (Worker)</option>
                    <option value="QUALITY_INSPECTOR">Quality Inspector</option>
                    <option value="SUPERVISOR">Supervisor</option>
                    <option value="ADMIN">Administrator</option>
                    <option value="VIEWER">Viewer</option>
                  </select>
                </div>
              </div>

              {/* Per-Employee Sidebar Authority Matrix */}
              <div
                style={{
                  padding: 16,
                  borderRadius: 10,
                  background: 'var(--bone-white)',
                  border: '1px solid var(--silk)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                    marginBottom: 12,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <LayoutList size={15} color="var(--copper-bronze)" />
                    <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--charcoal)' }}>
                      Sidebar Menu Permissions
                    </span>
                  </div>

                  {!isSuperAdminUser(editingUser) && isAdmin && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className={editDraft.useDefaultSidebar ? 'btn btn-primary' : 'btn btn-secondary'}
                        style={{ minHeight: 28, padding: '0 10px', fontSize: 11 }}
                        onClick={() =>
                          setEditDraft({
                            ...editDraft,
                            useDefaultSidebar: true,
                            allowedSidebarPaths: getDefaultPathsForRole(editDraft.role),
                          })
                        }
                      >
                        Role Default
                      </button>
                      <button
                        type="button"
                        className={!editDraft.useDefaultSidebar ? 'btn btn-primary' : 'btn btn-secondary'}
                        style={{ minHeight: 28, padding: '0 10px', fontSize: 11 }}
                        onClick={() => setEditDraft({ ...editDraft, useDefaultSidebar: false })}
                      >
                        Custom Access
                      </button>
                      {!editDraft.useDefaultSidebar && (
                        <>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ minHeight: 28, padding: '0 8px', fontSize: 10.5 }}
                            onClick={() =>
                              setEditDraft({
                                ...editDraft,
                                allowedSidebarPaths: ASSIGNABLE_SIDEBAR_MODULES.map((m) => m.path),
                              })
                            }
                          >
                            All
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ minHeight: 28, padding: '0 8px', fontSize: 10.5 }}
                            onClick={() => setEditDraft({ ...editDraft, allowedSidebarPaths: [] })}
                          >
                            Clear
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {isDeveloperUser(editingUser) ? (
                  <div
                    style={{
                      padding: 12,
                      borderRadius: 8,
                      background: 'rgba(28, 26, 24, 0.08)',
                      border: '1px solid rgba(28, 26, 24, 0.28)',
                      fontSize: 12.5,
                      color: 'var(--charcoal)',
                    }}
                  >
                    <strong>Developer Authority (Supreme Tier):</strong> Unrestricted authority above Super-Admin across
                    all modules, user hierarchy, and <strong>AI Model Studio (/pqc/vision-studio)</strong>.
                  </div>
                ) : isSuperAdminUser(editingUser) ? (
                  <div
                    style={{
                      padding: 12,
                      borderRadius: 8,
                      background: 'rgba(105, 64, 60, 0.08)',
                      border: '1px solid rgba(105, 64, 60, 0.25)',
                      fontSize: 12.5,
                      color: 'var(--charcoal)',
                    }}
                  >
                    <strong>Super-Admin Account:</strong> Full access to every sidebar module plus exclusive access to{' '}
                    <strong>AI Model Studio (/pqc/vision-studio)</strong>.
                  </div>
                ) : (
                  <>
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(235px, 1fr))',
                        gap: 8,
                        opacity: editDraft.useDefaultSidebar ? 0.72 : 1,
                      }}
                    >
                      {ASSIGNABLE_SIDEBAR_MODULES.map((mod) => {
                        const checked = editDraft.allowedSidebarPaths.includes(mod.path);
                        return (
                          <label
                            key={mod.path}
                            style={{
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: 8,
                              padding: '9px 11px',
                              borderRadius: 8,
                              background: checked ? 'rgba(105, 64, 60, 0.07)' : '#fff',
                              border: `1px solid ${checked ? 'rgba(105, 64, 60, 0.35)' : 'var(--silk)'}`,
                              cursor: isAdmin ? 'pointer' : 'default',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={!isAdmin}
                              onChange={() => toggleEditSidebarPath(mod.path)}
                              style={{ marginTop: 2, accentColor: 'var(--copper-bronze)' }}
                            />
                            <div>
                              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--charcoal)' }}>
                                {mod.label}{' '}
                                <span style={{ fontSize: 10, fontWeight: 500, color: 'var(--ash)' }}>
                                  · {mod.section}
                                </span>
                              </div>
                              <div style={{ fontSize: 10.5, color: 'var(--slate)', marginTop: 1 }}>{mod.description}</div>
                            </div>
                          </label>
                        );
                      })}
                    </div>

                    <div
                      style={{
                        marginTop: 10,
                        padding: '8px 10px',
                        borderRadius: 8,
                        background: 'var(--linen)',
                        border: '1px dashed var(--stone)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 7,
                        fontSize: 11,
                        color: 'var(--slate)',
                      }}
                    >
                      <Lock size={13} color="var(--copper-bronze)" />
                      <span>
                        <strong>AI Model Studio (/pqc/vision-studio)</strong> is locked strictly to Super-Admins (
                        <code>prajwal</code> &amp; <code>harish_natu</code>) and cannot be granted here.
                      </span>
                    </div>
                  </>
                )}
              </div>
            </div>

            <div
              style={{
                padding: '14px 22px',
                borderTop: '1px solid var(--silk)',
                background: 'var(--bone-white)',
                display: 'flex',
                justifyContent: 'flex-end',
                gap: 10,
              }}
            >
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setEditingUser(null);
                  setEditDraft(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={savingEdit}
                onClick={handleSaveUserEdit}
                style={{ gap: 6 }}
              >
                <Save size={15} /> {savingEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Signature Modal */}
      {editingSignUser && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
          }}
        >
          <div style={{ background: '#fff', borderRadius: 12, padding: 24, width: 420, boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h3 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>Update Signature: {editingSignUser.fullName}</h3>
              <button onClick={() => setEditingSignUser(null)} style={{ background: 'none', border: 'none', cursor: 'pointer' }}>
                <X size={18} />
              </button>
            </div>
            <p style={{ fontSize: 13, color: 'var(--slate)', marginBottom: 16 }}>
              Type a name/title below OR upload a signature image (PNG/JPG) for official reports.
            </p>
            <div style={{ marginBottom: 16 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Typed Signature / Title</label>
              <input
                className="input"
                value={signInput.startsWith('data:image') ? '' : signInput}
                onChange={(e) => setSignInput(e.target.value)}
                placeholder="e.g. John Doe - QA Manager"
              />
            </div>
            <div style={{ textAlign: 'center', margin: '12px 0', fontSize: 12, color: 'var(--ash)' }}>— OR —</div>
            <div style={{ marginBottom: 20 }}>
              <input type="file" accept="image/*" ref={fileInputRef} onChange={handleFileUpload} style={{ display: 'none' }} />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="btn"
                style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, border: '1px dashed var(--stone)', background: 'var(--bone-white)' }}
              >
                <Upload size={16} /> Upload Signature Image
              </button>
            </div>
            {signInput && (
              <div style={{ marginBottom: 20, padding: 12, background: 'var(--bone-white)', borderRadius: 8, textAlign: 'center' }}>
                <div style={{ fontSize: 11, color: 'var(--slate)', marginBottom: 6 }}>Preview:</div>
                {signInput.startsWith('data:image') ? (
                  <img src={signInput} alt="Preview" style={{ maxHeight: 60, maxWidth: '100%', objectFit: 'contain' }} />
                ) : (
                  <span style={{ fontFamily: 'cursive', fontSize: 18, fontWeight: 600, color: 'var(--charcoal)' }}>{signInput}</span>
                )}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button className="btn btn-secondary" onClick={() => setEditingSignUser(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={handleSaveSign} disabled={savingSign}>
                <Check size={16} style={{ marginRight: 6 }} /> {savingSign ? 'Saving...' : 'Save Signature'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Recent RFID / NFC Shift Tap-In & Tap-Out Log */}
      <div style={{ marginTop: 28, background: 'white', borderRadius: 12, boxShadow: 'var(--shadow-card)', border: '1px solid var(--silk)', overflow: 'hidden' }}>
        <div style={{ padding: '16px 24px', borderBottom: '1px solid var(--silk)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Clock size={16} color="var(--copper-bronze)" />
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: 'var(--charcoal)' }}>
              Recent RFID / NFC Shift Log ({shiftSessions.length})
            </h3>
          </div>
          <span style={{ fontSize: 11, color: 'var(--ash)' }}>
            Tap badge once at station to sign in · Tap same badge again to sign out
          </span>
        </div>
        <div className="table-container">
          <table>
            <thead>
              <tr>
                <th>Operator</th>
                <th>Badge UID</th>
                <th>Shift &amp; Station</th>
                <th>Tapped In (IST)</th>
                <th>Tapped Out (IST)</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {shiftSessions.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: 28, color: 'var(--ash)' }}>
                    No RFID / NFC shift sessions yet.
                  </td>
                </tr>
              ) : (
                shiftSessions.slice(0, 20).map((s) => (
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
                      {s.tappedInAt ? new Date(s.tappedInAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—'}
                    </td>
                    <td className="font-mono" style={{ fontSize: 11, color: 'var(--ash)' }}>
                      {s.tappedOutAt ? new Date(s.tappedOutAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—'}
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

      {/* Role-Based Login, Logout & Station Activity Audit Log (All Users) */}
      <div style={{ marginTop: 28, background: 'white', borderRadius: 12, boxShadow: 'var(--shadow-card)', border: '1px solid var(--silk)', overflow: 'hidden' }}>
        <div style={{ padding: '16px 24px', borderBottom: '1px solid var(--silk)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Shield size={16} color="var(--copper-bronze)" />
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: 'var(--charcoal)' }}>
              System Login &amp; Access Audit Log ({authLogs.filter((l) => authRoleFilter === 'ALL' || l.role === authRoleFilter).length})
            </h3>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <select
              className="input"
              style={{ minHeight: 30, fontSize: 12, padding: '2px 10px', width: 160 }}
              value={authRoleFilter}
              onChange={(e) => setAuthRoleFilter(e.target.value)}
            >
              <option value="ALL">All Roles</option>
              <option value="ADMIN">Admin</option>
              <option value="SUPERVISOR">Supervisor</option>
              <option value="QUALITY_INSPECTOR">Quality Inspector</option>
              <option value="WORKER">Shop-Floor Operator</option>
              <option value="VIEWER">Viewer</option>
            </select>
          </div>
        </div>
        <div className="table-container">
          <table>
            <thead>
              <tr>
                <th>User &amp; Role</th>
                <th>Event</th>
                <th>Method</th>
                <th>Client IP / Station</th>
                <th>Details</th>
                <th>Timestamp (IST)</th>
              </tr>
            </thead>
            <tbody>
              {authLogs.filter((l) => authRoleFilter === 'ALL' || l.role === authRoleFilter).length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: 28, color: 'var(--ash)' }}>
                    No login or station access logs recorded yet.
                  </td>
                </tr>
              ) : (
                authLogs
                  .filter((l) => authRoleFilter === 'ALL' || l.role === authRoleFilter)
                  .slice(0, 50)
                  .map((log) => (
                    <tr key={log.id} style={{ borderBottom: '1px solid var(--silk)' }}>
                      <td>
                        <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--charcoal)' }}>
                          {log.fullName || log.username || '—'}
                        </div>
                        <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)' }}>
                          {log.role || '—'}
                        </div>
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            log.eventType.includes('IN') || log.eventType === 'LOGIN'
                              ? 'badge-completed'
                              : log.eventType === 'STATION_RESET'
                                ? 'badge-in-progress'
                                : 'badge-queued'
                          }`}
                        >
                          {log.eventType.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="font-mono" style={{ fontSize: 11, color: 'var(--slate)' }}>
                        {log.authMethod}
                      </td>
                      <td className="font-mono" style={{ fontSize: 11, color: 'var(--ash)' }}>
                        {[log.stationName, log.clientIp].filter(Boolean).join(' · ') || '—'}
                      </td>
                      <td style={{ fontSize: 12, color: 'var(--slate)', maxWidth: 320 }}>
                        {log.details || '—'}
                        {log.sessionDurationMins != null ? ` (${log.sessionDurationMins} min)` : ''}
                      </td>
                      <td className="font-mono" style={{ fontSize: 11, color: 'var(--ash)', whiteSpace: 'nowrap' }}>
                        {log.createdAt ? new Date(log.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—'}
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
