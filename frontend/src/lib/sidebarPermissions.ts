import type { UserRole } from '@/types/domain.types';

export const DEVELOPER_USERNAMES = ['prajwal'] as const;
export const SUPER_ADMIN_USERNAMES = ['prajwal', 'harish_natu'] as const;
export const VISION_STUDIO_PATH = '/pqc/vision-studio';

export interface SidebarModuleDef {
  path: string;
  label: string;
  section: 'Quality' | 'Intelligence' | 'System';
  description: string;
  defaultRoles: UserRole[];
  superAdminOnly?: boolean;
}

export const SIDEBAR_MODULES: SidebarModuleDef[] = [
  {
    path: '/pqc/auto-vision-inspection',
    label: 'Auto-Vision Inspect',
    section: 'Quality',
    description: 'Live inspection station & camera controls',
    defaultRoles: ['ADMIN', 'QUALITY_INSPECTOR', 'SUPERVISOR', 'WORKER'],
  },
  {
    path: '/pqc/vision-floor',
    label: '24/7 Quad Monitor',
    section: 'Quality',
    description: 'Shop-floor 4-camera monitor & NC clearance',
    defaultRoles: ['ADMIN', 'QUALITY_INSPECTOR', 'SUPERVISOR', 'VIEWER', 'WORKER'],
  },
  {
    path: '/pqc/dispatch-verify',
    label: 'Dispatch Verify',
    section: 'Quality',
    description: 'Pre-dispatch 2D matrix scan gate (Green cleared / Red rejected / Amber unscanned)',
    defaultRoles: ['ADMIN', 'QUALITY_INSPECTOR', 'SUPERVISOR', 'VIEWER', 'WORKER'],
  },
  {
    path: VISION_STUDIO_PATH,
    label: 'AI Model Studio',
    section: 'Quality',
    description: 'Dataset capture, GPU training & model tuning (Super-Admins only)',
    defaultRoles: ['ADMIN'],
    superAdminOnly: true,
  },
  {
    path: '/pqc/vision-results',
    label: 'Vision Results',
    section: 'Quality',
    description: 'Inspection logs, NC escalations & repeat-NC audit',
    defaultRoles: ['ADMIN', 'QUALITY_INSPECTOR', 'SUPERVISOR'],
  },
  {
    path: '/nc-records',
    label: 'NC Records',
    section: 'Quality',
    description: 'Non-conformance history & dispositions',
    defaultRoles: ['ADMIN', 'SUPERVISOR', 'QUALITY_INSPECTOR'],
  },
  {
    path: '/pqc/vision-intelligence',
    label: 'Vision Intelligence',
    section: 'Intelligence',
    description: 'Yield KPIs, shift analytics & live telemetry',
    defaultRoles: ['ADMIN', 'SUPERVISOR', 'QUALITY_INSPECTOR', 'VIEWER'],
  },
  {
    path: '/pqc/vision-archive',
    label: 'Archive & Backups',
    section: 'System',
    description: 'Cold archive search, backups & data restore',
    defaultRoles: ['ADMIN', 'SUPERVISOR'],
  },
  {
    path: '/pqc/iot-devices',
    label: 'IoT Devices',
    section: 'System',
    description: 'ESP32 alarm announcer & automated NC audio alerts',
    defaultRoles: ['ADMIN', 'SUPERVISOR'],
  },
  {
    path: '/settings/users',
    label: 'Users',
    section: 'System',
    description: 'Manage personnel, RFID badges, emails & permissions',
    defaultRoles: ['ADMIN'],
  },
  {
    path: '/settings',
    label: 'Settings',
    section: 'System',
    description: 'Shifts, SMTP email alerts, backup folder & QMS headers',
    defaultRoles: ['ADMIN'],
  },
];

/** Modules that an Admin can toggle individually per employee (excludes Super-Admin-only AI Model Studio). */
export const ASSIGNABLE_SIDEBAR_MODULES = SIDEBAR_MODULES.filter((m) => !m.superAdminOnly);

