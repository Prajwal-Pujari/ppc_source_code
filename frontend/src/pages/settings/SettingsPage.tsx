import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import {
  Settings,
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Building2,
  Mail,
  Send,
  Save,
  HardDrive,
  FolderOpen,
  Download,
  RefreshCw,
  Archive,
  FolderPlus,
  ArrowUp,
  X,
  Laptop,
  ChevronRight,
  RotateCcw,
  Upload,
  ShieldAlert,
  Clock,
  Users,
  Check,
} from 'lucide-react';
import { useAuthStore } from '@/store/authStore';
import { getUsersApi } from '@/api/users.api';
import type { User } from '@/types/domain.types';
import { isSuperAdminUser } from '@/lib/sidebarPermissions';
import { reportConfigApi, type ReportConfig } from '@/api/reportConfig.api';
import {
  getVisionEmailSettings,
  saveVisionEmailSettings,
  sendVisionTestEmail,
  getVisionBackupSettings,
  saveVisionBackupSettings,
  browseVisionBackupFolders,
  createVisionBackupFolder,
  getVisionArchives,
  triggerVisionBackupNow,
  rotateVisionColdArchive,
  getVisionArchiveDownloadUrl,
  restoreVisionArchiveFromPath,
  restoreVisionArchiveUpload,
  purgeAllVisionData,
  getVisionShifts,
  createVisionShift,
  deleteVisionShift,
} from '@/api/vision.api';
import type {
  VisionEmailSettingsDto,
  VisionBackupSettingsDto,
  VisionFolderBrowseResponse,
  VisionArchiveListResponse,
  VisionShiftDto,
} from '@/api/vision.api';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function SettingsPage() {
  const currentUser = useAuthStore((s) => s.user);
  const isSystemAdmin =
    currentUser?.role === 'ADMIN' ||
    currentUser?.role === 'SUPERADMIN' ||
    currentUser?.role === 'SUPER_ADMIN' ||
    (currentUser?.fullName || '').toLowerCase().includes('administrator');

  const [currentTab, setCurrentTab] = useState<'system' | 'backup'>('system');
  const [purgeKey, setPurgeKey] = useState('');
  const [purging, setPurging] = useState(false);

  // ── Shift Management State ──
  const [shifts, setShifts] = useState<VisionShiftDto[]>([]);
  const [newShift, setNewShift] = useState({ shiftName: '', startTime: '', endTime: '', breakMins: 0 });
  const [savingShift, setSavingShift] = useState(false);

  // ── Company Profile & Report Layout State ──
  const [config, setConfig] = useState<ReportConfig>({
    companyName: '',
    companyAddress: '',
    customerLogo: '',
    docNo: '',
    revNo: '',
    issueDate: '',
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);

  // ── GoDaddy / SMTP Email Escalation State ──
  const [emailCfg, setEmailCfg] = useState<VisionEmailSettingsDto>({
    enabled: false,
    smtpHost: 'smtpout.secureserver.net',
    smtpPort: 465,
    useSsl: true,
    smtpUsername: '',
    smtpPassword: '',
    hasPassword: false,
    fromEmail: '',
    fromName: 'AQS-Vision System',
    recipientEmails: '',
    sendOnNcLock: true,
    sendOnRepeatNc: true,
    sendOnNcCleared: false,
  });
  const [testRecipient, setTestRecipient] = useState('');
  const [savingEmail, setSavingEmail] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);
  const [emailNotice, setEmailNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [directoryUsers, setDirectoryUsers] = useState<User[]>([]);
  const [showAllDirectoryUsers, setShowAllDirectoryUsers] = useState(false);

  // ── Backup Folder & Archive Facility State ──
  const [backupCfg, setBackupCfg] = useState<VisionBackupSettingsDto>({
    backupDir: '/var/backups/ppc-vision',
    folderLabel: 'aqs-vision',
    filePrefix: 'vision_backup',
    includeCsv: true,
    includeJsonGz: true,
    autoBackupEnabled: true,
    retentionDays: 365,
  });
  const [archives, setArchives] = useState<VisionArchiveListResponse | null>(null);
  const [savingBackup, setSavingBackup] = useState(false);
  const [runningBackup, setRunningBackup] = useState(false);
  const [rotatingCold, setRotatingCold] = useState(false);
  const [backupNotice, setBackupNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // ── Interactive Server Folder Browser Modal State ──
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [folderBrowse, setFolderBrowse] = useState<VisionFolderBrowseResponse | null>(null);
  const [folderLoading, setFolderLoading] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);

  // ── Native PC / USB Local Folder Picker (File System Access API) ──
  const [localDirHandle, setLocalDirHandle] = useState<any>(null);
  const [syncingLocal, setSyncingLocal] = useState(false);
  const [restoringArchive, setRestoringArchive] = useState<string | null>(null);

  useEffect(() => {
    fetchConfig();
    getVisionEmailSettings()
      .then((d) => setEmailCfg({ ...d, smtpPassword: '' }))
      .catch(() => {});
    fetchBackupData();
    getVisionShifts().then(setShifts).catch(() => {});
    getUsersApi()
      .then((res) => setDirectoryUsers(res.data || []))
      .catch(() => {});
  }, []);

  const parseRecipientList = (raw: string): string[] =>
    raw
      .split(/[,;\n]/)
      .map((s) => s.trim())
      .filter(Boolean);

  const selectedRecipientSet = new Set(parseRecipientList(emailCfg.recipientEmails).map((e) => e.toLowerCase()));

  const higherAuthorityUsers = directoryUsers.filter(
    (u) => u.role === 'ADMIN' || u.role === 'SUPERVISOR' || u.role === 'QUALITY_INSPECTOR' || isSuperAdminUser(u)
  );
  const visiblePickerUsers = showAllDirectoryUsers ? directoryUsers : higherAuthorityUsers;
  const selectableUsersWithEmail = visiblePickerUsers.filter((u) => Boolean(u.email && u.email.trim()));
  const missingEmailAuthorities = higherAuthorityUsers.filter((u) => !u.email || !u.email.trim());

  const toggleRecipientEmail = (email: string) => {
    const clean = email.trim();
    if (!clean) return;
    const current = parseRecipientList(emailCfg.recipientEmails);
    const exists = current.some((e) => e.toLowerCase() === clean.toLowerCase());
    const next = exists
      ? current.filter((e) => e.toLowerCase() !== clean.toLowerCase())
      : [...current, clean];
    setEmailCfg({ ...emailCfg, recipientEmails: next.join(', ') });
  };

  const selectAllAuthorities = () => {
    const current = parseRecipientList(emailCfg.recipientEmails);
    const seen = new Set(current.map((e) => e.toLowerCase()));
    const next = [...current];
    for (const u of selectableUsersWithEmail) {
      const em = (u.email || '').trim();
      if (em && !seen.has(em.toLowerCase())) {
        seen.add(em.toLowerCase());
        next.push(em);
      }
    }
    setEmailCfg({ ...emailCfg, recipientEmails: next.join(', ') });
  };

  const handleAddShift = async () => {
    if (!newShift.shiftName.trim() || !newShift.startTime || !newShift.endTime) return;
    setSavingShift(true);
    try {
      await createVisionShift({
        shiftName: newShift.shiftName.trim(),
        startTime: newShift.startTime,
        endTime: newShift.endTime,
        breakMins: newShift.breakMins || 0,
      });
      setNewShift({ shiftName: '', startTime: '', endTime: '', breakMins: 0 });
      const list = await getVisionShifts();
      setShifts(list);
    } catch (err: any) {
      alert(err?.response?.data?.error || 'Failed to add shift');
    } finally {
      setSavingShift(false);
    }
  };

  const handleDeleteShift = async (id?: number) => {
    if (!id) return;
    try {
      await deleteVisionShift(id);
      const list = await getVisionShifts();
      setShifts(list);
    } catch {
      alert('Failed to remove shift');
    }
  };

  const fetchConfig = async () => {
    try {
      setLoading(true);
      const res = await reportConfigApi.get();
      if (res.data) setConfig(res.data);
    } catch {
      // keep defaults
    } finally {
      setLoading(false);
    }
  };

  const fetchBackupData = async () => {
    try {
      const [settings, list] = await Promise.all([
        getVisionBackupSettings(),
        getVisionArchives(),
      ]);
      setBackupCfg(settings);
      setArchives(list);
    } catch {
      // ignore initial load error
    }
  };

  const handleSaveReportLayout = async () => {
    try {
      setSaving(true);
      setSaveSuccess(false);
      await reportConfigApi.save(config);
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 3500);
    } catch {
      alert('Failed to save report layout settings');
    } finally {
      setSaving(false);
    }
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        setConfig({ ...config, customerLogo: reader.result as string });
      };
      reader.readAsDataURL(file);
    }
  };

  const handleSaveEmail = async () => {
    setSavingEmail(true);
    setEmailNotice(null);
    try {
      // Auto-enable alerts if user entered valid SMTP + recipients while toggle was still at initial default OFF
      const payload = { ...emailCfg };
      if (
        !payload.enabled &&
        payload.smtpUsername.trim() &&
        payload.recipientEmails.trim() &&
        (payload.sendOnNcLock || payload.sendOnRepeatNc || payload.sendOnNcCleared)
      ) {
        payload.enabled = true;
      }
      const saved = await saveVisionEmailSettings(payload);
      setEmailCfg({ ...saved, smtpPassword: '' });
      setEmailNotice({
        type: 'ok',
        text: saved.enabled
          ? 'GoDaddy SMTP configuration saved & NC Escalation Alerts are ACTIVE.'
          : 'GoDaddy SMTP configuration saved (Alerts are currently OFF).',
      });
    } catch (err: any) {
      setEmailNotice({ type: 'err', text: err?.response?.data?.error || 'Failed to save email settings.' });
    } finally {
      setSavingEmail(false);
    }
  };

  const handleTestEmail = async () => {
    setTestingEmail(true);
    setEmailNotice(null);
    try {
      const res = await sendVisionTestEmail(testRecipient.trim() || undefined);
      setEmailNotice({ type: 'ok', text: res.message || 'Test email sent successfully via SMTP.' });
    } catch (err: any) {
      setEmailNotice({
        type: 'err',
        text: err?.response?.data?.error || 'SMTP connection test failed. Check GoDaddy credentials and port.',
      });
    } finally {
      setTestingEmail(false);
    }
  };

  const handleSaveBackupSettings = async () => {
    setSavingBackup(true);
    setBackupNotice(null);
    try {
      const saved = await saveVisionBackupSettings(backupCfg);
      setBackupCfg(saved);
      const list = await getVisionArchives();
      setArchives(list);
      setBackupNotice({
        type: 'ok',
        text: `Backup folder verified & saved: ${saved.resolvedTargetPath || saved.backupDir}`,
      });
    } catch (err: any) {
      setBackupNotice({
        type: 'err',
        text: err?.response?.data?.error || 'Failed to save backup folder location.',
      });
    } finally {
      setSavingBackup(false);
    }
  };

  const handleRunBackupNow = async () => {
    setRunningBackup(true);
    setBackupNotice(null);
    try {
      const res = await triggerVisionBackupNow();
      const list = await getVisionArchives();
      setArchives(list);
      setBackupNotice({
        type: 'ok',
        text: `Backup created (${res.inspectionsCount ?? 0} inspections): ${res.archiveFile || res.csvFile}`,
      });
    } catch (err: any) {
      setBackupNotice({
        type: 'err',
        text: err?.response?.data?.error || 'Manual backup failed.',
      });
    } finally {
      setRunningBackup(false);
    }
  };

  const handleColdRotate = async () => {
    const days = backupCfg.retentionDays || 365;
    const ok = window.confirm(
      `Move hot inspection records older than ${days} days into compressed Cold Archive (.json.gz) and free them from the hot PostgreSQL database?\n\nArchived years stay searchable anytime from Vision Results → Archive & Backups → Deep Cold-Archive Search without slowing down the system.`
    );
    if (!ok) return;
    setRotatingCold(true);
    setBackupNotice(null);
    try {
      const res = await rotateVisionColdArchive(days, true);
      const list = await getVisionArchives();
      setArchives(list);
      setBackupNotice({
        type: 'ok',
        text: res.message || 'Cold archive rotation completed.',
      });
    } catch (err: any) {
      setBackupNotice({
        type: 'err',
        text: err?.response?.data?.error || 'Cold archive rotation failed.',
      });
    } finally {
      setRotatingCold(false);
    }
  };

  // ── Open Interactive Server Folder Picker ──
  const openServerFolderBrowser = async (startPath?: string) => {
    setFolderModalOpen(true);
    setFolderLoading(true);
    try {
      const res = await browseVisionBackupFolders(startPath ?? backupCfg.backupDir);
      setFolderBrowse(res);
    } catch (err: any) {
      setBackupNotice({ type: 'err', text: err?.response?.data?.error || 'Could not browse server folders.' });
      setFolderModalOpen(false);
    } finally {
      setFolderLoading(false);
    }
  };

  const handleCreateServerFolder = async () => {
    if (!folderBrowse || !newFolderName.trim()) return;
    setCreatingFolder(true);
    try {
      const res = await createVisionBackupFolder(folderBrowse.currentPath, newFolderName.trim());
      setFolderBrowse(res);
      setNewFolderName('');
    } catch (err: any) {
      alert(err?.response?.data?.error || 'Failed to create folder');
    } finally {
      setCreatingFolder(false);
    }
  };

  // ── Native OS Folder Picker on User's PC / USB Drive ──
  const handlePickLocalDeviceFolder = async () => {
    const picker = (window as any).showDirectoryPicker;
    if (typeof picker !== 'function') {
      setBackupNotice({
        type: 'err',
        text: 'Direct PC folder access requires Chrome or Edge on desktop (use "Browse Server" on mobile/other browsers).',
      });
      return;
    }
    try {
      const handle = await picker({ mode: 'readwrite' });
      setLocalDirHandle(handle);
      setBackupNotice({
        type: 'ok',
        text: `Local device folder selected: "${handle.name}". Click "Save Backup to PC Folder" to write directly into it.`,
      });
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        setBackupNotice({ type: 'err', text: 'Could not open local device folder picker.' });
      }
    }
  };

  const handleSyncBackupToLocalFolder = async () => {
    if (!localDirHandle) {
      await handlePickLocalDeviceFolder();
      return;
    }
    setSyncingLocal(true);
    setBackupNotice(null);
    try {
      // Trigger a fresh server backup first so the user gets the newest data
      const created = await triggerVisionBackupNow();
      const filesToCopy: string[] = [];
      if (created?.archiveFile) filesToCopy.push(created.archiveFile);
      if (created?.csvFile) filesToCopy.push(created.csvFile);

      let written = 0;
      for (const relPath of filesToCopy) {
        const filename = relPath.split('/').pop() || 'vision_backup.dat';
        const resp = await fetch(getVisionArchiveDownloadUrl(relPath));
        if (!resp.ok) continue;
        const blob = await resp.blob();
        const fileHandle = await localDirHandle.getFileHandle(filename, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(blob);
        await writable.close();
        written++;
      }
      const list = await getVisionArchives();
      setArchives(list);
      setBackupNotice({
        type: 'ok',
        text: `Saved ${written} backup file(s) directly to your PC folder "${localDirHandle.name}".`,
      });
    } catch (err: any) {
      setBackupNotice({
        type: 'err',
        text: err?.message || 'Failed to write backup files to local PC folder.',
      });
    } finally {
      setSyncingLocal(false);
    }
  };

  // ── Safe Idempotent Recovery from Stored Archive OR Uploaded File ──
  const handleRestoreFromPath = async (relativePath: string, filename: string) => {
    const ok = window.confirm(
      `Restore missing records from "${filename}"?\n\nExisting records in PostgreSQL will NOT be deleted or duplicated — only missing inspections, NC escalations, and shift sessions will be recovered.`
    );
    if (!ok) return;
    setRestoringArchive(relativePath);
    setBackupNotice(null);
    try {
      const res = await restoreVisionArchiveFromPath(relativePath);
      setBackupNotice({ type: 'ok', text: res.message });
    } catch (err: any) {
      setBackupNotice({ type: 'err', text: err?.response?.data?.error || 'Failed to restore backup archive.' });
    } finally {
      setRestoringArchive(null);
    }
  };

  const handleRestoreUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const ok = window.confirm(
      `Recover data from "${file.name}" into this device's PostgreSQL database?\n\nExisting records will be preserved (duplicates skipped automatically).`
    );
    if (!ok) return;
    setRestoringArchive('__upload__');
    setBackupNotice(null);
    try {
      const res = await restoreVisionArchiveUpload(file);
      setBackupNotice({ type: 'ok', text: res.message });
    } catch (err: any) {
      setBackupNotice({ type: 'err', text: err?.response?.data?.error || 'Failed to recover from uploaded backup file.' });
    } finally {
      setRestoringArchive(null);
    }
  };

  const handlePurgeAllData = async () => {
    if (!purgeKey.trim()) {
      setBackupNotice({ type: 'err', text: 'Enter the System Administrator Master Key to confirm purge.' });
      return;
    }
    const ok = window.confirm(
      'DANGER — SYSTEM ADMINISTRATOR PURGE\n\nThis will permanently delete ALL Vision inspections, checkpoints, NC escalations, and NFC shift sessions from PostgreSQL.\n\nSaved .json.gz backup files on disk will NOT be deleted so you can still restore them.\n\nProceed?'
    );
    if (!ok) return;
    setPurging(true);
    setBackupNotice(null);
    try {
      const res = await purgeAllVisionData(purgeKey.trim());
      setPurgeKey('');
      setBackupNotice({ type: 'ok', text: res.message });
    } catch (err: any) {
      setBackupNotice({
        type: 'err',
        text: err?.response?.data?.error || 'Purge failed. Check your Master Key.',
      });
    } finally {
      setPurging(false);
    }
  };

  const previewPath = `${(backupCfg.backupDir || '/var/backups/ppc-vision').replace(/\/+$/, '')}${
    backupCfg.folderLabel ? `/${backupCfg.folderLabel.trim()}` : ''
  }/YYYY/MM/${(backupCfg.filePrefix || 'vision_backup').trim()}_YYYY-MM-DD_HHmmss`;

  // ── Reusable Backup Folder Config Card ──
  const renderBackupConfigCard = (compact: boolean) => (
    <div className="card" style={{ padding: 24 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <HardDrive size={18} color="var(--copper-bronze)" />
          <div>
            <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
              Backup Folder & Archive Facility
            </h3>
            <p style={{ fontSize: 11, color: 'var(--ash)', margin: 0, marginTop: 2 }}>
              Configure destination folder, subfolder name, file prefix & automated daily backups (02:00 AM IST)
            </p>
          </div>
        </div>
        <span className="badge badge-queued">
          {archives ? `${archives.totalFiles} Files (${formatBytes(archives.totalSizeBytes)})` : 'Ready'}
        </span>
      </div>

      {backupNotice && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 8,
            marginBottom: 16,
            background: backupNotice.type === 'ok' ? '#f0fdf4' : '#fef2f2',
            border: `1px solid ${backupNotice.type === 'ok' ? '#bbf7d0' : '#fecaca'}`,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            color: backupNotice.type === 'ok' ? '#166534' : '#991b1b',
            fontSize: 12,
            fontWeight: 500,
          }}
        >
          {backupNotice.type === 'ok' ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
          <span>{backupNotice.text}</span>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 6 }}>
            <FolderOpen size={14} color="var(--copper-bronze)" />
            Backup Root Folder Location (Server Path) *
          </label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              type="text"
              className="input input-mono"
              style={{ flex: 1, minWidth: 180 }}
              value={backupCfg.backupDir}
              onChange={(e) => setBackupCfg({ ...backupCfg, backupDir: e.target.value })}
              placeholder="/var/backups/ppc-vision"
            />
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => openServerFolderBrowser(backupCfg.backupDir)}
              style={{ minHeight: 38, padding: '0 14px', fontSize: 12, gap: 6, whiteSpace: 'nowrap' }}
            >
              <FolderOpen size={14} /> Browse Server
            </button>
          </div>
          <div style={{ fontSize: 10, color: 'var(--ash)', marginTop: 4 }}>
            Docker host mount: <span className="font-mono">./backups/vision-archive</span> → <span className="font-mono">/var/backups/ppc-vision</span> (override via <span className="font-mono">HOST_VISION_BACKUP_DIR</span>).
          </div>
        </div>

        {/* Native PC / USB Device Folder Picker */}
        <div
          style={{
            padding: '12px 14px',
            borderRadius: 8,
            background: 'var(--linen)',
            border: '1px solid var(--silk)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Laptop size={16} color="var(--copper-bronze)" />
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--charcoal)' }}>
                {localDirHandle ? `PC / USB Folder: ${localDirHandle.name}` : 'Save Backup Copy to This PC / USB Drive'}
              </div>
              <div style={{ fontSize: 10, color: 'var(--ash)' }}>
                Opens your device&apos;s native folder picker (Windows Explorer / Ubuntu Files)
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handlePickLocalDeviceFolder}
              style={{ minHeight: 32, padding: '0 12px', fontSize: 11, gap: 6 }}
            >
              <FolderOpen size={13} /> {localDirHandle ? 'Change PC Folder' : 'Choose PC Folder'}
            </button>
            {localDirHandle && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleSyncBackupToLocalFolder}
                disabled={syncingLocal}
                style={{ minHeight: 32, padding: '0 12px', fontSize: 11, gap: 6 }}
              >
                {syncingLocal ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                {syncingLocal ? 'Saving...' : 'Save Backup to PC'}
              </button>
            )}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 14 }}>
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 6 }}>
              Target Subfolder Name
            </label>
            <input
              type="text"
              className="input input-mono"
              value={backupCfg.folderLabel}
              onChange={(e) => setBackupCfg({ ...backupCfg, folderLabel: e.target.value })}
              placeholder="aqs-vision"
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 6 }}>
              Backup File Prefix
            </label>
            <input
              type="text"
              className="input input-mono"
              value={backupCfg.filePrefix}
              onChange={(e) => setBackupCfg({ ...backupCfg, filePrefix: e.target.value })}
              placeholder="vision_backup"
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 6 }}>
              Cold Archive Retention (Days)
            </label>
            <input
              type="number"
              min={30}
              className="input input-mono"
              value={backupCfg.retentionDays}
              onChange={(e) => setBackupCfg({ ...backupCfg, retentionDays: Math.max(30, Number(e.target.value) || 365) })}
            />
          </div>
        </div>

        {/* Live Storage Destination & Network/IT Team Handoff Box */}
        <div
          style={{
            padding: '12px 14px',
            borderRadius: 8,
            background: 'var(--bone-white)',
            border: '1px solid var(--silk)',
            fontSize: 11,
            color: 'var(--slate)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--copper-bronze)' }}>
            Where Backups Are Stored on This Device / Network
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
            <span style={{ color: 'var(--ash)' }}>Device / NAS Drive Folder:</span>
            <span className="font-mono" style={{ fontWeight: 600, color: 'var(--charcoal)', wordBreak: 'break-all' }}>
              {backupCfg.hostTargetPath || `${backupCfg.hostBackupDir || './backups/vision-archive'}/${backupCfg.folderLabel || 'aqs-vision'}`}
            </span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
            <span style={{ color: 'var(--ash)' }}>Output File Pattern:</span>
            <span className="font-mono" style={{ color: 'var(--charcoal)', wordBreak: 'break-all' }}>
              {previewPath}.{backupCfg.includeJsonGz ? 'json.gz' : 'csv'}
            </span>
          </div>
          <div style={{ fontSize: 10, color: 'var(--ash)', paddingTop: 4, borderTop: '1px dashed var(--silk)' }}>
            <strong>For IT / Network Team:</strong> To point backups to a different drive or shared NAS later, set{' '}
            <span className="font-mono" style={{ color: 'var(--charcoal)' }}>HOST_VISION_BACKUP_DIR=/your/drive/or/nas/path</span>{' '}
            in <span className="font-mono">.env</span> and restart <span className="font-mono">pqc-core</span>.
          </div>
        </div>

        {/* Checkboxes */}
        <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 12, color: 'var(--slate)' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={backupCfg.autoBackupEnabled}
              onChange={(e) => setBackupCfg({ ...backupCfg, autoBackupEnabled: e.target.checked })}
            />
            Auto Daily Backup (02:00 AM IST)
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={backupCfg.includeJsonGz}
              onChange={(e) => setBackupCfg({ ...backupCfg, includeJsonGz: e.target.checked })}
            />
            GZIP JSON + SHA-256
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={backupCfg.includeCsv}
              onChange={(e) => setBackupCfg({ ...backupCfg, includeCsv: e.target.checked })}
            />
            Excel CSV Export
          </label>
        </div>

        {/* Actions */}
        <div
          style={{
            borderTop: '1px solid var(--silk)',
            paddingTop: 16,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleRunBackupNow}
              disabled={runningBackup}
              style={{ minHeight: 36, padding: '0 14px', fontSize: 12, gap: 6 }}
            >
              {runningBackup ? <Loader2 size={14} className="animate-spin" /> : <Archive size={14} />}
              {runningBackup ? 'Backing Up...' : 'Backup Now'}
            </button>
            {compact && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setCurrentTab('backup')}
                style={{ minHeight: 36, padding: '0 14px', fontSize: 12, gap: 6 }}
              >
                <FolderOpen size={14} /> View Archives
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleSaveBackupSettings}
            disabled={savingBackup}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              background: 'var(--copper-bronze)',
              color: '#fff',
              border: 'none',
              padding: '9px 18px',
              borderRadius: 8,
              fontWeight: 600,
              fontSize: 13,
              cursor: savingBackup ? 'not-allowed' : 'pointer',
              opacity: savingBackup ? 0.8 : 1,
            }}
          >
            {savingBackup ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
            Save Backup Folder
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      {/* ─── Header Bar (client/kap_eng PqcSettingsPage Layout) ─── */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16 }}>
        <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: 12,
              background: 'linear-gradient(135deg, #1e293b 0%, #0f172a 100%)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 4px 12px rgba(15, 23, 42, 0.15)',
              flexShrink: 0,
            }}
          >
            <Settings size={24} color="#f8fafc" />
          </div>
          <div>
            <h2 style={{ fontSize: 20, fontWeight: 700, color: 'var(--charcoal)', margin: 0 }}>
              System Settings & Report Layout
            </h2>
            <p style={{ fontSize: 12, color: 'var(--ash)', margin: 0, marginTop: 4 }}>
              Global Preferences, Backup Folder Location, GoDaddy SMTP Alerts & Report Layout Configuration
            </p>
          </div>
        </div>

        {/* ─── Segmented Pill Tab Switcher ─── */}
        <div
          style={{
            display: 'inline-flex',
            padding: 4,
            borderRadius: 10,
            background: 'var(--linen, #EEE9E1)',
            border: '1px solid var(--silk, #E8E2D9)',
            gap: 4,
          }}
        >
          <button
            type="button"
            onClick={() => setCurrentTab('system')}
            style={{
              padding: '6px 14px',
              borderRadius: 6,
              border: 'none',
              background: currentTab === 'system' ? '#FFFFFF' : 'transparent',
              color: currentTab === 'system' ? 'var(--charcoal, #1C1A18)' : 'var(--slate, #4A4540)',
              fontWeight: currentTab === 'system' ? 700 : 500,
              fontSize: 12,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              boxShadow: currentTab === 'system' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
              transition: 'all 0.15s ease',
            }}
          >
            <Settings size={14} />
            System & Reports
          </button>

          <button
            type="button"
            onClick={() => setCurrentTab('backup')}
            style={{
              padding: '6px 14px',
              borderRadius: 6,
              border: 'none',
              background: currentTab === 'backup' ? 'var(--copper-bronze, #69403C)' : 'transparent',
              color: currentTab === 'backup' ? '#FFFFFF' : 'var(--slate, #4A4540)',
              fontWeight: currentTab === 'backup' ? 700 : 500,
              fontSize: 12,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              boxShadow: currentTab === 'backup' ? '0 1px 3px rgba(105, 64, 60, 0.25)' : 'none',
              transition: 'all 0.15s ease',
            }}
          >
            <HardDrive size={14} />
            Backup & Archive
          </button>
        </div>
      </div>

      {/* ─── TAB 1: System & Reports (2-Column Grid matching client/kap_eng) ─── */}
      {currentTab === 'system' ? (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 380px), 1fr))',
            gap: 24,
            alignItems: 'flex-start',
          }}
        >
          {/* Left Column: Shift Management + Backup Folder Config + SMTP Email Config */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
            {/* ─── Shift Management Card (kap_eng style) ─── */}
            <div className="card" style={{ padding: 24 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Clock size={18} color="var(--copper-bronze)" />
                  <div>
                    <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
                      Shift Management
                    </h3>
                    <p style={{ fontSize: 11, color: 'var(--ash)', margin: '2px 0 0' }}>
                      Auto-tags every inspected part by active shift for filtering &amp; shift reports
                    </p>
                  </div>
                </div>
                <span className="badge badge-queued">{shifts.length} Active</span>
              </div>

              <div className="table-container" style={{ border: '1px solid var(--silk)' }}>
                <table>
                  <thead>
                    <tr>
                      <th>Shift Name</th>
                      <th style={{ width: 85, textAlign: 'center' }}>Start</th>
                      <th style={{ width: 85, textAlign: 'center' }}>End</th>
                      <th style={{ width: 70, textAlign: 'center' }}>Break</th>
                      <th style={{ width: 65, textAlign: 'right' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shifts.map((s) => (
                      <tr key={s.id} style={{ borderBottom: '1px solid var(--silk)' }}>
                        <td style={{ fontWeight: 600, fontSize: 13, color: 'var(--charcoal)' }}>{s.shiftName}</td>
                        <td className="font-mono" style={{ textAlign: 'center', fontSize: 12 }}>{s.startTime}</td>
                        <td className="font-mono" style={{ textAlign: 'center', fontSize: 12 }}>{s.endTime}</td>
                        <td className="font-mono" style={{ textAlign: 'center', fontSize: 12 }}>{s.breakMins}m</td>
                        <td style={{ textAlign: 'right' }}>
                          <button
                            type="button"
                            onClick={() => handleDeleteShift(s.id)}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--status-rejected)' }}
                            title="Remove Shift"
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    ))}
                    <tr>
                      <td style={{ padding: '8px' }}>
                        <input
                          type="text"
                          className="input"
                          style={{ minHeight: 32, fontSize: 12 }}
                          placeholder="e.g. Shift A"
                          value={newShift.shiftName}
                          onChange={(e) => setNewShift({ ...newShift, shiftName: e.target.value })}
                        />
                      </td>
                      <td style={{ padding: '8px' }}>
                        <input
                          type="time"
                          className="input font-mono"
                          style={{ minHeight: 32, fontSize: 11, padding: '0 6px' }}
                          value={newShift.startTime}
                          onChange={(e) => setNewShift({ ...newShift, startTime: e.target.value })}
                        />
                      </td>
                      <td style={{ padding: '8px' }}>
                        <input
                          type="time"
                          className="input font-mono"
                          style={{ minHeight: 32, fontSize: 11, padding: '0 6px' }}
                          value={newShift.endTime}
                          onChange={(e) => setNewShift({ ...newShift, endTime: e.target.value })}
                        />
                      </td>
                      <td style={{ padding: '8px' }}>
                        <input
                          type="number"
                          min={0}
                          className="input font-mono"
                          style={{ minHeight: 32, fontSize: 11, padding: '0 6px', width: 58 }}
                          placeholder="0"
                          value={newShift.breakMins || ''}
                          onChange={(e) => setNewShift({ ...newShift, breakMins: parseInt(e.target.value, 10) || 0 })}
                        />
                      </td>
                      <td style={{ padding: '8px', textAlign: 'right' }}>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={handleAddShift}
                          disabled={savingShift || !newShift.shiftName.trim() || !newShift.startTime || !newShift.endTime}
                          style={{ minHeight: 32, padding: '0 10px', fontSize: 11, gap: 4 }}
                        >
                          <Plus size={13} /> Add
                        </button>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            {renderBackupConfigCard(true)}

            {/* ─── SMTP Email Configuration (GoDaddy — kap_eng EmailSettingsPage style) ─── */}
            <div className="card" style={{ padding: 24 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 18 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Mail size={18} color="var(--copper-bronze)" />
                  <div>
                    <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
                      SMTP Email Configuration (GoDaddy)
                    </h3>
                    <p style={{ fontSize: 11, color: 'var(--ash)', margin: 0, marginTop: 2 }}>
                      Send automated NC Line-Stop & Repeat-NC escalation alerts to Higher Authority
                    </p>
                  </div>
                </div>

                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 12,
                    fontWeight: 700,
                    padding: '6px 12px',
                    borderRadius: 999,
                    border: `1px solid ${emailCfg.enabled ? '#10B981' : '#F59E0B'}`,
                    background: emailCfg.enabled ? '#ECFDF5' : '#FFFBEB',
                    color: emailCfg.enabled ? '#065F46' : '#92400E',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={emailCfg.enabled}
                    onChange={(e) => setEmailCfg({ ...emailCfg, enabled: e.target.checked })}
                  />
                  {emailCfg.enabled ? 'Alerts ACTIVE' : 'Alerts OFF (Click to Enable)'}
                </label>
              </div>

              {/* 1-Click GoDaddy Presets */}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ minHeight: 30, padding: '0 10px', fontSize: 11 }}
                  onClick={() => setEmailCfg({ ...emailCfg, smtpHost: 'smtpout.secureserver.net', smtpPort: 465, useSsl: true })}
                >
                  GoDaddy SSL (465)
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ minHeight: 30, padding: '0 10px', fontSize: 11 }}
                  onClick={() => setEmailCfg({ ...emailCfg, smtpHost: 'smtpout.secureserver.net', smtpPort: 587, useSsl: false })}
                >
                  GoDaddy TLS (587)
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ minHeight: 30, padding: '0 10px', fontSize: 11 }}
                  onClick={() => setEmailCfg({ ...emailCfg, smtpHost: 'smtp.office365.com', smtpPort: 587, useSsl: false })}
                >
                  GoDaddy M365 (587)
                </button>
              </div>

              {emailNotice && (
                <div
                  style={{
                    padding: '10px 14px',
                    borderRadius: 8,
                    marginBottom: 16,
                    background: emailNotice.type === 'ok' ? '#f0fdf4' : '#fef2f2',
                    border: `1px solid ${emailNotice.type === 'ok' ? '#bbf7d0' : '#fecaca'}`,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    color: emailNotice.type === 'ok' ? '#166534' : '#991b1b',
                    fontSize: 12,
                    fontWeight: 500,
                  }}
                >
                  {emailNotice.type === 'ok' ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
                  <span>{emailNotice.text}</span>
                </div>
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 6 }}>
                      SMTP Host Server *
                    </label>
                    <input
                      type="text"
                      className="input input-mono"
                      placeholder="smtpout.secureserver.net"
                      value={emailCfg.smtpHost}
                      onChange={(e) => setEmailCfg({ ...emailCfg, smtpHost: e.target.value })}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 6 }}>
                      Port & Encryption *
                    </label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        type="number"
                        className="input input-mono"
                        style={{ width: 90 }}
                        value={emailCfg.smtpPort}
                        onChange={(e) => setEmailCfg({ ...emailCfg, smtpPort: Number(e.target.value) })}
                      />
                      <select
                        className="input"
                        value={emailCfg.useSsl ? 'SSL' : 'TLS'}
                        onChange={(e) => setEmailCfg({ ...emailCfg, useSsl: e.target.value === 'SSL' })}
                      >
                        <option value="SSL">SSL (465)</option>
                        <option value="TLS">STARTTLS (587)</option>
                      </select>
                    </div>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 6 }}>
                      Username / GoDaddy Email *
                    </label>
                    <input
                      type="text"
                      className="input"
                      placeholder="alerts@yourcompany.com"
                      value={emailCfg.smtpUsername}
                      onChange={(e) =>
                        setEmailCfg({
                          ...emailCfg,
                          smtpUsername: e.target.value,
                          fromEmail: emailCfg.fromEmail || e.target.value,
                        })
                      }
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 6 }}>
                      Password / App Password
                    </label>
                    <input
                      type="password"
                      className="input"
                      placeholder={emailCfg.hasPassword ? 'Saved (blank to keep existing)' : 'Enter GoDaddy password'}
                      value={emailCfg.smtpPassword || ''}
                      onChange={(e) => setEmailCfg({ ...emailCfg, smtpPassword: e.target.value })}
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 6 }}>
                      Sender Email (From) *
                    </label>
                    <input
                      type="text"
                      className="input"
                      placeholder="alerts@yourcompany.com"
                      value={emailCfg.fromEmail}
                      onChange={(e) => setEmailCfg({ ...emailCfg, fromEmail: e.target.value })}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 6 }}>
                      Sender Display Name
                    </label>
                    <input
                      type="text"
                      className="input"
                      placeholder="AQS-Vision System"
                      value={emailCfg.fromName}
                      onChange={(e) => setEmailCfg({ ...emailCfg, fromName: e.target.value })}
                    />
                  </div>
                </div>

                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
                      <Users size={14} color="var(--copper-bronze)" />
                      Select Higher Authorities Directly (from Users)
                    </label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ minHeight: 26, padding: '0 8px', fontSize: 10.5 }}
                        onClick={() => setShowAllDirectoryUsers((v) => !v)}
                      >
                        {showAllDirectoryUsers ? 'Authorities Only' : 'Show All Users'}
                      </button>
                      {selectableUsersWithEmail.length > 0 && (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          style={{ minHeight: 26, padding: '0 8px', fontSize: 10.5 }}
                          onClick={selectAllAuthorities}
                        >
                          Select All ({selectableUsersWithEmail.length})
                        </button>
                      )}
                      {emailCfg.recipientEmails.trim() && (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          style={{ minHeight: 26, padding: '0 8px', fontSize: 10.5 }}
                          onClick={() => setEmailCfg({ ...emailCfg, recipientEmails: '' })}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Direct 1-Click Higher Authority Cards */}
                  <div
                    style={{
                      padding: 10,
                      borderRadius: 10,
                      background: 'var(--bone-white)',
                      border: '1px solid var(--silk)',
                      marginBottom: 10,
                    }}
                  >
                    {selectableUsersWithEmail.length === 0 ? (
                      <div style={{ fontSize: 12, color: 'var(--slate)', padding: '6px 4px' }}>
                        No Higher Authority emails saved yet. Add emails in{' '}
                        <Link to="/settings/users" style={{ color: 'var(--copper-bronze)', fontWeight: 600 }}>
                          Users → Edit &amp; Sidebar Access
                        </Link>{' '}
                        to select them with 1 click.
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                        {selectableUsersWithEmail.map((u) => {
                          const em = (u.email || '').trim();
                          const isSelected = selectedRecipientSet.has(em.toLowerCase());
                          const isSuper = isSuperAdminUser(u);
                          return (
                            <button
                              key={u.id}
                              type="button"
                              onClick={() => toggleRecipientEmail(em)}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 8,
                                padding: '7px 11px',
                                borderRadius: 8,
                                border: `1px solid ${isSelected ? 'var(--copper-bronze)' : 'var(--silk)'}`,
                                background: isSelected ? 'rgba(105, 64, 60, 0.10)' : '#FFFFFF',
                                color: 'var(--charcoal)',
                                cursor: 'pointer',
                                textAlign: 'left',
                                transition: 'all 0.15s ease',
                              }}
                            >
                              <span
                                style={{
                                  width: 16,
                                  height: 16,
                                  borderRadius: 4,
                                  background: isSelected ? 'var(--copper-bronze)' : 'transparent',
                                  border: `1.5px solid ${isSelected ? 'var(--copper-bronze)' : 'var(--stone)'}`,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  flexShrink: 0,
                                }}
                              >
                                {isSelected && <Check size={11} color="#fff" strokeWidth={3} />}
                              </span>
                              <span>
                                <span style={{ display: 'block', fontSize: 12, fontWeight: 600, lineHeight: 1.2 }}>
                                  {u.fullName}{' '}
                                  <span style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--copper-bronze)', textTransform: 'uppercase' }}>
                                    · {isSuper ? 'Super Admin' : u.role.replace('_', ' ')}
                                  </span>
                                </span>
                                <span className="font-mono" style={{ display: 'block', fontSize: 10.5, color: 'var(--ash)', marginTop: 1 }}>
                                  {em}
                                </span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {missingEmailAuthorities.length > 0 && (
                      <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px dashed var(--stone)', fontSize: 11, color: 'var(--ash)' }}>
                        Missing email for:{' '}
                        {missingEmailAuthorities.map((u) => u.fullName).join(', ')} —{' '}
                        <Link to="/settings/users" style={{ color: 'var(--copper-bronze)', fontWeight: 600 }}>
                          Add in Users
                        </Link>
                      </div>
                    )}
                  </div>

                  <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: 'var(--slate)', marginBottom: 5 }}>
                    Selected &amp; Additional Escalation Recipients (comma-separated) *
                  </label>
                  <input
                    type="text"
                    className="input"
                    placeholder="qualityhead@company.com, supervisor@company.com"
                    value={emailCfg.recipientEmails}
                    onChange={(e) => setEmailCfg({ ...emailCfg, recipientEmails: e.target.value })}
                  />
                </div>

                <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 12, color: 'var(--slate)' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={emailCfg.sendOnNcLock}
                      onChange={(e) => setEmailCfg({ ...emailCfg, sendOnNcLock: e.target.checked })}
                    />
                    Hard NC Line-Stop
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={emailCfg.sendOnRepeatNc}
                      onChange={(e) => setEmailCfg({ ...emailCfg, sendOnRepeatNc: e.target.checked })}
                    />
                    Repeat-NC Scan
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={emailCfg.sendOnNcCleared}
                      onChange={(e) => setEmailCfg({ ...emailCfg, sendOnNcCleared: e.target.checked })}
                    />
                    NC Cleared Notice
                  </label>
                </div>

                <div
                  style={{
                    borderTop: '1px solid var(--silk)',
                    paddingTop: 16,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <input
                      type="email"
                      className="input"
                      placeholder="Test Recipient Email (optional)"
                      value={testRecipient}
                      onChange={(e) => setTestRecipient(e.target.value)}
                      style={{ width: 210, minHeight: 36, fontSize: 12 }}
                    />
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={handleTestEmail}
                      disabled={testingEmail || !emailCfg.smtpHost}
                      style={{ minHeight: 36, padding: '0 14px', fontSize: 12, gap: 6 }}
                    >
                      {testingEmail ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                      Test Connection
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={handleSaveEmail}
                    disabled={savingEmail}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 8,
                      background: 'var(--copper-bronze)',
                      color: '#fff',
                      border: 'none',
                      padding: '9px 20px',
                      borderRadius: 8,
                      fontWeight: 600,
                      fontSize: 13,
                      cursor: savingEmail ? 'not-allowed' : 'pointer',
                      opacity: savingEmail ? 0.8 : 1,
                    }}
                  >
                    {savingEmail ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
                    Save Configuration
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Global Report Layout & Company Profile */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
            <div className="card" style={{ padding: 24 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
                <Settings size={18} color="var(--copper-bronze)" />
                <div>
                  <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
                    Global Report Layout & Company Profile
                  </h3>
                  <p style={{ fontSize: 11, color: 'var(--ash)', margin: 0, marginTop: 2 }}>
                    Applies to AQS-Vision reports, PQC inspections, and exported QMS headers.
                  </p>
                </div>
              </div>

              {saveSuccess && (
                <div
                  style={{
                    background: '#f0fdf4',
                    border: '1px solid #bbf7d0',
                    color: '#166534',
                    padding: '10px 14px',
                    borderRadius: 8,
                    marginBottom: 18,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                >
                  <CheckCircle2 size={16} />
                  Settings saved successfully. All reports have been updated.
                </div>
              )}

              {loading ? (
                <div style={{ textAlign: 'center', padding: 40, color: 'var(--ash)' }}>Loading configuration...</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
                  {/* Logo Upload */}
                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 8 }}>
                      Company Logo (Report Header)
                    </label>
                    <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
                      <div
                        style={{
                          width: 120,
                          height: 100,
                          borderRadius: 8,
                          border: '1px dashed var(--dust)',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          justifyContent: 'center',
                          background: 'var(--bone-white)',
                          color: 'var(--ash)',
                          overflow: 'hidden',
                          position: 'relative',
                        }}
                      >
                        {config.customerLogo ? (
                          <>
                            <img
                              src={config.customerLogo}
                              alt="Logo"
                              style={{ width: '100%', height: '100%', objectFit: 'contain', padding: 8 }}
                            />
                            <button
                              type="button"
                              onClick={() => setConfig({ ...config, customerLogo: '' })}
                              style={{
                                position: 'absolute',
                                top: 4,
                                right: 4,
                                background: 'var(--status-rejected)',
                                color: 'white',
                                border: 'none',
                                borderRadius: '50%',
                                width: 22,
                                height: 22,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer',
                              }}
                            >
                              <Trash2 size={11} />
                            </button>
                          </>
                        ) : (
                          <>
                            <div
                              style={{
                                width: 32,
                                height: 32,
                                borderRadius: '50%',
                                background: 'var(--silk)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                marginBottom: 4,
                              }}
                            >
                              <Plus size={16} color="var(--copper-bronze)" />
                            </div>
                            <span style={{ fontSize: 10, fontWeight: 500 }}>Upload Logo</span>
                          </>
                        )}
                      </div>
                      <div style={{ flex: 1, minWidth: 160 }}>
                        <label
                          className="btn btn-secondary"
                          style={{ display: 'inline-flex', minHeight: 36, fontSize: 13, cursor: 'pointer' }}
                        >
                          Browse Files
                          <input type="file" accept="image/*" onChange={handleLogoUpload} style={{ display: 'none' }} />
                        </label>
                        <p style={{ fontSize: 11, color: 'var(--ash)', marginTop: 8, lineHeight: 1.4 }}>
                          Upload a logo to appear on printed quality reports.
                          <br />
                          <span style={{ color: 'var(--copper-bronze)' }}>Recommended: PNG with transparent background.</span>
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Company Name & Address */}
                  <div>
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 12,
                        fontWeight: 600,
                        color: 'var(--charcoal)',
                        marginBottom: 6,
                      }}
                    >
                      <Building2 size={14} color="var(--copper-bronze)" /> Company Name
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Aarush Quality Services"
                      value={config.companyName || ''}
                      onChange={(e) => setConfig({ ...config, companyName: e.target.value })}
                      className="input"
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 6 }}>
                      Company Address
                    </label>
                    <textarea
                      rows={2}
                      placeholder="Plant address for QMS report headers"
                      value={config.companyAddress || ''}
                      onChange={(e) => setConfig({ ...config, companyAddress: e.target.value })}
                      className="input"
                      style={{ resize: 'vertical', minHeight: 60, padding: '8px 12px' }}
                    />
                  </div>

                  <hr style={{ border: 'none', borderTop: '1px solid var(--silk)', margin: 0 }} />

                  {/* Document Control Fields */}
                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 6 }}>
                      Doc. No.
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. QMS/F/01"
                      value={config.docNo || ''}
                      onChange={(e) => setConfig({ ...config, docNo: e.target.value })}
                      className="input"
                    />
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 14 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 6 }}>
                        Rev. No. / Date
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. 00 / 01.01.2026"
                        value={config.revNo || ''}
                        onChange={(e) => setConfig({ ...config, revNo: e.target.value })}
                        className="input"
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 6 }}>
                        Issue Date
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. 01.01.2026"
                        value={config.issueDate || ''}
                        onChange={(e) => setConfig({ ...config, issueDate: e.target.value })}
                        className="input"
                      />
                    </div>
                  </div>

                  <div style={{ paddingTop: 12, borderTop: '1px solid var(--silk)' }}>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 6 }}>
                      LAN / Static IP Host Override (Optional)
                    </label>
                    <input
                      type="text"
                      placeholder="Auto-detected (e.g. http://192.168.1.50:9090)"
                      defaultValue={localStorage.getItem('custom_qr_base_url') || ''}
                      onChange={(e) => {
                        if (e.target.value.trim()) localStorage.setItem('custom_qr_base_url', e.target.value.trim());
                        else localStorage.removeItem('custom_qr_base_url');
                        window.dispatchEvent(new Event('qr_url_updated'));
                      }}
                      className="input input-mono"
                    />
                    <span style={{ fontSize: 10, color: 'var(--ash)', marginTop: 4, display: 'block' }}>
                      Leave blank to auto-detect your server LAN IP or Static IP from the browser URL.
                    </span>
                  </div>

                  <div style={{ paddingTop: 14, borderTop: '1px solid var(--silk)', display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={handleSaveReportLayout}
                      disabled={saving}
                      style={{ gap: 8, minWidth: 140 }}
                    >
                      {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
                      {saving ? 'Saving...' : 'Save Layout'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        /* ─── TAB 2: Full Backup & Archive Manager ─── */
        <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
          {renderBackupConfigCard(false)}

          {/* Cold Rotation + Archive Files Table */}
          <div className="card" style={{ padding: 24 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 18 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Archive size={18} color="var(--copper-bronze)" />
                <div>
                  <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
                    Stored Backup Archives & Downloads
                  </h3>
                  <p style={{ fontSize: 11, color: 'var(--ash)', margin: 0, marginTop: 2 }}>
                    Active Directory: <span className="font-mono">{archives?.backupDir || backupCfg.backupDir}</span>
                  </p>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <label
                  className="btn btn-secondary"
                  style={{ minHeight: 34, padding: '0 12px', fontSize: 12, gap: 6, cursor: restoringArchive ? 'wait' : 'pointer' }}
                >
                  {restoringArchive === '__upload__' ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
                  {restoringArchive === '__upload__' ? 'Recovering...' : 'Restore from File (.json.gz)'}
                  <input
                    type="file"
                    accept=".gz,.json"
                    onChange={handleRestoreUploadFile}
                    disabled={Boolean(restoringArchive)}
                    style={{ display: 'none' }}
                  />
                </label>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={fetchBackupData}
                  style={{ minHeight: 34, padding: '0 12px', fontSize: 12, gap: 6 }}
                >
                  <RefreshCw size={13} /> Refresh
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleColdRotate}
                  disabled={rotatingCold}
                  style={{ minHeight: 34, padding: '0 12px', fontSize: 12, gap: 6 }}
                >
                  {rotatingCold ? <Loader2 size={13} className="animate-spin" /> : <HardDrive size={13} />}
                  Cold Rotate ({backupCfg.retentionDays}d+)
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={handleRunBackupNow}
                  disabled={runningBackup}
                  style={{ minHeight: 34, padding: '0 14px', fontSize: 12, gap: 6 }}
                >
                  {runningBackup ? <Loader2 size={13} className="animate-spin" /> : <Archive size={13} />}
                  Run Backup Now
                </button>
              </div>
            </div>

            <div className="table-container">
              <table>
                <thead>
                  <tr>
                    <th>Archive File</th>
                    <th>Folder Path</th>
                    <th>Type</th>
                    <th style={{ textAlign: 'right' }}>Size</th>
                    <th>Created</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {!archives || archives.files.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: 'center', padding: 28, color: 'var(--ash)' }}>
                        No backup archives yet. Click <strong>Run Backup Now</strong> to create your first backup in the configured folder.
                      </td>
                    </tr>
                  ) : (
                    archives.files.map((f) => (
                      <tr key={f.relativePath}>
                        <td className="font-mono" style={{ fontWeight: 600, color: 'var(--charcoal)', fontSize: 12 }}>
                          {f.filename}
                        </td>
                        <td className="font-mono" style={{ fontSize: 11, color: 'var(--ash)' }}>
                          {f.relativePath}
                        </td>
                        <td>
                          <span className="badge badge-queued">{f.type === 'GZIP_ARCHIVE' ? 'JSON.GZ' : 'CSV'}</span>
                        </td>
                        <td className="font-mono" style={{ textAlign: 'right', fontSize: 12 }}>
                          {formatBytes(f.sizeBytes)}
                        </td>
                        <td className="font-mono" style={{ fontSize: 11, color: 'var(--slate)' }}>
                          {new Date(f.modifiedAt).toLocaleString()}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div style={{ display: 'inline-flex', gap: 6, justifyContent: 'flex-end' }}>
                            {f.type === 'GZIP_ARCHIVE' && (
                              <button
                                type="button"
                                className="btn btn-secondary"
                                disabled={Boolean(restoringArchive)}
                                onClick={() => handleRestoreFromPath(f.relativePath, f.filename)}
                                style={{ minHeight: 28, padding: '0 10px', fontSize: 11, gap: 5 }}
                              >
                                {restoringArchive === f.relativePath ? (
                                  <Loader2 size={12} className="animate-spin" />
                                ) : (
                                  <RotateCcw size={12} />
                                )}
                                Restore
                              </button>
                            )}
                            <a
                              href={getVisionArchiveDownloadUrl(f.relativePath)}
                              download={f.filename}
                              className="btn btn-secondary"
                              style={{ minHeight: 28, padding: '0 10px', fontSize: 11, gap: 5, textDecoration: 'none' }}
                            >
                              <Download size={12} /> Download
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

          {/* ── System Administrator / Developer Danger Zone (Admin Only) ── */}
          {isSystemAdmin && (
            <div
              className="card"
              style={{
                padding: 24,
                border: '1.5px solid rgba(139, 58, 58, 0.35)',
                background: '#FDF7F7',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
                <ShieldAlert size={18} color="var(--status-rejected)" />
                <div>
                  <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--status-rejected)', margin: 0 }}>
                    System Administrator — Purge All Vision Data
                  </h3>
                  <p style={{ fontSize: 11, color: 'var(--slate)', margin: '2px 0 0' }}>
                    Visible only to System Administrator. Permanently deletes all inspections, NC escalations, and shift sessions from PostgreSQL (backup files on disk stay safe).
                  </p>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  type="password"
                  className="input input-mono"
                  style={{ maxWidth: 260, minHeight: 38, fontSize: 12, background: '#fff' }}
                  placeholder="Enter Master Key..."
                  value={purgeKey}
                  onChange={(e) => setPurgeKey(e.target.value)}
                />
                <button
                  type="button"
                  onClick={handlePurgeAllData}
                  disabled={purging || !purgeKey.trim()}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    background: 'var(--status-rejected)',
                    color: '#fff',
                    border: 'none',
                    padding: '9px 18px',
                    borderRadius: 8,
                    fontWeight: 600,
                    fontSize: 12,
                    cursor: purging || !purgeKey.trim() ? 'not-allowed' : 'pointer',
                    opacity: purging || !purgeKey.trim() ? 0.6 : 1,
                  }}
                >
                  {purging ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                  {purging ? 'Deleting All Data...' : 'Delete All Vision Data'}
                </button>
              </div>

              <div
                style={{
                  marginTop: 14,
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: '#fff',
                  border: '1px solid var(--silk)',
                  fontSize: 11,
                  color: 'var(--slate)',
                }}
              >
                <div style={{ fontWeight: 600, color: 'var(--charcoal)', marginBottom: 4 }}>
                  Fresh Docker Clean-Start Command (Full DB Wipe + Latest Build):
                </div>
                <div className="font-mono" style={{ fontSize: 11, color: 'var(--charcoal)', wordBreak: 'break-all' }}>
                  docker compose down -v &amp;&amp; docker compose up -d --build
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ─── Interactive Server Folder Browser Modal ─── */}
      {folderModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(28, 26, 24, 0.55)',
            backdropFilter: 'blur(3px)',
            zIndex: 100,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onClick={() => setFolderModalOpen(false)}
        >
          <div
            className="card"
            style={{
              width: '100%',
              maxWidth: 560,
              maxHeight: '85vh',
              display: 'flex',
              flexDirection: 'column',
              padding: 0,
              overflow: 'hidden',
              background: 'var(--warm-white)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div
              style={{
                padding: '16px 20px',
                borderBottom: '1px solid var(--silk)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <FolderOpen size={18} color="var(--copper-bronze)" />
                <div>
                  <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--charcoal)' }}>
                    Select Backup Folder on Server
                  </h3>
                  <div style={{ fontSize: 11, color: 'var(--ash)' }}>
                    Browse directories or create a new folder for AQS-Vision backups
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setFolderModalOpen(false)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ash)', padding: 4 }}
              >
                <X size={18} />
              </button>
            </div>

            {/* Current Path & Quick Navigation */}
            <div style={{ padding: '12px 20px', background: 'var(--bone-white)', borderBottom: '1px solid var(--silk)', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={!folderBrowse?.parentPath || folderLoading}
                  onClick={() => folderBrowse?.parentPath && openServerFolderBrowser(folderBrowse.parentPath)}
                  style={{ minHeight: 30, padding: '0 10px', fontSize: 11, gap: 4 }}
                >
                  <ArrowUp size={13} /> Up
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={folderLoading}
                  onClick={() => openServerFolderBrowser(folderBrowse?.defaultRoot || '/var/backups/ppc-vision')}
                  style={{ minHeight: 30, padding: '0 10px', fontSize: 11, gap: 4 }}
                >
                  <HardDrive size={13} /> Default Backup Root
                </button>
                <span
                  className="font-mono"
                  style={{
                    fontSize: 11,
                    color: 'var(--charcoal)',
                    background: '#fff',
                    border: '1px solid var(--silk)',
                    padding: '4px 10px',
                    borderRadius: 6,
                    flex: 1,
                    minWidth: 160,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={folderBrowse?.currentPath || ''}
                >
                  {folderBrowse?.currentPath || '...'}
                </span>
              </div>

              {/* Create New Subfolder Inline */}
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="text"
                  className="input input-mono"
                  style={{ minHeight: 32, fontSize: 12, flex: 1 }}
                  placeholder="New folder name (e.g. line-1-backups)"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleCreateServerFolder()}
                />
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={!newFolderName.trim() || creatingFolder || !folderBrowse?.writable}
                  onClick={handleCreateServerFolder}
                  style={{ minHeight: 32, padding: '0 12px', fontSize: 11, gap: 5 }}
                >
                  {creatingFolder ? <Loader2 size={13} className="animate-spin" /> : <FolderPlus size={13} />}
                  New Folder
                </button>
              </div>
            </div>

            {/* Folder List */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '8px 12px', minHeight: 200 }}>
              {folderLoading ? (
                <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: 180, color: 'var(--ash)', gap: 8 }}>
                  <Loader2 size={18} className="animate-spin" /> Loading folders...
                </div>
              ) : !folderBrowse || folderBrowse.folders.length === 0 ? (
                <div style={{ textAlign: 'center', padding: 36, color: 'var(--ash)', fontSize: 12 }}>
                  No subfolders inside this directory. You can create a new folder above or select this directory directly.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {folderBrowse.folders.map((dir) => (
                    <button
                      key={dir.path}
                      type="button"
                      onClick={() => openServerFolderBrowser(dir.path)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        width: '100%',
                        padding: '10px 12px',
                        borderRadius: 8,
                        border: '1px solid transparent',
                        background: 'transparent',
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.background = 'var(--linen)';
                        e.currentTarget.style.borderColor = 'var(--silk)';
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.background = 'transparent';
                        e.currentTarget.style.borderColor = 'transparent';
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                        <FolderOpen size={16} color="var(--copper-bronze)" style={{ flexShrink: 0 }} />
                        <span className="font-mono" style={{ fontSize: 13, fontWeight: 500, color: 'var(--charcoal)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {dir.name}
                        </span>
                      </div>
                      <ChevronRight size={15} color="var(--ash)" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div
              style={{
                padding: '14px 20px',
                borderTop: '1px solid var(--silk)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
                background: 'var(--warm-white)',
              }}
            >
              <span style={{ fontSize: 11, color: folderBrowse?.writable ? 'var(--status-completed)' : 'var(--status-rejected)', fontWeight: 600 }}>
                {folderBrowse?.writable ? 'Writable folder' : 'Read-only directory'}
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setFolderModalOpen(false)}
                  style={{ minHeight: 36, padding: '0 14px', fontSize: 12 }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!folderBrowse || !folderBrowse.writable}
                  onClick={() => {
                    if (folderBrowse) {
                      setBackupCfg({ ...backupCfg, backupDir: folderBrowse.currentPath });
                    }
                    setFolderModalOpen(false);
                  }}
                  style={{ minHeight: 36, padding: '0 16px', fontSize: 12, gap: 6 }}
                >
                  <CheckCircle2 size={14} /> Select This Folder
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
