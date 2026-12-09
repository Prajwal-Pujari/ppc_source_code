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

        {/* Username & Password Sign In (Above) */}
        <form onSubmit={handleSubmit(onSubmit)}>
          {error && (
            <div style={{
              padding: '10px 14px', borderRadius: 8, marginBottom: 18,
              background: 'var(--status-rejected-bg)', color: 'var(--status-rejected)',
              fontSize: 13,
            }}>
              {error}
            </div>
          )}

          <div style={{ marginBottom: 16 }}>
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

          <div style={{ marginBottom: 20 }}>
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

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '20px 0 18px' }}>
          <div style={{ flex: 1, height: 1, background: 'var(--silk)' }} />
          <span style={{ fontSize: 11, color: 'var(--ash)', fontWeight: 500 }}>OR TAP SHIFT RFID / NFC CARD</span>
          <div style={{ flex: 1, height: 1, background: 'var(--silk)' }} />
        </div>

        {/* 3D Isometric RFID / NFC Shift Login (Below) */}
        <form onSubmit={handleBadgeLogin}>
          <div
            style={{
              padding: 16,
              borderRadius: 12,
              background: 'linear-gradient(180deg, #FAF8F5 0%, #F2EDE4 100%)',
              border: '1px solid var(--silk)',
              boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.8)',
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
                letterSpacing: '0.07em',
                color: 'var(--copper-bronze)',
                marginBottom: 4,
              }}
            >
              <Nfc size={14} /> Tap RFID / NFC Card to Start Shift
            </label>

            {/* 3D Isometric Animated RFID Reader + Floating Employee Card */}
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 10 }}>
              <svg
                width="240"
                height="128"
                viewBox="0 0 240 128"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-label="3D RFID card tapping reader"
              >
                <defs>
                  <linearGradient id="readerTop" x1="40" y1="62" x2="180" y2="108" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#35312D" />
                    <stop offset="55%" stopColor="#1E1C1A" />
                    <stop offset="100%" stopColor="#12110F" />
                  </linearGradient>
                  <linearGradient id="readerSideL" x1="40" y1="88" x2="120" y2="118" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#262320" />
                    <stop offset="100%" stopColor="#0E0D0C" />
                  </linearGradient>
                  <linearGradient id="readerSideR" x1="120" y1="90" x2="195" y2="115" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#171513" />
                    <stop offset="100%" stopColor="#0A0908" />
                  </linearGradient>
                  <linearGradient id="cardFace" x1="65" y1="18" x2="178" y2="70" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#FFFFFF" />
                    <stop offset="60%" stopColor="#F5F0E6" />
                    <stop offset="100%" stopColor="#E6DCCB" />
                  </linearGradient>
                  <linearGradient id="goldChip" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor="#F2D48F" />
                    <stop offset="50%" stopColor="#C89F46" />
                    <stop offset="100%" stopColor="#8B6914" />
                  </linearGradient>
                  <filter id="softGlow" x="-40%" y="-40%" width="180%" height="180%">
                    <feGaussianBlur stdDeviation="2.5" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                </defs>

                {/* Floor ambient shadow under reader */}
                <ellipse cx="118" cy="112" rx="76" ry="11" fill="#1C1A18" opacity="0.14" />

                {/* 3D USB Cable coming out back-right */}
                <path
                  d="M174 79 C194 74, 204 82, 224 76"
                  stroke="#5E5851"
                  strokeWidth="3.2"
                  strokeLinecap="round"
                />
                <path
                  d="M174 78.2 C194 73.2, 204 81.2, 224 75.2"
                  stroke="#9C948A"
                  strokeWidth="0.9"
                  strokeLinecap="round"
                  opacity="0.6"
                />

                {/* 3D Extruded Isometric Reader Body (Left & Right vertical walls) */}
                <path d="M44 85 L118 112 L118 100 L44 74 Z" fill="url(#readerSideL)" />
                <path d="M118 112 L192 85 L192 74 L118 100 Z" fill="url(#readerSideR)" />

                {/* 3D Top Beveled Face of Reader */}
                <path
                  d="M118 52 L192 74 L118 100 L44 74 Z"
                  fill="url(#readerTop)"
                  stroke="#4A443E"
                  strokeWidth="1"
                />
                {/* Recessed Sensor Pad */}
                <path
                  d="M118 59 L174 75.5 L118 93.5 L62 75.5 Z"
                  fill="#181614"
                  stroke="#3A3530"
                  strokeWidth="0.9"
                />

                {/* 3D Isometric Pulsing RF Rings on Sensor Surface */}
                <g className="rfid-wave-anim">
                  <ellipse cx="118" cy="76" rx="28" ry="10" stroke="#D4B06A" strokeWidth="1.4" strokeDasharray="4 3" />
                  <ellipse cx="118" cy="76" rx="44" ry="15" stroke="#8B6914" strokeWidth="1.2" opacity="0.75" />
                </g>

                {/* Contactless Waves Symbol on Pad */}
                <path d="M111 76 C114 73.5, 122 73.5, 125 76" stroke="#D4B06A" strokeWidth="1.3" strokeLinecap="round" opacity="0.7" />
                <path d="M107 78.5 C112 75, 124 75, 129 78.5" stroke="#D4B06A" strokeWidth="1.1" strokeLinecap="round" opacity="0.45" />

                {/* Glowing 3D Status LED on Front Bevel */}
                <ellipse className="rfid-led-anim" cx="152" cy="84" rx="3.4" ry="1.8" fill="#8C857D" filter="url(#softGlow)" />

                {/* Dynamic Cast Shadow of Floating Card on Reader Pad */}
                <ellipse className="rfid-shadow-3d" cx="118" cy="77" rx="36" ry="11" fill="#000000" />

                {/* 3D Floating & Tapping Isometric Employee RFID Card */}
                <g className="rfid-card-3d">
                  {/* Card 3D Edge Thickness */}
                  <path d="M72 45 L126 64 L172 47 L172 44 L126 61 L72 42 Z" fill="#B79348" />
                  {/* Card Top Surface */}
                  <path
                    d="M118 25 L172 44 L126 61 L72 42 Z"
                    fill="url(#cardFace)"
                    stroke="#8B6914"
                    strokeWidth="1.3"
                  />
                  {/* Metallic Copper Header Band on Card */}
                  <path d="M118 25 L172 44 L163 47.5 L109 28.5 Z" fill="#8B6914" />
                  {/* Metallic Gold Smart Chip */}
                  <path d="M97 38 L109 42.2 L101 45.5 L89 41.3 Z" fill="url(#goldChip)" stroke="#8B6914" strokeWidth="0.7" />
                  {/* Embossed Text Lines in Isometric Perspective */}
                  <path d="M116 40 L147 50.8" stroke="#1C1A18" strokeWidth="2.4" strokeLinecap="round" opacity="0.78" />
                  <path d="M110 44 L134 52.4" stroke="#8C857D" strokeWidth="1.8" strokeLinecap="round" opacity="0.7" />
                  {/* Specular Gloss Highlight */}
                  <path d="M104 30 L132 39.5 L124 42.5 L96 33 Z" fill="#FFFFFF" opacity="0.32" />
                </g>
              </svg>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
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
            <div style={{ fontSize: 10, color: 'var(--ash)', marginTop: 6, textAlign: 'center' }}>
              Shop-floor employees open directly into the Quad Camera Display (±30 min shift grace).
            </div>
          </div>
        </form>

        <p style={{ textAlign: 'center', fontSize: 11, color: 'var(--dust)', marginTop: 22 }}>
          Default: admin / Admin@123
        </p>
      </div>
    </div>
  );
}