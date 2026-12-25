import { useState, useRef, useEffect } from 'react';
import { Outlet, Link, useLocation } from 'react-router-dom';
import { useAuthStore } from '@/store/authStore';
import { useUiStore } from '@/store/uiStore';
import { useNotificationStore } from '@/store/notificationStore';
import { useWebSocket } from '@/websocket/useWebSocket';
import { badgeToggleApi, logoutApi } from '@/api/auth.api';
import { getCurrentUserApi } from '@/api/users.api';
import { canAccessSidebarPath, isSuperAdminUser, isDeveloperUser, getAuthorityLabel } from '@/lib/sidebarPermissions';
import { startCameraEngine, stopCameraEngine, resetCameraEngine, recordStationResetApi } from '@/api/vision.api';
import {
  AlertTriangle,
  BarChart3, FileText, Settings, Bell, Menu, LogOut, RotateCcw, Nfc,
  Users, CheckCircle, CheckCheck, X, ScanBarcode, Target, Cpu, LayoutGrid, HardDrive, Router, ShieldCheck
} from 'lucide-react';

const navSections = [
  {
    title: 'Quality',
    items: [
      { label: 'Auto-Vision Inspect', path: '/pqc/auto-vision-inspection', icon: ScanBarcode, roles: ['ADMIN', 'QUALITY_INSPECTOR', 'SUPERVISOR', 'WORKER'] },
      { label: '24/7 Quad Monitor', path: '/pqc/vision-floor', icon: LayoutGrid, roles: ['ADMIN', 'QUALITY_INSPECTOR', 'SUPERVISOR', 'VIEWER', 'WORKER'] },
      { label: 'Dispatch Verify', path: '/pqc/dispatch-verify', icon: ShieldCheck, roles: ['ADMIN', 'QUALITY_INSPECTOR', 'SUPERVISOR', 'VIEWER', 'WORKER'] },
      { label: 'AI Model Studio', path: '/pqc/vision-studio', icon: Cpu, roles: ['ADMIN', 'QUALITY_INSPECTOR'] },
      { label: 'Vision Results', path: '/pqc/vision-results', icon: Target, roles: ['ADMIN', 'QUALITY_INSPECTOR', 'SUPERVISOR'] },
      { label: 'NC Records', path: '/nc-records', icon: AlertTriangle, roles: ['ADMIN', 'SUPERVISOR', 'QUALITY_INSPECTOR'] },
    ],
  },
  {
    title: 'Intelligence',
    items: [
      { label: 'Vision Intelligence', path: '/pqc/vision-intelligence', icon: BarChart3, roles: ['ADMIN', 'SUPERVISOR', 'QUALITY_INSPECTOR', 'VIEWER'] },
    ],
  },
  {
    title: 'System',
    items: [
      { label: 'Archive & Backups', path: '/pqc/vision-archive', icon: HardDrive, roles: ['ADMIN', 'SUPERVISOR'] },
      { label: 'IoT Devices', path: '/pqc/iot-devices', icon: Router, roles: ['ADMIN', 'SUPERVISOR'] },
      { label: 'Users', path: '/settings/users', icon: Users, roles: ['ADMIN'] },
      { label: 'Settings', path: '/settings', icon: Settings, roles: ['ADMIN'] },
    ],
  },
];

