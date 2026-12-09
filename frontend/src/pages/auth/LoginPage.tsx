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
                justifyContent: 'center',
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

            {/* Animated Vector Illustration: Employee RFID Card Tapping Reader */}
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 10 }}>
              <svg
                width="200"
                height="96"
                viewBox="0 0 200 96"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-label="Tap RFID card on reader"
              >
                {/* Subtle RF Pulse Waves on Reader Surface */}
                <g className="rfid-wave-anim">
                  <ellipse cx="100" cy="69" rx="34" ry="9" stroke="#8B6914" strokeWidth="1.5" strokeDasharray="4 3" />
                  <ellipse cx="100" cy="69" rx="48" ry="13" stroke="#C5A059" strokeWidth="1.2" opacity="0.7" />
                </g>

                {/* USB Cable */}
                <path d="M150 74 C166 74, 174 78, 186 76" stroke="#8C857D" strokeWidth="2.4" strokeLinecap="round" />

                {/* Desktop RFID Reader Base */}
                <rect x="48" y="58" width="104" height="28" rx="8" fill="#1C1A18" stroke="#3D3833" strokeWidth="1.2" />
                <rect x="54" y="62" width="92" height="16" rx="5" fill="#2A2724" />
                {/* Reader Tap Icon */}
                <path d="M95 70 C97 67.5, 103 67.5, 105 70" stroke="#D4B06A" strokeWidth="1.4" strokeLinecap="round" />
                <path d="M92 72.5 C96 69, 104 69, 108 72.5" stroke="#D4B06A" strokeWidth="1.2" strokeLinecap="round" opacity="0.65" />
                {/* Reader Status LED (Lights Emerald on Card Contact) */}
                <circle className="rfid-led-anim" cx="136" cy="70" r="3" fill="#8C857D" />

                {/* Animated Floating & Tapping RFID Employee Card */}
                <g className="rfid-card-anim">
                  <rect
                    x="62"
                    y="16"
                    width="76"
                    height="46"
                    rx="7"
                    fill="#FAF8F5"
                    stroke="#8B6914"
                    strokeWidth="1.5"
                  />
                  {/* Copper accent strip */}
                  <rect x="62" y="16" width="76" height="9" rx="4" fill="#8B6914" />
                  {/* Chip */}
                  <rect x="70" y="32" width="13" height="10" rx="2" fill="#D4B06A" stroke="#8B6914" strokeWidth="0.9" />
                  <line x1="74" y1="32" x2="74" y2="42" stroke="#8B6914" strokeWidth="0.7" />
                  <line x1="79" y1="32" x2="79" y2="42" stroke="#8B6914" strokeWidth="0.7" />
                  {/* Employee ID lines */}
                  <rect x="89" y="33" width="38" height="3.5" rx="1.75" fill="#1C1A18" opacity="0.75" />
                  <rect x="89" y="40" width="26" height="2.8" rx="1.4" fill="#8C857D" opacity="0.7" />
                  <rect x="70" y="50" width="46" height="2.5" rx="1.25" fill="#C5A059" opacity="0.7" />
                </g>
              </svg>
            </div>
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