export interface AccessUserLike {
  username?: string | null;
  role?: string | null;
  isDeveloper?: boolean | null;
  developer?: boolean | null;
  effectiveDeveloper?: boolean | null;
  authorityTier?: string | null;
  isSuperAdmin?: boolean | null;
  superAdmin?: boolean | null;
  effectiveSuperAdmin?: boolean | null;
  allowedSidebarPaths?: string[] | string | null;
  allowedSidebarPathList?: string[] | null;
}

export function isDeveloperUser(user?: AccessUserLike | null): boolean {
  if (!user) return false;
  if (
    user.isDeveloper ||
    user.developer ||
    user.effectiveDeveloper ||
    user.authorityTier === 'DEVELOPER'
  ) {
    return true;
  }
  const uname = (user.username || '').trim().toLowerCase();
  return (DEVELOPER_USERNAMES as readonly string[]).includes(uname);
}

export function isSuperAdminUser(user?: AccessUserLike | null): boolean {
  if (!user) return false;
  if (isDeveloperUser(user)) return true;
  if (
    user.isSuperAdmin ||
    user.superAdmin ||
    user.effectiveSuperAdmin ||
    user.authorityTier === 'SUPER_ADMIN'
  ) {
    return true;
  }
  const uname = (user.username || '').trim().toLowerCase();
  return (SUPER_ADMIN_USERNAMES as readonly string[]).includes(uname);
}

export function getAuthorityLabel(user?: AccessUserLike | null): string {
  if (!user) return '';
  if (isDeveloperUser(user)) return 'DEVELOPER';
  if (isSuperAdminUser(user)) return 'SUPER ADMIN';
  return (user.role || 'VIEWER').replace('_', ' ');
}

export function parseAllowedSidebarPaths(user?: AccessUserLike | null): string[] | null {
  if (!user) return null;
  if (Array.isArray(user.allowedSidebarPaths)) return user.allowedSidebarPaths;
  if (Array.isArray(user.allowedSidebarPathList)) return user.allowedSidebarPathList;
  if (typeof user.allowedSidebarPaths === 'string') {
    const trimmed = user.allowedSidebarPaths.trim();
    if (!trimmed) return [];
    return trimmed
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return null;
}

export function getDefaultPathsForRole(role?: string | null): string[] {
  const r = (role || 'VIEWER') as UserRole;
  return ASSIGNABLE_SIDEBAR_MODULES.filter((m) => m.defaultRoles.includes(r)).map((m) => m.path);
}

export function canAccessSidebarPath(user: AccessUserLike | null | undefined, path: string): boolean {
  if (!user) return false;
  // Strictly lock /pqc/vision-studio to Super-Admins (prajwal & harish_natu) only
  if (path === VISION_STUDIO_PATH) {
    return isSuperAdminUser(user);
  }
  // Super-Admins always have full access to every section
  if (isSuperAdminUser(user)) {
    return true;
  }
  const customPaths = parseAllowedSidebarPaths(user);
  if (customPaths !== null) {
    return customPaths.includes(path);
  }
  const mod = SIDEBAR_MODULES.find((m) => m.path === path);
  if (!mod) return true;
  return mod.defaultRoles.includes((user.role || 'VIEWER') as UserRole);
}

export function getDefaultLandingPath(user?: AccessUserLike | null): string {
  if (!user) return '/login';
  const role = user.role || 'VIEWER';
  const preferredOrder =
    role === 'WORKER' || role === 'QUALITY_INSPECTOR'
      ? ['/pqc/vision-floor', '/pqc/auto-vision-inspection', '/pqc/vision-intelligence', '/pqc/vision-results']
      : ['/pqc/vision-intelligence', '/pqc/vision-results', '/pqc/vision-floor', '/pqc/auto-vision-inspection', '/settings/users', '/settings'];

  for (const p of preferredOrder) {
    if (canAccessSidebarPath(user, p)) return p;
  }
  for (const mod of ASSIGNABLE_SIDEBAR_MODULES) {
    if (canAccessSidebarPath(user, mod.path)) return mod.path;
  }
  return '/pqc/vision-floor';
}