export default function AppLayout() {
  const user = useAuthStore((s) => s.user);
  const refreshToken = useAuthStore((s) => s.refreshToken);
  const setAuth = useAuthStore((s) => s.setAuth);
  const updateUser = useAuthStore((s) => s.updateUser);
  const clearAuth = useAuthStore((s) => s.clearAuth);
  const { sidebarOpen, toggleSidebar, currentPageTitle } = useUiStore();
  const notifications = useNotificationStore((s) => s.notifications);
  const addNotification = useNotificationStore((s) => s.addNotification);
  const markAsRead = useNotificationStore((s) => s.markAsRead);
  const markAllAsRead = useNotificationStore((s) => s.markAllAsRead);
  const clearAll = useNotificationStore((s) => s.clearAll);

  const [isNotifOpen, setNotifOpen] = useState(false);
  const [resettingStation, setResettingStation] = useState(false);
  const [shiftToast, setShiftToast] = useState<string | null>(null);
  const rfidBufRef = useRef('');
  const rfidLastKeyRef = useRef(0);
  const [liveNcBanner, setLiveNcBanner] = useState<{
    ncCode?: string;
    dataMatrix?: string;
    missingOperation?: string;
    operatorName?: string;
    shiftName?: string;
    title?: string;
  } | null>(null);
  const notifRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onVisionLive = (e: Event) => {
      const data = (e as CustomEvent).detail;
      if (!data) return;
      if (data.eventType === 'VISION_NC_ESCALATION') {
        setLiveNcBanner({
          ncCode: data.ncCode,
          dataMatrix: data.dataMatrix,
          missingOperation: data.missingOperation,
          operatorName: data.operatorName,
          shiftName: data.shiftName,
          title: data.title,
        });
      } else if (data.eventType === 'VISION_NC_CLEARED') {
        setLiveNcBanner(null);
      }
    };
    window.addEventListener('aqs-vision-live-update', onVisionLive);
    return () => window.removeEventListener('aqs-vision-live-update', onVisionLive);
  }, []);
  const location = useLocation();
  const { connected } = useWebSocket();

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const unreadCount = notifications.filter(n => !n.isRead).length;
  const userRole = user?.role || 'VIEWER';
  const isDeveloper = isDeveloperUser(user);
  const isSuperAdmin = isSuperAdminUser(user);
  const isShopFloorOperator = !isDeveloper && !isSuperAdmin && (userRole === 'WORKER' || userRole === 'QUALITY_INSPECTOR');

  // Keep current user's sidebar permissions & Developer/Super-Admin status live-synced with DB on load
  useEffect(() => {
    if (!user?.id) return;
    let active = true;
    getCurrentUserApi()
      .then((res) => {
        if (!active || !res.success || !res.data) return;
        const u = res.data;
        updateUser({
          fullName: u.fullName,
          email: u.email ?? null,
          role: u.role,
          isSuperAdmin: Boolean(u.isSuperAdmin || u.superAdmin),
          isDeveloper: Boolean(u.isDeveloper || u.developer || u.authorityTier === 'DEVELOPER'),
          authorityTier: u.authorityTier,
          allowedSidebarPaths: u.allowedSidebarPaths ?? null,
          signatureUrl: u.signatureUrl,
        });
      })
      .catch(() => {});
    return () => { active = false; };
  }, [user?.id, updateUser]);
  const isOnVisionStation =
    location.pathname.startsWith('/pqc/vision-floor') ||
    location.pathname.startsWith('/pqc/auto-vision-inspection');

  // Role-based web logout (ONLY for Admin / Supervisor / Viewer — NEVER touches camera or shop-floor shift)
  const handleLogout = async () => {
    try {
      await logoutApi(refreshToken || undefined);
    } catch {
      // proceed with client sign-out even if token already expired
    }
    clearAuth();
    window.location.href = '/login';
  };

  // Operator / Admin Station & Camera Reset (resets camera & inspection cycle without ending shift)
  const handleResetStation = async () => {
    if (resettingStation) return;
    setResettingStation(true);
    try {
      await Promise.all([resetCameraEngine(), recordStationResetApi('STATION-1')]);
      window.dispatchEvent(new CustomEvent('aqs-station-reset'));
      setShiftToast('Camera & inspection cycle reset cleanly.');
      setTimeout(() => setShiftToast(null), 3500);
    } finally {
      setResettingStation(false);
    }
  };

  // Global USB HID RFID Listener for Shop-Floor Operators:
  // - Same card tapped again -> ends shift, STOPS camera, redirects to /login
  // - Different operator card tapped -> auto-closes previous shift & seamlessly hands over to new operator
  useEffect(() => {
    if (!isShopFloorOperator || location.pathname.startsWith('/pqc/dispatch-verify')) return;

    const onKeyDown = (e: KeyboardEvent) => {
      // Do not intercept if user is typing inside an explicit modal input (e.g., NC clearance remarks/PIN)
      const activeTag = (document.activeElement?.tagName || '').toLowerCase();
      if (activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select') {
        return;
      }

      const now = Date.now();
      const gap = now - rfidLastKeyRef.current;

      if (e.key === 'Enter') {
        const captured = rfidBufRef.current.trim();
        rfidBufRef.current = '';
        if (captured.length >= 6 && captured.length <= 20 && /^[0-9A-Za-z]+$/.test(captured) && gap < 120) {
          e.preventDefault();
          e.stopPropagation();
          badgeToggleApi(captured, 'STATION-1')
            .then(async (res) => {
              if (!res.success || !res.data) return;
              const { action, previousOperator, durationMins, auth } = res.data;
              if (action === 'TAPPED_OUT') {
                await stopCameraEngine();
                setShiftToast(`Shift ended (${durationMins ?? 0} mins). Camera placed in standby.`);
                setTimeout(() => {
                  clearAuth();
                  window.location.href = '/login';
                }, 900);
              } else if ((action === 'HANDOVER_LOGIN' || action === 'TAPPED_IN') && auth?.user) {
                const u = auth.user;
                setAuth(
                  {
                    id: u.id,
                    username: u.username,
                    fullName: u.fullName,
                    email: u.email ?? null,
                    role: u.role,
                    employeeCode: u.employeeCode,
                    factoryId: u.factoryId,
                    isCalibrationWorker: u.calibrationWorker || u.isCalibrationWorker || false,
                    isSuperAdmin: Boolean(u.isSuperAdmin || u.superAdmin),
                    isDeveloper: Boolean(u.isDeveloper || u.developer || u.authorityTier === 'DEVELOPER'),
                    authorityTier: u.authorityTier,
                    allowedSidebarPaths: u.allowedSidebarPaths ?? null,
                    signatureUrl: u.signatureUrl,
                  },
                  auth.accessToken,
                  auth.refreshToken
                );
                void startCameraEngine();
                const msg = previousOperator
                  ? `Shift handover: ${previousOperator} signed out -> ${u.fullName} active.`
                  : `Shift started for ${u.fullName}. Camera active.`;
                setShiftToast(msg);
                addNotification('Shift Handover', msg, 'info');
                setTimeout(() => setShiftToast(null), 4500);
              }
            })
            .catch(() => {
              setShiftToast('Unrecognized RFID card. Register card in Users first.');
              setTimeout(() => setShiftToast(null), 3500);
            });
        }
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (gap > 90) {
          rfidBufRef.current = e.key;
        } else {
          rfidBufRef.current += e.key;
        }
        rfidLastKeyRef.current = now;
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isShopFloorOperator, location.pathname, clearAuth, setAuth, addNotification]);

  return (
    <div style={{ display: 'flex', height: '100vh', overflow: 'hidden', background: 'var(--bone-white)' }}>
      {/* Mobile Backdrop Overlay */}
      <div 
        className={`sidebar-backdrop no-print ${sidebarOpen ? 'active' : ''}`} 
        onClick={toggleSidebar} 
      />

      {/* Sidebar */}
      <aside
        className={`app-sidebar no-print ${sidebarOpen ? 'open' : 'closed'}`}
        style={{
          width: sidebarOpen ? 'var(--sidebar-width)' : '0px',
          minWidth: sidebarOpen ? 'var(--sidebar-width)' : '0px',
          flexShrink: 0,
          background: 'var(--warm-white)',
          height: '100vh',
          overflow: 'hidden',
          transition: 'width 0.24s ease, min-width 0.24s ease',
          borderRight: sidebarOpen ? '1px solid var(--silk)' : 'none',
        }}
      >
        <div
          style={{
            width: 'var(--sidebar-width)',
            minWidth: 'var(--sidebar-width)',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
        {/* Logo */}
        <div style={{ padding: '20px 20px 16px', borderBottom: '1px solid var(--silk)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{
              width: 32, height: 32, borderRadius: 8,
              background: 'linear-gradient(135deg, var(--copper-bronze), var(--copper-dark))',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              color: 'white', fontWeight: 700, fontSize: 14,
            }}>
              AQS
            </div>
            <div>
              <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--charcoal)', letterSpacing: '-0.02em' }}>
                AQS-Vision
              </div>
              <div style={{ fontSize: 11, color: 'var(--ash)' }}>AQS-Vision System</div>
            </div>
          </div>
        </div>

        {/* Navigation */}
        <nav style={{ flex: 1, overflow: 'auto', padding: '12px 12px' }}>
          {navSections.map((section) => {
            const visibleItems = section.items.filter((item) => canAccessSidebarPath(user, item.path));
            if (visibleItems.length === 0) return null;
            return (
              <div key={section.title} style={{ marginBottom: 20 }}>
                <div style={{
                  fontSize: 10, fontWeight: 600, textTransform: 'uppercase',
                  letterSpacing: '0.08em', color: 'var(--dust)', padding: '0 8px', marginBottom: 6,
                }}>
                  {section.title}
                </div>
                {visibleItems.map((item) => {
                  const isActive = location.pathname === item.path || location.pathname.startsWith(item.path + '/');
                  const Icon = item.icon;
                  return (
                    <Link
                      key={item.path}
                      to={item.path}
                      onClick={() => {
                        if (window.innerWidth <= 768 && sidebarOpen) toggleSidebar();
                      }}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 10,
                        padding: '9px 10px', borderRadius: 8, fontSize: 13,
                        color: isActive ? 'var(--copper-bronze)' : 'var(--slate)',
                        background: isActive ? 'rgba(105, 64, 60, 0.06)' : 'transparent',
                        fontWeight: isActive ? 600 : 400,
                        textDecoration: 'none',
                        transition: 'all 0.15s ease',
                      }}
                      onMouseEnter={(e) => {
                        if (!isActive) e.currentTarget.style.background = 'var(--silk)';
                      }}
                      onMouseLeave={(e) => {
                        if (!isActive) e.currentTarget.style.background = 'transparent';
                      }}
                    >
                      <Icon size={16} />
                      <span>{item.label}</span>
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </nav>

        {/* User Info */}
        <div style={{ padding: '16px', borderTop: '1px solid var(--silk)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{
              width: 34, height: 34, borderRadius: '50%',
              background: 'var(--linen)', display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontWeight: 600, fontSize: 13, color: 'var(--copper-bronze)',
            }}>
              {user?.fullName?.charAt(0) || 'U'}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--charcoal)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {user?.fullName}
              </div>
              <div
                style={{
                  fontSize: 10,
                  color: isDeveloper ? '#8A6326' : isSuperAdmin ? 'var(--copper-bronze)' : 'var(--ash)',
                  fontWeight: isDeveloper || isSuperAdmin ? 700 : 400,
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                }}
              >
                {getAuthorityLabel(user)}
              </div>
            </div>
            {isShopFloorOperator ? (
              <span
                title="Tap your RFID card again to end shift & stop camera"
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 4,
                  padding: '4px 8px', borderRadius: 6,
                  background: 'rgba(180, 118, 68, 0.1)',
                  color: 'var(--copper-bronze)',
                  fontSize: 10, fontWeight: 600, flexShrink: 0,
                }}
              >
                <Nfc size={12} /> RFID
              </span>
            ) : (
              <button
                onClick={handleLogout}
                style={{
                  background: 'none', border: 'none', cursor: 'pointer',
                  color: 'var(--ash)', padding: 4,
                }}
                title="Sign Out (does not stop shop-floor camera)"
              >
                <LogOut size={16} />
              </button>
            )}
          </div>
        </div>
        </div>
      </aside>

      {/* Main Content */}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {/* Header */}
        <header className="no-print" style={{
          height: 'var(--header-height)', minHeight: 'var(--header-height)',
          background: 'var(--bone-white)',
          borderBottom: '1px solid rgba(212, 204, 191, 0.3)',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '0 24px',
          gap: 12,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <button
              onClick={toggleSidebar}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ash)', padding: 4, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
              title={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
            >
              <Menu size={20} />
            </button>
            <h1 style={{ fontSize: 18, fontWeight: 500, letterSpacing: '-0.01em', color: 'var(--charcoal)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {currentPageTitle}
            </h1>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0 }}>
            {shiftToast && (
              <span style={{
                padding: '6px 12px', borderRadius: 8,
                background: 'rgba(30, 111, 78, 0.1)', border: '1px solid rgba(30, 111, 78, 0.25)',
                color: '#1E6F4E', fontSize: 12, fontWeight: 500,
              }}>
                {shiftToast}
              </span>
            )}
            {(isShopFloorOperator || isOnVisionStation) && (
              <button
                type="button"
                onClick={handleResetStation}
                disabled={resettingStation}
                className="btn btn-secondary"
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 6,
                  padding: '6px 12px', fontSize: 12, minHeight: 32,
                }}
                title="Reset camera & inspection cycle without ending active shift"
              >
                <RotateCcw size={13} />
                {resettingStation ? 'Resetting...' : 'Reset Camera'}
              </button>
            )}
            {isShopFloorOperator && (
              <span style={{
                display: 'inline-flex', alignItems: 'center', gap: 5,
                padding: '5px 10px', borderRadius: 8,
                background: 'rgba(180, 118, 68, 0.08)', border: '1px solid rgba(180, 118, 68, 0.2)',
                color: 'var(--copper-bronze)', fontSize: 11, fontWeight: 600,
              }}>
                <Nfc size={13} /> Tap RFID to End Shift
              </span>
            )}

            {/* Notification Bell */}
            <div ref={notifRef} style={{ position: 'relative' }}>
              <button 
                onClick={() => setNotifOpen(!isNotifOpen)}
                style={{
                  background: isNotifOpen ? 'rgba(105, 64, 60,0.08)' : 'none',
                  border: 'none', cursor: 'pointer',
                  color: isNotifOpen ? 'var(--copper-bronze)' : 'var(--ash)', 
                  position: 'relative', padding: 8, borderRadius: '50%',
                  transition: 'background 0.2s, color 0.2s'
                }}
              >
                <Bell size={20} />
                {unreadCount > 0 && (
                  <span style={{
                    position: 'absolute', top: 2, right: 2,
                    width: 16, height: 16, borderRadius: '50%',
                    background: 'var(--status-rejected)', color: 'white',
                    fontSize: 9, fontWeight: 700,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    border: '2px solid white'
                  }}>
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>

              {/* Notification Dropdown */}
              {isNotifOpen && (
                <div style={{
                  position: 'absolute', top: '100%', right: 0, marginTop: 8,
                  width: 360, background: 'white', borderRadius: 12,
                  boxShadow: '0 12px 40px rgba(48,49,47,0.12), 0 4px 16px rgba(105, 64, 60,0.08)',
                  border: '1px solid var(--silk)', zIndex: 100, overflow: 'hidden'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid var(--silk)', background: 'var(--bone-white)' }}>
                    <h3 style={{ fontSize: 14, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>Notifications</h3>
                    <div style={{ display: 'flex', gap: 12 }}>
                      {unreadCount > 0 && (
                        <button onClick={markAllAsRead} style={{ background: 'none', border: 'none', fontSize: 11, color: 'var(--copper-bronze)', cursor: 'pointer', fontWeight: 500, display: 'flex', alignItems: 'center', gap: 4 }}>
                          <CheckCheck size={14} /> Mark all read
                        </button>
                      )}
                      {notifications.length > 0 && (
                        <button onClick={clearAll} style={{ background: 'none', border: 'none', fontSize: 11, color: 'var(--ash)', cursor: 'pointer', fontWeight: 500 }}>
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                  
                  <div style={{ maxHeight: 400, overflowY: 'auto' }}>
                    {notifications.length === 0 ? (
                      <div style={{ padding: '40px 20px', textAlign: 'center', color: 'var(--ash)' }}>
                        <Bell size={24} style={{ margin: '0 auto 12px', opacity: 0.3 }} />
                        <p style={{ fontSize: 13 }}>No new notifications</p>
                      </div>
                    ) : (
                      notifications.map(notif => (
                        <div key={notif.id} onClick={() => markAsRead(notif.id)} style={{
                          padding: '16px 20px', borderBottom: '1px solid var(--silk)',
                          background: notif.isRead ? 'white' : 'rgba(105, 64, 60,0.03)',
                          cursor: 'pointer', transition: 'background 0.2s',
                          position: 'relative'
                        }}>
                          {!notif.isRead && <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 3, background: 'var(--copper-bronze)' }} />}
                          <div style={{ display: 'flex', gap: 12 }}>
                            <div style={{ 
                              width: 32, height: 32, borderRadius: 8, flexShrink: 0,
                              background: notif.type === 'error' ? 'var(--status-rejected-bg)' : notif.type === 'success' ? 'var(--status-completed-bg)' : 'rgba(105, 64, 60,0.08)',
                              color: notif.type === 'error' ? 'var(--status-rejected)' : notif.type === 'success' ? 'var(--status-completed)' : 'var(--copper-bronze)',
                              display: 'flex', alignItems: 'center', justifyContent: 'center'
                            }}>
                              {notif.type === 'error' ? <AlertTriangle size={16} /> : notif.type === 'success' ? <CheckCircle size={16} /> : <FileText size={16} />}
                            </div>
                            <div style={{ flex: 1 }}>
                              <h4 style={{ margin: 0, fontSize: 13, fontWeight: 600, color: notif.isRead ? 'var(--slate)' : 'var(--charcoal)', display: 'flex', justifyContent: 'space-between' }}>
                                {notif.title}
                                <span style={{ fontSize: 10, color: 'var(--ash)', fontWeight: 400 }}>
                                  {new Date(notif.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                </span>
                              </h4>
                              <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--ash)', lineHeight: 1.4 }}>{notif.message}</p>
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Role / Authority Badge */}
            <span
              className="badge"
              style={{
                background: isDeveloper
                  ? '#1C1A18'
                  : isSuperAdmin
                  ? 'rgba(105, 64, 60, 0.14)'
                  : 'rgba(105, 64, 60, 0.08)',
                color: isDeveloper ? '#E5C07B' : 'var(--copper-bronze)',
                border: isDeveloper ? '1px solid rgba(229, 192, 123, 0.45)' : 'none',
                fontSize: 10,
                letterSpacing: '0.06em',
              }}
            >
              {getAuthorityLabel(user)}
            </span>
          </div>
        </header>

        {/* Page Content */}
        <main style={{
          flex: 1, overflow: 'auto', padding: 24,
        }}>
          {liveNcBanner && (
            <div
              style={{
                marginBottom: 16,
                padding: '12px 16px',
                borderRadius: 10,
                background: '#8B3A3A',
                color: '#FFFFFF',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 12,
                boxShadow: '0 6px 20px rgba(139, 58, 58, 0.28)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, flex: 1 }}>
                <AlertTriangle size={20} style={{ flexShrink: 0 }} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, wordBreak: 'break-word' }}>
                    LIVE LINE-STOP NC: {liveNcBanner.ncCode || 'NC LOCK'} — {liveNcBanner.missingOperation || 'Missing Operation'}
                  </div>
                  <div className="font-mono" style={{ fontSize: 11, opacity: 0.92, marginTop: 2, wordBreak: 'break-word' }}>
                    Part: {liveNcBanner.dataMatrix || '—'} · Operator: {liveNcBanner.operatorName || 'Unassigned'}
                    {liveNcBanner.shiftName ? ` · ${liveNcBanner.shiftName}` : ''}
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Link
                  to="/pqc/vision-results"
                  onClick={() => setLiveNcBanner(null)}
                  style={{
                    background: '#FFFFFF',
                    color: '#8B3A3A',
                    padding: '6px 12px',
                    borderRadius: 6,
                    fontSize: 12,
                    fontWeight: 700,
                    textDecoration: 'none',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Open NC Details
                </Link>
                <button
                  type="button"
                  onClick={() => setLiveNcBanner(null)}
                  style={{ background: 'none', border: 'none', color: '#FFFFFF', cursor: 'pointer', padding: 4 }}
                  title="Dismiss"
                >
                  <X size={16} />
                </button>
              </div>
            </div>
          )}
          <Outlet />
        </main>
      </div>
    </div>
  );
}
