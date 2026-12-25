import { Navigate, Outlet } from 'react-router-dom';
import { useAuthStore } from '@/store/authStore';
import { canAccessSidebarPath, isSuperAdminUser } from '@/lib/sidebarPermissions';
import { Lock, ShieldAlert } from 'lucide-react';

export function ProtectedRoute() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  return <Outlet />;
}

export function RoleGate({ roles, children }: { roles: string[]; children: React.ReactNode }) {
  const user = useAuthStore((s) => s.user);
  if (!user || !roles.includes(user.role)) {
    return (
      <div style={{ textAlign: 'center', padding: '80px 0', color: 'var(--ash)' }}>
        <h2 style={{ fontSize: 20, fontWeight: 500, color: 'var(--charcoal)', marginBottom: 8 }}>Access Denied</h2>
        <p style={{ fontSize: 14 }}>You don't have permission to view this page.</p>
      </div>
    );
  }
  return <>{children}</>;
}

export function SuperAdminGate({ children }: { children: React.ReactNode }) {
  const user = useAuthStore((s) => s.user);
  if (!isSuperAdminUser(user)) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: '80px 20px' }}>
        <div
          className="card"
          style={{
            maxWidth: 460,
            width: '100%',
            padding: 36,
            textAlign: 'center',
            border: '1px solid var(--silk)',
          }}
        >
          <div
            style={{
              width: 52,
              height: 52,
              borderRadius: 12,
              margin: '0 auto 16px',
              background: 'rgba(105, 64, 60, 0.10)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--copper-bronze)',
            }}
          >
            <ShieldAlert size={24} />
          </div>
          <h2 style={{ fontSize: 19, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 8 }}>
            Developer / Super-Admin Access Required
          </h2>
          <p style={{ fontSize: 13.5, color: 'var(--slate)', lineHeight: 1.55, margin: 0 }}>
            <strong>AI Model Studio (/pqc/vision-studio)</strong> is restricted exclusively to authorized AQS-Vision
            Developer &amp; Super-Admin accounts.
          </p>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}

export function SidebarAccessGate({ path, children }: { path: string; children: React.ReactNode }) {
  const user = useAuthStore((s) => s.user);
  if (!canAccessSidebarPath(user, path)) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: '80px 20px' }}>
        <div
          className="card"
          style={{
            maxWidth: 440,
            width: '100%',
            padding: 36,
            textAlign: 'center',
            border: '1px solid var(--silk)',
          }}
        >
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: 12,
              margin: '0 auto 14px',
              background: 'rgba(105, 64, 60, 0.10)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--copper-bronze)',
            }}
          >
            <Lock size={22} />
          </div>
          <h2 style={{ fontSize: 18, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 8 }}>
            Module Not Enabled
          </h2>
          <p style={{ fontSize: 13.5, color: 'var(--slate)', lineHeight: 1.55, margin: 0 }}>
            Your account does not have sidebar authority for this section. Ask an Administrator to enable it in{' '}
            <strong>Users</strong>.
          </p>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}
