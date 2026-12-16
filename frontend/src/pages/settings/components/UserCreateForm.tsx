import { useState, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { createUserApi } from '@/api/users.api';
import { useNotificationStore } from '@/store/notificationStore';
import {
  ASSIGNABLE_SIDEBAR_MODULES,
  getDefaultPathsForRole,
  SUPER_ADMIN_USERNAMES,
} from '@/lib/sidebarPermissions';
import { Eye, EyeOff, Shield, Lock, LayoutList } from 'lucide-react';

const userSchema = z.object({
  fullName: z.string().min(1, 'Full name is required'),
  username: z.string().min(3, 'Username must be at least 3 characters'),
  email: z
    .string()
    .trim()
    .refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v), 'Enter a valid email address'),
  phone: z
    .string()
    .trim()
    .refine((v) => !v || /^\d{10}$/.test(v), 'Phone must be 10 digits'),
  department: z.string().optional(),
  employeeCode: z.string().optional(),
  nfcUid: z.string().optional(),
  authorityPin: z.string().optional(),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  role: z.enum(['ADMIN', 'SUPERVISOR', 'WORKER', 'QUALITY_INSPECTOR', 'VIEWER'] as const),
  canManageUsers: z.boolean(),
  isCalibrationWorker: z.boolean(),
});

type UserForm = z.infer<typeof userSchema>;

interface Props {
  onSuccess: () => void;
  onCancel: () => void;
}

