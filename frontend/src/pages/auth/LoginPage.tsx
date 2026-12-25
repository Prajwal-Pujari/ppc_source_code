import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { loginApi, badgeLoginApi, getSetupStatusApi } from '@/api/auth.api';
import { startCameraEngine } from '@/api/vision.api';
import { useAuthStore } from '@/store/authStore';
import { getDefaultLandingPath } from '@/lib/sidebarPermissions';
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
  const [customerLabel, setCustomerLabel] = useState('');

  useEffect(() => {
    let active = true;
    getSetupStatusApi()
      .then((res) => {
        if (!active || !res.success || !res.data) return;
        if (res.data.setupCompleted === false) {
          navigate('/setup', { replace: true });
          return;
        }
        if (res.data.companyName) {
          const label = res.data.plantName
            ? `${res.data.companyName} — ${res.data.plantName}`
            : res.data.companyName;
          setCustomerLabel(label);
        }
      })
      .catch(() => {
        // Keep login accessible if status check is temporarily unreachable
      });
    return () => { active = false; };
  }, [navigate]);

  const { register, handleSubmit, setValue, formState: { errors } } = useForm<LoginForm>({
    resolver: zodResolver(loginSchema),
  });

  const submitBadgeUid = useCallback(async (rawUid: string) => {
    const uid = rawUid.trim();
    if (!uid) return;
    setBadgeUid(uid);
    setBadgeLoading(true);
    setError('');
    try {
      const res = await badgeLoginApi(uid, 'STATION-1');
      if (res.success && res.data) {
        const u = res.data.user;
        const userPayload = {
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
        };
        setAuth(userPayload, res.data.accessToken, res.data.refreshToken);
        // Shop-floor operators & quality inspectors activate the camera & open the 24/7 Quad Camera Display
        const isShopFloor =
          !userPayload.isDeveloper &&
          !userPayload.isSuperAdmin &&
          (u.role === 'WORKER' || u.role === 'QUALITY_INSPECTOR');
        if (isShopFloor) {
          void startCameraEngine();
        }
        navigate(isShopFloor ? '/pqc/vision-floor' : getDefaultLandingPath(userPayload));
      }
    } catch (err: any) {
      setError(err.response?.data?.message || err.response?.data?.error || 'Unrecognized RFID / NFC card. Register it in Users first.');
      setBadgeUid('');
    } finally {
      setBadgeLoading(false);
    }
  }, [navigate, setAuth]);

  const handleBadgeLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitBadgeUid(badgeUid);
  };

  // Global USB HID RFID reader listener: catches fast card-tap bursts even if cursor is in Username or unfocused
  const rfidBufRef = useRef('');
  const rfidLastKeyRef = useRef(0);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const now = Date.now();
      const gap = now - rfidLastKeyRef.current;

      if (e.key === 'Enter') {
        const captured = rfidBufRef.current.trim();
        rfidBufRef.current = '';
        // USB RFID readers send 6-18 alphanumeric/hex chars in rapid burst (< 150ms/char)
        if (captured.length >= 6 && captured.length <= 20 && /^[0-9A-Za-z]+$/.test(captured) && gap < 220) {
          e.preventDefault();
          e.stopPropagation();
          setValue('username', '');
          submitBadgeUid(captured);
        }
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (gap > 140) {
          rfidBufRef.current = e.key;
        } else {
          rfidBufRef.current += e.key;
        }
        rfidLastKeyRef.current = now;
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [submitBadgeUid, setValue]);

  const onSubmit = async (data: LoginForm) => {
    setLoading(true);
    setError('');
    try {
      const res = await loginApi(data.username, data.password);
      if (res.success && res.data) {
        const u = res.data.user;
        const userPayload = {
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
        };
        setAuth(userPayload, res.data.accessToken, res.data.refreshToken);
        navigate(getDefaultLandingPath(userPayload));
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
            {customerLabel || 'Industrial AI Optical Inspection'}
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

            {/* 3D Isometric Animated RFID Reader + Hand Holding Employee Card */}
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 10 }}>
              <svg
                width="260"
                height="138"
                viewBox="0 0 260 138"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-label="Hand tapping 3D RFID card on reader"
              >
                <defs>
                  <linearGradient id="readerTop" x1="40" y1="68" x2="180" y2="114" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#35312D" />
                    <stop offset="55%" stopColor="#1E1C1A" />
                    <stop offset="100%" stopColor="#12110F" />
                  </linearGradient>
                  <linearGradient id="readerSideL" x1="40" y1="94" x2="120" y2="124" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#262320" />
                    <stop offset="100%" stopColor="#0E0D0C" />
                  </linearGradient>
                  <linearGradient id="readerSideR" x1="120" y1="96" x2="195" y2="121" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#171513" />
                    <stop offset="100%" stopColor="#0A0908" />
                  </linearGradient>
                  <linearGradient id="cardFace" x1="65" y1="24" x2="178" y2="76" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#FFFFFF" />
                    <stop offset="60%" stopColor="#F5F0E6" />
                    <stop offset="100%" stopColor="#E6DCCB" />
                  </linearGradient>
                  <linearGradient id="goldChip" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor="#D9B4B0" />
                    <stop offset="50%" stopColor="#9E6E69" />
                    <stop offset="100%" stopColor="#69403C" />
                  </linearGradient>
                  <linearGradient id="skinTone" x1="142" y1="22" x2="220" y2="56" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#FFFFFF" />
                    <stop offset="55%" stopColor="#ECE9E2" />
                    <stop offset="100%" stopColor="#CFCBC2" />
                  </linearGradient>
                  <linearGradient id="skinShadow" x1="146" y1="44" x2="193" y2="63" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#35322E" />
                    <stop offset="100%" stopColor="#141311" />
                  </linearGradient>
                  <linearGradient id="sleeveGrad" x1="208" y1="12" x2="258" y2="48" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#262421" />
                    <stop offset="100%" stopColor="#0E0D0C" />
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
                <ellipse cx="114" cy="118" rx="76" ry="11" fill="#1C1A18" opacity="0.14" />

                {/* 3D USB Cable coming out back-left */}
                <path
                  d="M44 82 C26 78, 18 86, 6 82"
                  stroke="#5E5851"
                  strokeWidth="3.2"
                  strokeLinecap="round"
                />
                <path
                  d="M44 81.2 C26 77.2, 18 85.2, 6 81.2"
                  stroke="#9C948A"
                  strokeWidth="0.9"
                  strokeLinecap="round"
                  opacity="0.6"
                />

                {/* 3D Extruded Isometric Reader Body (Left & Right vertical walls) */}
                <path d="M40 91 L114 118 L114 106 L40 80 Z" fill="url(#readerSideL)" />
                <path d="M114 118 L188 91 L188 80 L114 106 Z" fill="url(#readerSideR)" />

                {/* 3D Top Beveled Face of Reader */}
                <path
                  d="M114 58 L188 80 L114 106 L40 80 Z"
                  fill="url(#readerTop)"
                  stroke="#4A443E"
                  strokeWidth="1"
                />
                {/* Recessed Sensor Pad */}
                <path
                  d="M114 65 L170 81.5 L114 99.5 L58 81.5 Z"
                  fill="#181614"
                  stroke="#3A3530"
                  strokeWidth="0.9"
                />

                {/* 3D Isometric Pulsing RF Rings on Sensor Surface */}
                <g className="rfid-wave-anim">
                  <ellipse cx="114" cy="82" rx="28" ry="10" stroke="#C49590" strokeWidth="1.4" strokeDasharray="4 3" />
                  <ellipse cx="114" cy="82" rx="44" ry="15" stroke="#69403C" strokeWidth="1.2" opacity="0.75" />
                </g>

                {/* Contactless Waves Symbol on Pad */}
                <path d="M107 82 C110 79.5, 118 79.5, 121 82" stroke="#C49590" strokeWidth="1.3" strokeLinecap="round" opacity="0.7" />
                <path d="M103 84.5 C108 81, 120 81, 125 84.5" stroke="#C49590" strokeWidth="1.1" strokeLinecap="round" opacity="0.45" />

                {/* Glowing 3D Status LED on Front Bevel (Red when hand away -> Green when hand close) */}
                <ellipse className="rfid-led-anim" cx="148" cy="90" rx="3.8" ry="2" fill="#EF4444" filter="url(#softGlow)" />

                {/* Dynamic Cast Shadow of Floating Card + Hand on Reader Pad */}
                <ellipse className="rfid-shadow-3d" cx="116" cy="83" rx="38" ry="12" fill="#000000" />

                {/* 3D Floating & Tapping Hand Holding Isometric Employee RFID Card */}
                <g className="rfid-card-3d">
                  {/* Index & middle fingers tucked naturally underneath the right edge of the card (Monochrome Ink) */}
                  <path
                    d="M146 57 C152 62, 162 63, 172 60 C180 57.5, 187 53, 193 48 L184 41 L148 53 Z"
                    fill="url(#skinShadow)"
                    stroke="#141311"
                    strokeWidth="1"
                  />
                  <path
                    d="M156 60.5 C163 62.5, 173 61.5, 182 57.5"
                    stroke="#6B665E"
                    strokeWidth="0.9"
                    strokeLinecap="round"
                    opacity="0.7"
                  />

                  {/* Card 3D Edge Thickness */}
                  <path d="M68 51 L122 70 L168 53 L168 50 L122 67 L68 48 Z" fill="#855854" />
                  {/* Card Top Surface */}
                  <path
                    d="M114 31 L168 50 L122 67 L68 48 Z"
                    fill="url(#cardFace)"
                    stroke="#69403C"
                    strokeWidth="1.3"
                  />
                  {/* Metallic Copper Header Band on Card */}
                  <path d="M114 31 L168 50 L159 53.5 L105 34.5 Z" fill="#69403C" />
                  {/* Metallic Gold Smart Chip */}
                  <path d="M93 44 L105 48.2 L97 51.5 L85 47.3 Z" fill="url(#goldChip)" stroke="#69403C" strokeWidth="0.7" />
                  {/* Embossed Text Lines in Isometric Perspective */}
                  <path d="M112 46 L141 56" stroke="#1C1A18" strokeWidth="2.4" strokeLinecap="round" opacity="0.78" />
                  <path d="M106 50 L130 58.4" stroke="#8C857D" strokeWidth="1.8" strokeLinecap="round" opacity="0.7" />
                  {/* Specular Gloss Highlight */}
                  <path d="M100 36 L128 45.5 L120 48.5 L92 39 Z" fill="#FFFFFF" opacity="0.32" />

                  {/* Architectural Black & White Monochrome Hand gripping top-right corner of the card */}
                  <path
                    d="M214 25 L184 31 C174 33, 165 36, 158 40 L144 45.5 C139.5 47.3, 139.5 51.4, 143.8 52.8 C148 54.2, 155 52.2, 162 49.4 L169 46.8 C172 49.5, 177.5 51.2, 184 50.2 C192 49, 200 45.5, 222 41 Z"
                    fill="url(#skinTone)"
                    stroke="#1C1A18"
                    strokeWidth="1.25"
                    strokeLinejoin="round"
                  />
                  {/* Crisp editorial knuckle & palm linework */}
                  <path
                    d="M159 42.5 C161.5 44.5, 163 46.5, 164 48.2"
                    stroke="#1C1A18"
                    strokeWidth="1"
                    strokeLinecap="round"
                    opacity="0.55"
                  />
                  <path
                    d="M175 36.5 C182 35, 191 33.5, 201 31.5"
                    stroke="#FFFFFF"
                    strokeWidth="1.1"
                    strokeLinecap="round"
                    opacity="0.85"
                  />
                  {/* Minimal monochrome nail detail */}
                  <ellipse
                    cx="145.2"
                    cy="48.8"
                    rx="3.3"
                    ry="1.8"
                    transform="rotate(-18 145.2 48.8)"
                    fill="#FFFFFF"
                    stroke="#1C1A18"
                    strokeWidth="0.7"
                    opacity="0.9"
                  />

                  {/* Tailored Obsidian Cuff / Sleeve with Copper-Bronze Piping */}
                  <path
                    d="M209 21 L254 11 L260 36 L216 47 Z"
                    fill="url(#sleeveGrad)"
                    stroke="#141311"
                    strokeWidth="1.2"
                    strokeLinejoin="round"
                  />
                  {/* Subtle ivory shirt collar peek + copper cuff piping */}
                  <path d="M206.5 22 L213.5 47.5" stroke="#FFFFFF" strokeWidth="1.4" strokeLinecap="round" opacity="0.9" />
                  <path d="M209 21 L216 47" stroke="#9E6E69" strokeWidth="2.2" strokeLinecap="round" />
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
          </div>
        </form>
      </div>
    </div>
  );
}