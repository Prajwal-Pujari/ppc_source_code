import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { loginApi, badgeLoginApi } from '@/api/auth.api';
import { useAuthStore } from '@/store/authStore';
import { Shield, Eye, EyeOff, Nfc } from 'lucide-react';

const loginSchema = z.object({
  username: z.string().min(1, 'Username is required'),
  password: z.string().min(1, 'Password is required'),
});

type LoginForm = z.infer<typeof loginSchema>;

export default function LoginPage() {
  const navigate = useNavigate();
  const setAuth = useAuthStore((s) => s.setAuth);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [badgeUid, setBadgeUid] = useState('');
  const [badgeLoading, setBadgeLoading] = useState(false);

  const handleBadgeLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const uid = badgeUid.trim();
    if (!uid) return;
    setBadgeLoading(true);
    setError('');
    try {
      const res = await badgeLoginApi(uid, 'STATION-1');
      if (res.success && res.data) {
        const u = res.data.user;
        setAuth(
          {
            id: u.id,
            username: u.username,
            fullName: u.fullName,
            role: u.role,
            employeeCode: u.employeeCode,
            factoryId: u.factoryId,
            isCalibrationWorker: u.calibrationWorker || u.isCalibrationWorker || false,
          },
          res.data.accessToken,
          res.data.refreshToken
        );
        // Shop-floor operators & quality inspectors open directly into the 24/7 Quad Camera Display
        const isShopFloor = u.role === 'WORKER' || u.role === 'QUALITY_INSPECTOR';
        navigate(isShopFloor ? '/pqc/vision-floor' : '/pqc/vision-intelligence');
      }
    } catch (err: any) {
      setError(err.response?.data?.message || err.response?.data?.error || 'Unrecognized RFID / NFC card. Register it in Users first.');
      setBadgeUid('');
    } finally {
      setBadgeLoading(false);
    }
  };

  const { register, handleSubmit, formState: { errors } } = useForm<LoginForm>({
    resolver: zodResolver(loginSchema),
  });

  const onSubmit = async (data: LoginForm) => {
    setLoading(true);
    setError('');
    try {
      const res = await loginApi(data.username, data.password);
      if (res.success && res.data) {
        setAuth(
          {
            id: res.data.user.id,
            username: res.data.user.username,
            fullName: res.data.user.fullName,
            role: res.data.user.role,
            employeeCode: res.data.user.employeeCode,
            factoryId: res.data.user.factoryId,
            isCalibrationWorker: res.data.user.calibrationWorker || res.data.user.isCalibrationWorker || false,
          },
          res.data.accessToken,
          res.data.refreshToken
        );
        navigate(res.data.user.role === 'WORKER' ? '/pqc/auto-vision-inspection' : '/pqc/vision-intelligence');
      }
    } catch (err: any) {
      setError(err.response?.data?.message || 'Login failed. Please check credentials.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{
      minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'var(--bone-white)',
    }}>
      <div style={{
        width: 420, padding: 48,
        background: 'var(--warm-white)', borderRadius: 16,
        boxShadow: 'var(--shadow-ambient)',
      }}>
        {/* Logo */}
        <div style={{ textAlign: 'center', marginBottom: 40 }}>
          <div style={{
            width: 56, height: 56, borderRadius: 14, margin: '0 auto 16px',
            background: 'linear-gradient(135deg, var(--copper-bronze), var(--copper-dark))',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            <Shield size={28} color="white" />
          </div>
          <h1 style={{ fontSize: 22, fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--charcoal)' }}>
            AQS-Vision System
          </h1>
          <p style={{ fontSize: 13, color: 'var(--ash)', marginTop: 4 }}>
            Industrial AI Optical Inspection
          </p>
        </div>

        {/* Quick 1-Tap RFID / NFC Shift Login */}
        <form onSubmit={handleBadgeLogin} style={{ marginBottom: 20 }}>
          <div
            style={{
              padding: 14,
              borderRadius: 10,
              background: 'var(--bone-white)',
              border: '1px solid var(--silk)',
            }}
          >
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 11,
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                color: 'var(--copper-bronze)',
                marginBottom: 8,
              }}
            >
              <Nfc size={14} /> Tap RFID / NFC Card to Start Shift
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                autoFocus
                className="input input-mono"
                style={{ minHeight: 38, fontSize: 13, flex: 1, background: '#fff' }}
                placeholder="Tap badge on USB reader..."
                value={badgeUid}
                onChange={(e) => setBadgeUid(e.target.value)}
                disabled={badgeLoading}
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={badgeLoading || !badgeUid.trim()}
                style={{ minHeight: 38, padding: '0 14px', fontSize: 12 }}
              >
                {badgeLoading ? '...' : 'Tap In'}
              </button>
            </div>
            <div style={{ fontSize: 10, color: 'var(--ash)', marginTop: 6 }}>
              Shop-floor employees open directly into the Quad Camera Display (with ±30 min shift grace).
            </div>
          </div>
        </form>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 18 }}>
          <div style={{ flex: 1, height: 1, background: 'var(--silk)' }} />
          <span style={{ fontSize: 11, color: 'var(--ash)', fontWeight: 500 }}>OR SIGN IN WITH PASSWORD</span>
          <div style={{ flex: 1, height: 1, background: 'var(--silk)' }} />
        </div>

        <form onSubmit={handleSubmit(onSubmit)}>
          {error && (
            <div style={{
              padding: '10px 14px', borderRadius: 8, marginBottom: 20,
              background: 'var(--status-rejected-bg)', color: 'var(--status-rejected)',
              fontSize: 13,
            }}>
              {error}
            </div>
          )}

          <div style={{ marginBottom: 20 }}>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: 'var(--slate)', marginBottom: 6 }}>
              Username
            </label>
            <input
              {...register('username')}
              className="input"
              placeholder="Enter username"
              autoFocus
            />
            {errors.username && (
              <span style={{ fontSize: 12, color: 'var(--status-rejected)', marginTop: 4, display: 'block' }}>
                {errors.username.message}
              </span>
            )}
          </div>

          <div style={{ marginBottom: 28 }}>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 500, color: 'var(--slate)', marginBottom: 6 }}>
              Password
            </label>
            <div style={{ position: 'relative' }}>
              <input
                {...register('password')}
                type={showPassword ? "text" : "password"}
                className="input"
                placeholder="Enter password"
                style={{ paddingRight: 40 }}
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                style={{
                  position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)',
                  background: 'none', border: 'none', cursor: 'pointer', padding: 4,
                  display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--ash)'
                }}
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            {errors.password && (
              <span style={{ fontSize: 12, color: 'var(--status-rejected)', marginTop: 4, display: 'block' }}>
                {errors.password.message}
              </span>
            )}
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={loading}
            style={{ width: '100%', fontSize: 14 }}
          >
            {loading ? 'Signing in...' : 'Sign In'}
          </button>
        </form>

        <p style={{ textAlign: 'center', fontSize: 11, color: 'var(--dust)', marginTop: 32 }}>
          Default: admin / Admin@123
        </p>
      </div>
    </div>
  );
}