export default function UserCreateForm({ onSuccess, onCancel }: Props) {
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [useDefaultSidebar, setUseDefaultSidebar] = useState(true);
  const [selectedPaths, setSelectedPaths] = useState<string[]>(getDefaultPathsForRole('WORKER'));
  const addNotification = useNotificationStore((s) => s.addNotification);

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors },
  } = useForm<UserForm>({
    resolver: zodResolver(userSchema),
    defaultValues: {
      email: '',
      phone: '',
      department: '',
      employeeCode: '',
      nfcUid: '',
      authorityPin: '',
      role: 'WORKER',
      canManageUsers: false,
      isCalibrationWorker: false,
    },
  });

  const selectedRole = watch('role');
  const typedUsername = (watch('username') || '').trim().toLowerCase();
  const isSuperAdminUsername = (SUPER_ADMIN_USERNAMES as readonly string[]).includes(typedUsername);

  useEffect(() => {
    if (useDefaultSidebar) {
      setSelectedPaths(getDefaultPathsForRole(selectedRole));
    }
  }, [selectedRole, useDefaultSidebar]);

  const togglePath = (path: string) => {
    setSelectedPaths((prev) =>
      prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]
    );
  };

  const onSubmit = async (data: UserForm) => {
    setLoading(true);
    try {
      await createUserApi({
        ...data,
        email: data.email?.trim() || undefined,
        phone: data.phone?.trim() || undefined,
        department: data.department?.trim() || undefined,
        employeeCode: data.employeeCode?.trim() || undefined,
        nfcUid: data.nfcUid?.trim() || undefined,
        authorityPin: data.authorityPin?.trim() || undefined,
        useDefaultSidebar: isSuperAdminUsername ? true : useDefaultSidebar,
        allowedSidebarPaths: isSuperAdminUsername || useDefaultSidebar ? undefined : selectedPaths,
      });
      addNotification('Success', 'User created successfully', 'success');
      onSuccess();
    } catch (error: any) {
      addNotification('Error', error.response?.data?.message || error.response?.data?.error || 'Failed to create user', 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        background: 'white',
        padding: 24,
        borderRadius: 12,
        boxShadow: 'var(--shadow-card)',
        border: '1px solid var(--silk)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20 }}>
        <div
          style={{
            padding: 8,
            background: 'rgba(105, 64, 60, 0.10)',
            borderRadius: 8,
            display: 'flex',
          }}
        >
          <Shield size={20} color="var(--copper-bronze)" />
        </div>
        <div>
          <h3 style={{ margin: 0, color: 'var(--charcoal)', fontSize: 18, fontWeight: 600 }}>
            Add New User
          </h3>
          <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--ash)' }}>
            Configure profile, email for NC alerts, RFID badge, and individual sidebar permissions.
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit(onSubmit)}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 14 }}>
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: 'var(--slate)', marginBottom: 6 }}>
              Full Name *
            </label>
            <input {...register('fullName')} className="input" placeholder="e.g. Harish Natu" />
            {errors.fullName && (
              <span style={{ fontSize: 11, color: 'var(--status-rejected)' }}>{errors.fullName.message}</span>
            )}
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: 'var(--slate)', marginBottom: 6 }}>
              Username *
            </label>
            <input {...register('username')} className="input input-mono" placeholder="e.g. harish_natu" />
            {errors.username && (
              <span style={{ fontSize: 11, color: 'var(--status-rejected)' }}>{errors.username.message}</span>
            )}
            {isSuperAdminUsername && (
              <div
                style={{
                  marginTop: 5,
                  fontSize: 11,
                  fontWeight: 600,
                  color: 'var(--copper-bronze)',
                }}
              >
                Recognized Super-Admin account (Full access + AI Model Studio)
              </div>
            )}
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: 'var(--slate)', marginBottom: 6 }}>
              Email Address (Used for NC Escalation Alerts)
            </label>
            <input
              {...register('email')}
              type="email"
              className="input"
              placeholder="e.g. quality.head@company.com"
            />
            {errors.email && (
              <span style={{ fontSize: 11, color: 'var(--status-rejected)' }}>{errors.email.message}</span>
            )}
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: 'var(--slate)', marginBottom: 6 }}>
              Phone (10-digit)
            </label>
            <input
              {...register('phone')}
              className="input input-mono"
              placeholder="9876543210"
              maxLength={10}
            />
            {errors.phone && (
              <span style={{ fontSize: 11, color: 'var(--status-rejected)' }}>{errors.phone.message}</span>
            )}
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: 'var(--slate)', marginBottom: 6 }}>
              Role *
            </label>
            <select {...register('role')} className="input" disabled={isSuperAdminUsername}>
              <option value="WORKER">Shop-Floor Operator (Worker)</option>
              <option value="QUALITY_INSPECTOR">Quality Inspector</option>
              <option value="SUPERVISOR">Supervisor</option>
              <option value="ADMIN">Administrator</option>
              <option value="VIEWER">Viewer</option>
            </select>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: 'var(--slate)', marginBottom: 6 }}>
              Department
            </label>
            <input {...register('department')} className="input" placeholder="e.g. Quality Assurance" />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: 'var(--slate)', marginBottom: 6 }}>
              Employee Code
            </label>
            <input {...register('employeeCode')} className="input input-mono" placeholder="e.g. EMP-014" />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: 'var(--slate)', marginBottom: 6 }}>
              RFID / NFC Badge UID
            </label>
            <input {...register('nfcUid')} className="input input-mono" placeholder="Tap RFID card or enter UID" />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: 'var(--slate)', marginBottom: 6 }}>
              Password *
            </label>
            <div style={{ position: 'relative' }}>
              <input
                {...register('password')}
                type={showPassword ? 'text' : 'password'}
                className="input"
                placeholder="Secure password (min 6 chars)"
                style={{ paddingRight: 40 }}
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                style={{
                  position: 'absolute',
                  right: 12,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  display: 'flex',
                }}
              >
                {showPassword ? <EyeOff size={16} color="var(--ash)" /> : <Eye size={16} color="var(--ash)" />}
              </button>
            </div>
            {errors.password && (
              <span style={{ fontSize: 11, color: 'var(--status-rejected)' }}>{errors.password.message}</span>
            )}
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: 'var(--slate)', marginBottom: 6 }}>
              Higher Authority NC PIN (Optional, hashed)
            </label>
            <input
              {...register('authorityPin')}
              type="password"
              className="input input-mono"
              placeholder="e.g. 4-6 digit NC unlock PIN"
            />
          </div>
        </div>

        {/* Role Flags */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 16 }}>
          {selectedRole === 'SUPERVISOR' && !isSuperAdminUsername && (
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                background: 'var(--warm-white)',
                padding: '9px 12px',
                borderRadius: 8,
                border: '1px solid var(--silk)',
                fontSize: 12.5,
                color: 'var(--charcoal)',
                cursor: 'pointer',
              }}
            >
              <input type="checkbox" {...register('canManageUsers')} style={{ width: 15, height: 15 }} />
              Allow this Supervisor to manage users
            </label>
          )}
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              background: 'var(--warm-white)',
              padding: '9px 12px',
              borderRadius: 8,
              border: '1px solid var(--silk)',
              fontSize: 12.5,
              color: 'var(--charcoal)',
              cursor: 'pointer',
            }}
          >
            <input type="checkbox" {...register('isCalibrationWorker')} style={{ width: 15, height: 15 }} />
            Assign Calibration Profession
          </label>
        </div>

        {/* Per-Employee Sidebar Authority Selector */}
        <div
          style={{
            marginTop: 18,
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
              gap: 10,
              marginBottom: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <LayoutList size={15} color="var(--copper-bronze)" />
              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--charcoal)' }}>
                Sidebar Menu Access Authority
              </span>
            </div>

            {!isSuperAdminUsername && (
              <div style={{ display: 'inline-flex', gap: 6 }}>
                <button
                  type="button"
                  onClick={() => {
                    setUseDefaultSidebar(true);
                    setSelectedPaths(getDefaultPathsForRole(selectedRole));
                  }}
                  className={useDefaultSidebar ? 'btn btn-primary' : 'btn btn-secondary'}
                  style={{ minHeight: 28, padding: '0 10px', fontSize: 11 }}
                >
                  Role Default
                </button>
                <button
                  type="button"
                  onClick={() => setUseDefaultSidebar(false)}
                  className={!useDefaultSidebar ? 'btn btn-primary' : 'btn btn-secondary'}
                  style={{ minHeight: 28, padding: '0 10px', fontSize: 11 }}
                >
                  Custom Per-Employee
                </button>
              </div>
            )}
          </div>

          {isSuperAdminUsername ? (
            <div style={{ fontSize: 12, color: 'var(--copper-bronze)', fontWeight: 500 }}>
              Super-Admin accounts automatically receive full access to every sidebar module including{' '}
              <strong>AI Model Studio (/pqc/vision-studio)</strong>.
            </div>
          ) : (
            <>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                  gap: 8,
                  opacity: useDefaultSidebar ? 0.72 : 1,
                }}
              >
                {ASSIGNABLE_SIDEBAR_MODULES.map((mod) => {
                  const checked = selectedPaths.includes(mod.path);
                  return (
                    <label
                      key={mod.path}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 8,
                        padding: '8px 10px',
                        borderRadius: 8,
                        background: checked ? 'rgba(105, 64, 60, 0.06)' : '#fff',
                        border: `1px solid ${checked ? 'rgba(105, 64, 60, 0.35)' : 'var(--silk)'}`,
                        cursor: useDefaultSidebar ? 'default' : 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={useDefaultSidebar}
                        onChange={() => togglePath(mod.path)}
                        style={{ marginTop: 2, accentColor: 'var(--copper-bronze)' }}
                      />
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--charcoal)' }}>{mod.label}</div>
                        <div style={{ fontSize: 10.5, color: 'var(--ash)' }}>{mod.section}</div>
                      </div>
                    </label>
                  );
                })}
              </div>
              <div
                style={{
                  marginTop: 10,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 11,
                  color: 'var(--ash)',
                }}
              >
                <Lock size={12} />
                <span>
                  <strong>AI Model Studio (/pqc/vision-studio)</strong> is permanently locked to Super-Admins (
                  <code>prajwal</code> &amp; <code>harish_natu</code>) only.
                </span>
              </div>
            </>
          )}
        </div>

        <div style={{ display: 'flex', gap: 12, marginTop: 20, justifyContent: 'flex-end' }}>
          <button type="button" onClick={onCancel} className="btn btn-secondary">
            Cancel
          </button>
          <button type="submit" disabled={loading} className="btn btn-primary">
            {loading ? 'Creating...' : 'Create User'}
          </button>
        </div>
      </form>
    </div>
  );
}
