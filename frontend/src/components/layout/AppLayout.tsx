import { useState, useRef, useEffect } from 'react';
import { Outlet, Link, useLocation } from 'react-router-dom';
import { useAuthStore } from '@/store/authStore';
import { useUiStore } from '@/store/uiStore';
import { useNotificationStore } from '@/store/notificationStore';
import { useWebSocket } from '@/websocket/useWebSocket';
import {
  LayoutDashboard, ClipboardList, Wrench, Package, AlertTriangle,
  BarChart3, Database, FileText, Settings, Bell, Menu, LogOut,
  ChevronRight, Users, Shield, Gauge, CheckCircle, CheckCheck, X, ScanBarcode, Target, Cpu, LayoutGrid
} from 'lucide-react';

const navSections = [
  {
    title: 'Overview',
    items: [
      { label: 'Dashboard', path: '/dashboard', icon: LayoutDashboard, roles: ['ADMIN', 'SUPERVISOR', 'QUALITY_INSPECTOR', 'VIEWER'] },
    ],
  },
  {
    title: 'Work Floor',
    items: [
      { label: 'My Tasks', path: '/my-tasks', icon: ClipboardList, roles: ['WORKER'] },
      { label: 'Calibration Tasks', path: '/calibration-tasks', icon: ClipboardList, roles: ['WORKER'], condition: (u: any) => u?.isCalibrationWorker },
      { label: 'Completed Work', path: '/completed-tasks', icon: CheckCircle, roles: ['WORKER'] },
      { label: 'Assign Operations', path: '/assign-operations', icon: Users, roles: ['SUPERVISOR', 'ADMIN'] },
    ],
  },
  {
    title: 'Work Orders',
    items: [
      { label: 'Work Orders', path: '/purchase-orders', icon: Package, roles: ['ADMIN', 'SUPERVISOR', 'QUALITY_INSPECTOR'] },
      { label: 'Job Cards', path: '/job-cards', icon: Gauge, roles: ['ADMIN', 'SUPERVISOR', 'QUALITY_INSPECTOR'] },
    ],
  },
  {
    title: 'Quality',
    items: [
      { label: 'NC Records', path: '/nc-records', icon: AlertTriangle, roles: ['ADMIN', 'SUPERVISOR', 'QUALITY_INSPECTOR'] },
      { label: 'Auto-Vision Inspect', path: '/pqc/auto-vision-inspection', icon: ScanBarcode, roles: ['ADMIN', 'QUALITY_INSPECTOR', 'SUPERVISOR'] },
      { label: '24/7 Quad Monitor', path: '/pqc/vision-floor', icon: LayoutGrid, roles: ['ADMIN', 'QUALITY_INSPECTOR', 'SUPERVISOR', 'VIEWER'] },
      { label: 'AI Model Studio', path: '/pqc/vision-studio', icon: Cpu, roles: ['ADMIN', 'QUALITY_INSPECTOR'] },
      { label: 'Vision Results & NC', path: '/pqc/vision-results', icon: Target, roles: ['ADMIN', 'QUALITY_INSPECTOR', 'SUPERVISOR'] },
      { label: 'Report Approvals', path: '/approvals', icon: CheckCheck, roles: ['ADMIN'] },
    ],
  },
  {
    title: 'Intelligence',
    items: [
      { label: 'Vision Intelligence', path: '/pqc/vision-intelligence', icon: BarChart3, roles: ['ADMIN', 'SUPERVISOR', 'QUALITY_INSPECTOR', 'VIEWER'] },
      { label: 'Analytics', path: '/analytics', icon: BarChart3, roles: ['ADMIN', 'SUPERVISOR'] },
      { label: 'Operations Tracking', path: '/operations-tracking', icon: Wrench, roles: ['ADMIN', 'SUPERVISOR', 'QUALITY_INSPECTOR'] },
      { label: 'Reports', path: '/reports', icon: FileText, roles: ['ADMIN', 'SUPERVISOR', 'QUALITY_INSPECTOR'] },
    ],
  },
  {
    title: 'System',
    items: [
      { label: 'Users', path: '/settings/users', icon: Settings, roles: ['ADMIN'] },
      { label: 'Settings', path: '/settings', icon: Settings, roles: ['ADMIN'] },
    ],
  },
];

export default function AppLayout() {
  const user = useAuthStore((s) => s.user);
  const clearAuth = useAuthStore((s) => s.clearAuth);
  const { sidebarOpen, toggleSidebar, currentPageTitle } = useUiStore();
  const notifications = useNotificationStore((s) => s.notifications);
  const markAsRead = useNotificationStore((s) => s.markAsRead);
  const markAllAsRead = useNotificationStore((s) => s.markAllAsRead);
  const clearAll = useNotificationStore((s) => s.clearAll);

  const [isNotifOpen, setNotifOpen] = useState(false);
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

  const handleLogout = () => {
    clearAuth();
    window.location.href = '/login';
  };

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
          background: 'var(--warm-white)',
          height: '100vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          transition: 'all 0.3s ease',
          borderRight: sidebarOpen ? '1px solid var(--silk)' : 'none',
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
            const visibleItems = section.items.filter((item) => {
              const roleMatch = item.roles.includes(userRole);
              const conditionMatch = item.condition ? item.condition(user) : true;
              return roleMatch && conditionMatch;
            });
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
                        background: isActive ? 'rgba(139, 105, 20, 0.06)' : 'transparent',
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
              <div style={{ fontSize: 10, color: 'var(--ash)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                {user?.role?.replace('_', ' ')}
              </div>
            </div>
            <button
              onClick={handleLogout}
              style={{
                background: 'none', border: 'none', cursor: 'pointer',
                color: 'var(--ash)', padding: 4,
              }}
              title="Logout"
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {/* Header */}
        <header className="no-print" style={{
          height: 'var(--header-height)', minHeight: 'var(--header-height)',
          background: 'var(--bone-white)',
          borderBottom: '1px solid rgba(212, 204, 191, 0.3)',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '0 24px',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <button
              onClick={toggleSidebar}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ash)', padding: 4 }}
            >
              <Menu size={20} />
            </button>
            <h1 style={{ fontSize: 18, fontWeight: 500, letterSpacing: '-0.01em', color: 'var(--charcoal)' }}>
              {currentPageTitle}
            </h1>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>

            {/* Notification Bell */}
            <div ref={notifRef} style={{ position: 'relative' }}>
              <button 
                onClick={() => setNotifOpen(!isNotifOpen)}
                style={{
                  background: isNotifOpen ? 'rgba(139,105,20,0.08)' : 'none',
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
                  boxShadow: '0 12px 40px rgba(48,49,47,0.12), 0 4px 16px rgba(139,105,20,0.08)',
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
                          background: notif.isRead ? 'white' : 'rgba(139,105,20,0.03)',
                          cursor: 'pointer', transition: 'background 0.2s',
                          position: 'relative'
                        }}>
                          {!notif.isRead && <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 3, background: 'var(--copper-bronze)' }} />}
                          <div style={{ display: 'flex', gap: 12 }}>
                            <div style={{ 
                              width: 32, height: 32, borderRadius: 8, flexShrink: 0,
                              background: notif.type === 'error' ? 'var(--status-rejected-bg)' : notif.type === 'success' ? 'var(--status-completed-bg)' : 'rgba(139,105,20,0.08)',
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

            {/* Role Badge */}
            <span className="badge" style={{
              background: 'rgba(139, 105, 20, 0.08)',
              color: 'var(--copper-bronze)',
              fontSize: 10,
            }}>
              {user?.role?.replace('_', ' ')}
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
