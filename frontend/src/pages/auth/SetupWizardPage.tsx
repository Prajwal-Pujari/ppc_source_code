import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Building2, UserCog, Users, CheckCircle2,
  Eye, EyeOff, Plus, Trash2, Lock, Upload, ArrowRight, ArrowLeft, Check,
} from 'lucide-react';
import {
  getSetupStatusApi,
  completeSetupApi,
  badgeLoginApi,
  type SetupEmployeeInput,
} from '@/api/auth.api';
import { useAuthStore } from '@/store/authStore';
import { getDefaultLandingPath } from '@/lib/sidebarPermissions';
import AqsCharcoalLogo3D from './components/AqsCharcoalLogo3D';

type Step = 0 | 1 | 2 | 3 | 4;

const EMPTY_EMPLOYEE = (): SetupEmployeeInput => ({
  fullName: '',
  username: '',
  email: '',
  role: 'WORKER',
  password: '',
  nfcUid: '',
  authorityPin: '',
});

const ASCII_PASSWORD_REGEX = /^[\x21-\x7E]+$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function sanitizePhone10(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 10);
}

function sanitizeAsciiPassword(raw: string): string {
  // Keep only printable ASCII characters (0x21..0x7E) — allows letters, numbers, symbols; blocks emojis & spaces
  return raw.replace(/[^\x21-\x7E]/g, '');
}

function getPasswordStrength(pw: string): { label: string; color: string; pct: number } {
  if (!pw) return { label: '', color: 'var(--border-subtle)', pct: 0 };
  if (pw.length < 6) return { label: 'Weak', color: '#B83227', pct: 20 };

  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 10) score++;
  if (/[a-z]/.test(pw)) score++;
  if (/[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;

  if (score <= 2) return { label: 'Weak', color: '#B83227', pct: 25 };
  if (score === 3) return { label: 'Fair', color: '#C27803', pct: 50 };
  if (score === 4) return { label: 'Good', color: '#2E7D5B', pct: 75 };
  return { label: 'Strong', color: '#1E6F4E', pct: 100 };
}

function blockNonAsciiBeforeInput(e: React.FormEvent<HTMLInputElement>) {
  const nativeEvent = e.nativeEvent as InputEvent;
  if (nativeEvent.data && /[^\x21-\x7E]/.test(nativeEvent.data)) {
    e.preventDefault();
  }
}

function handleAsciiPasswordPaste(
  e: React.ClipboardEvent<HTMLInputElement>,
  currentValue: string,
  onValue: (next: string) => void
) {
  e.preventDefault();
  const pasted = sanitizeAsciiPassword(e.clipboardData.getData('text'));
  if (!pasted) return;
  const input = e.currentTarget;
  const start = input.selectionStart ?? currentValue.length;
  const end = input.selectionEnd ?? currentValue.length;
  onValue(currentValue.slice(0, start) + pasted + currentValue.slice(end));
}

export default function SetupWizardPage() {
  const navigate = useNavigate();
  const setAuth = useAuthStore((s) => s.setAuth);
  const rfidBufRef = useRef('');
  const rfidLastKeyRef = useRef(0);
  const [checking, setChecking] = useState(true);

  // Allow AQS Developer / Super-Admin RFID cards to sign straight in even on a fresh pre-setup installation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const activeTag = (document.activeElement?.tagName || '').toLowerCase();
      if (activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select') {
        return;
      }
      const now = Date.now();
      const gap = now - rfidLastKeyRef.current;
      if (e.key === 'Enter') {
        const captured = rfidBufRef.current.trim();
        rfidBufRef.current = '';
        if (captured.length >= 6 && captured.length <= 20 && /^[0-9A-Za-z]+$/.test(captured) && gap < 220) {
          e.preventDefault();
          e.stopPropagation();
          badgeLoginApi(captured, 'STATION-1')
            .then((res) => {
              if (!res.success || !res.data) return;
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
              navigate(getDefaultLandingPath(userPayload), { replace: true });
            })
            .catch(() => {});
        }
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        rfidBufRef.current = gap > 140 ? e.key : rfidBufRef.current + e.key;
        rfidLastKeyRef.current = now;
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [navigate, setAuth]);
  const [alreadyCompleted, setAlreadyCompleted] = useState(false);
  const [step, setStep] = useState<Step>(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // Step 1: Customer & Plant Details
  const [companyName, setCompanyName] = useState('');
  const [plantName, setPlantName] = useState('');
  const [plantAddress, setPlantAddress] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [qmsDocNo, setQmsDocNo] = useState('AQS-QMS-01');
  const [logoBase64, setLogoBase64] = useState('');

  // Step 2: System Administrator
  const [adminFullName, setAdminFullName] = useState('');
  const [adminUsername, setAdminUsername] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPhone, setAdminPhone] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirmPassword, setAdminConfirmPassword] = useState('');
  const [adminPin, setAdminPin] = useState('');
  const [adminNfc, setAdminNfc] = useState('');
  const [showAdminPw, setShowAdminPw] = useState(false);

  // Step 3: Initial Team
  const [employees, setEmployees] = useState<SetupEmployeeInput[]>([EMPTY_EMPLOYEE()]);

  // Step 4: Completion Summary
  const [summary, setSummary] = useState<{
    companyName: string;
    plantName?: string;
    adminUsername: string;
    adminEmail: string;
    employeesCreated: number;
  } | null>(null);

  useEffect(() => {
    let active = true;
    getSetupStatusApi()
      .then((res) => {
        if (!active) return;
        if (res.success && res.data?.setupCompleted) {
          setAlreadyCompleted(true);
        }
      })
      .catch(() => {
        // Allow wizard to render; submit will validate against backend
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => { active = false; };
  }, []);

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 512 * 1024) {
      setError('Logo file must be under 500 KB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setLogoBase64(reader.result);
        setError('');
      }
    };
    reader.readAsDataURL(file);
  };

  const validateStep1 = (): boolean => {
    if (!companyName.trim()) {
      setError('Customer / Company Name is required.');
      return false;
    }
    if (!contactEmail.trim() || !contactEmail.includes('@')) {
      setError('Please enter a valid primary contact email address.');
      return false;
    }
    if (contactPhone.trim() && contactPhone.trim().length !== 10) {
      setError('Contact Phone must be exactly 10 digits.');
      return false;
    }
    setError('');
    return true;
  };

  const validateStep2 = (): boolean => {
    if (!adminFullName.trim()) {
      setError('Administrator Full Name is required.');
      return false;
    }
    if (adminUsername.trim().length < 3) {
      setError('Administrator Username must be at least 3 characters.');
      return false;
    }
    if (!adminEmail.trim() || !adminEmail.includes('@')) {
      setError('A valid Administrator Email Address is required.');
      return false;
    }
    if (adminPhone.trim() && adminPhone.trim().length !== 10) {
      setError('Administrator Phone must be exactly 10 digits.');
      return false;
    }
    if (adminPassword.length < 8) {
      setError('Administrator Password must be at least 8 characters.');
      return false;
    }
    if (!ASCII_PASSWORD_REGEX.test(adminPassword)) {
      setError('Password must contain only letters, numbers, and standard symbols (no spaces or emojis).');
      return false;
    }
    if (adminPassword !== adminConfirmPassword) {
      setError('Administrator Password and Confirm Password do not match.');
      return false;
    }
    setError('');
    return true;
  };

  const updateEmployee = (idx: number, field: keyof SetupEmployeeInput, value: string) => {
    setEmployees((prev) => prev.map((row, i) => (i === idx ? { ...row, [field]: value } : row)));
  };

  const addEmployeeRow = () => setEmployees((prev) => [...prev, EMPTY_EMPLOYEE()]);

  const removeEmployeeRow = (idx: number) => {
    setEmployees((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : [EMPTY_EMPLOYEE()]));
  };

  const handleCompleteSetup = async () => {
    setError('');
    const nonEmptyEmployees = employees.filter(
      (e) => e.fullName.trim() || e.username.trim() || e.email.trim()
    );
    for (let i = 0; i < nonEmptyEmployees.length; i++) {
      const emp = nonEmptyEmployees[i];
      if (!emp.fullName.trim() || !emp.username.trim()) {
        setError(`Employee #${i + 1}: Full Name and Username are required.`);
        return;
      }
      if (emp.password.length < 6) {
        setError(`Employee '${emp.username}': Password must be at least 6 characters.`);
        return;
      }
      if (!ASCII_PASSWORD_REGEX.test(emp.password)) {
        setError(`Employee '${emp.username}': Password must contain only letters, numbers, and standard symbols (no spaces or emojis).`);
        return;
      }
    }

    setSubmitting(true);
    try {
      const res = await completeSetupApi({
        customer: {
          companyName: companyName.trim(),
          plantName: plantName.trim() || undefined,
          plantAddress: plantAddress.trim() || undefined,
          contactEmail: contactEmail.trim(),
          contactPhone: contactPhone.trim() || undefined,
          qmsDocNo: qmsDocNo.trim() || undefined,
          logoBase64: logoBase64 || undefined,
        },
        admin: {
          fullName: adminFullName.trim(),
          username: adminUsername.trim().toLowerCase(),
          email: adminEmail.trim(),
          phone: adminPhone.trim() || undefined,
          password: adminPassword,
          authorityPin: adminPin.trim() || undefined,
          nfcUid: adminNfc.trim() || undefined,
        },
        employees: nonEmptyEmployees.map((e) => ({
          ...e,
          fullName: e.fullName.trim(),
          username: e.username.trim().toLowerCase(),
          email: e.email.trim(),
          nfcUid: e.nfcUid?.trim() || undefined,
          authorityPin: e.authorityPin?.trim() || undefined,
        })),
      });

      if (res.success && res.data) {
        setSummary(res.data);
        setStep(4);
      } else {
        setError(res.message || 'Failed to complete setup.');
      }
    } catch (err: any) {
      setError(err.response?.data?.message || err.response?.data?.error || 'Failed to complete customer setup.');
    } finally {
      setSubmitting(false);
    }
  };

  const pwStrength = getPasswordStrength(adminPassword);

  if (checking) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bone-white)', color: 'var(--ash)' }}>
        Checking AQS-Vision System initialization status...
      </div>
    );
  }

  if (alreadyCompleted) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bone-white)', padding: 24 }}>
        <div style={{ width: 460, padding: 40, background: 'var(--warm-white)', borderRadius: 16, boxShadow: 'var(--shadow-ambient)', textAlign: 'center' }}>
          <div style={{ width: 52, height: 52, borderRadius: 14, margin: '0 auto 16px', background: 'rgba(105, 64, 60, 0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Lock size={24} color="var(--copper-bronze)" />
          </div>
          <h1 style={{ fontSize: 20, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 8 }}>
            System Setup Already Completed
          </h1>
          <p style={{ fontSize: 13, color: 'var(--ash)', lineHeight: 1.6, marginBottom: 24 }}>
            This AQS-Vision System installation has already been initialized and locked. Please sign in with your System Administrator or employee credentials.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            style={{ width: '100%' }}
            onClick={() => navigate('/login', { replace: true })}
          >
            Go to Sign In
          </button>
        </div>
      </div>
    );
  }

  // STEP 0: CHARCOAL 3D AQS BRAND WELCOME SCREEN (shown before entering provisioning form!)
  if (step === 0) {
    return (
      <div
        style={{
          minHeight: '100vh',
          backgroundColor: '#F4F1EA',
          backgroundImage:
            'linear-gradient(to right, rgba(28, 26, 24, 0.04) 1px, transparent 1px), linear-gradient(to bottom, rgba(28, 26, 24, 0.04) 1px, transparent 1px)',
          backgroundSize: '48px 48px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '28px 16px',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        <style>{`
          @keyframes aqsWelcomeRise {
            from { opacity: 0; transform: translateY(14px); }
            to { opacity: 1; transform: translateY(0); }
          }
          .aqs-welcome-card {
            animation: aqsWelcomeRise 0.55s cubic-bezier(0.22, 1, 0.36, 1) both;
          }
        `}</style>

        <div
          className="aqs-welcome-card"
          style={{
            width: '100%',
            maxWidth: 680,
            background: 'rgba(250, 248, 245, 0.94)',
            border: '1px solid rgba(28, 26, 24, 0.16)',
            borderRadius: 14,
            boxShadow: '0 22px 54px rgba(28, 26, 24, 0.09)',
            padding: '28px 28px 30px',
            position: 'relative',
          }}
        >
          {/* Minimal Top Architectural Masthead */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              paddingBottom: 14,
              borderBottom: '1px solid rgba(28, 26, 24, 0.12)',
              marginBottom: 12,
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: 'var(--copper-bronze)',
                  display: 'inline-block',
                }}
              />
              <span
                className="font-mono"
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  letterSpacing: '0.14em',
                  textTransform: 'uppercase',
                  color: 'var(--charcoal)',
                }}
              >
                Aarush Quality Services
              </span>
            </div>
            <span
              className="font-mono"
              style={{
                fontSize: 10.5,
                letterSpacing: '0.1em',
                textTransform: 'uppercase',
                color: 'var(--ash)',
              }}
            >
              First-Time Provisioning &middot; Pune
            </span>
          </div>

          {/* Interactive 3D Charcoal Sketch of the Real AQS Brand Logo */}
          <div
            style={{
              borderRadius: 10,
              background: '#F4F1EA',
              border: '1px solid rgba(28, 26, 24, 0.12)',
              marginBottom: 22,
              overflow: 'hidden',
            }}
          >
            <AqsCharcoalLogo3D />
          </div>

          {/* Editorial Welcome Copy */}
          <div style={{ textAlign: 'center', maxWidth: 520, margin: '0 auto 24px' }}>
            <div
              className="font-mono"
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                letterSpacing: '0.16em',
                textTransform: 'uppercase',
                color: 'var(--copper-bronze)',
                marginBottom: 8,
              }}
            >
              AQS-VISION SYSTEM &middot; ZERO-DEFECT OPTICAL CELL
            </div>
            <h1
              style={{
                fontSize: 28,
                fontWeight: 700,
                letterSpacing: '-0.025em',
                color: 'var(--charcoal)',
                margin: '0 0 10px',
                lineHeight: 1.15,
              }}
            >
              Welcome to Your Inspection Station.
            </h1>
            <p
              style={{
                fontSize: 13.5,
                color: 'var(--slate)',
                lineHeight: 1.62,
                margin: 0,
              }}
            >
              This station is fresh and unprovisioned. In three quick steps, we will configure your plant identity,
              secure your System Administrator credentials, and register your initial shop-floor team.
            </p>
          </div>

          {/* 3-Step Provisioning Preview Strip */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: 10,
              padding: '14px 0',
              borderTop: '1px solid rgba(28, 26, 24, 0.12)',
              borderBottom: '1px solid rgba(28, 26, 24, 0.12)',
              marginBottom: 24,
            }}
          >
            <div>
              <div className="font-mono" style={{ fontSize: 10, color: 'var(--copper-bronze)', fontWeight: 600 }}>
                01 / ORGANIZATION
              </div>
              <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--charcoal)', marginTop: 2 }}>
                Plant &amp; QMS Header
              </div>
            </div>
            <div>
              <div className="font-mono" style={{ fontSize: 10, color: 'var(--copper-bronze)', fontWeight: 600 }}>
                02 / SECURITY
              </div>
              <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--charcoal)', marginTop: 2 }}>
                BCrypt Admin &amp; PIN
              </div>
            </div>
            <div>
              <div className="font-mono" style={{ fontSize: 10, color: 'var(--copper-bronze)', fontWeight: 600 }}>
                03 / FLOOR TEAM
              </div>
              <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--charcoal)', marginTop: 2 }}>
                Operators &amp; RFID Cards
              </div>
            </div>
          </div>

          {/* Primary Action */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setStep(1)}
              style={{
                width: '100%',
                maxWidth: 320,
                minHeight: 46,
                fontSize: 14,
                fontWeight: 600,
                gap: 8,
                letterSpacing: '0.01em',
              }}
            >
              Begin System Setup <ArrowRight size={16} />
            </button>
            <span className="font-mono" style={{ fontSize: 10.5, color: 'var(--ash)' }}>
              Aarush Quality Services &middot; Sinhagad Rd, Pune, IN
            </span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{
      minHeight: '100vh',
      background: 'var(--bone-white)',
      padding: '32px 16px',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
    }}>
      <style>{`
        @keyframes aqsSetupFadeSlide {
          from { opacity: 0; transform: translateY(8px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @keyframes aqsScanLine {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(300%); }
        }
        @keyframes aqsCheckPop {
          0% { transform: scale(0.8); opacity: 0; }
          100% { transform: scale(1); opacity: 1; }
        }
        .aqs-step-panel {
          animation: aqsSetupFadeSlide 0.28s cubic-bezier(0.22, 1, 0.36, 1) both;
        }
        .aqs-setup-card .input {
          transition: border-color 0.2s ease, box-shadow 0.2s ease, background-color 0.2s ease;
        }
        .aqs-setup-card .input:focus {
          border-color: var(--copper-bronze);
          box-shadow: 0 0 0 3px rgba(105, 64, 60, 0.14);
          background-color: #ffffff;
        }
        .aqs-field-valid-dot {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 15px;
          height: 15px;
          border-radius: 50%;
          background: rgba(30, 111, 78, 0.12);
          color: #1E6F4E;
          margin-left: 6px;
          vertical-align: middle;
          animation: aqsCheckPop 0.22s ease both;
        }
        .aqs-scan-bar {
          position: relative;
          height: 2px;
          width: 100%;
          background: rgba(105, 64, 60, 0.14);
          overflow: hidden;
          border-radius: 999px;
        }
        .aqs-scan-bar::after {
          content: '';
          position: absolute;
          top: 0;
          left: 0;
          width: 34%;
          height: 100%;
          background: linear-gradient(90deg, transparent, var(--copper-bronze), transparent);
          animation: aqsScanLine 3.2s ease-in-out infinite;
        }
        .aqs-check-pop {
          animation: aqsCheckPop 0.35s cubic-bezier(0.22, 1, 0.36, 1) both;
        }
      `}</style>
      <div style={{ width: '100%', maxWidth: 820 }}>
        {/* Architectural Header Bar */}
        <div style={{
          display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
          gap: 16, marginBottom: 18, padding: '18px 24px',
          background: 'var(--warm-white)', borderRadius: 14,
          border: '1px solid var(--border-subtle)',
          boxShadow: 'var(--shadow-ambient)',
        }}>
          <div>
            <div style={{
              fontSize: 11, fontWeight: 600, letterSpacing: '0.14em',
              textTransform: 'uppercase', color: 'var(--copper-bronze)', marginBottom: 4,
            }}>
              AQS-VISION SYSTEM &middot; INITIAL PROVISIONING
            </div>
            <h1 style={{ fontSize: 21, fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--charcoal)', margin: 0 }}>
              Customer Onboarding Portal
            </h1>
            <p style={{ fontSize: 12.5, color: 'var(--ash)', margin: '3px 0 0' }}>
              Configure organization identity, System Administrator credentials, and initial plant operators.
            </p>
          </div>
          {step < 4 && (
            <div style={{ minWidth: 168 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
                <span style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ash)' }}>
                  Provisioning
                </span>
                <span style={{
                  fontSize: 13, fontWeight: 600, fontVariantNumeric: 'tabular-nums',
                  color: 'var(--charcoal)',
                }}>
                  Step {step} of 3
                </span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 5 }}>
                {[1, 2, 3].map((s) => (
                  <div
                    key={s}
                    style={{
                      height: 4,
                      borderRadius: 999,
                      background: step > s
                        ? '#1E6F4E'
                        : step === s
                          ? 'var(--copper-bronze)'
                          : 'rgba(105, 64, 60, 0.16)',
                      transition: 'background-color 0.3s ease',
                    }}
                  />
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Subtle Optical Hairline */}
        {step < 4 && (
          <div className="aqs-scan-bar" style={{ marginBottom: 18 }} />
        )}

        {/* Step Indicator */}
        {step < 4 && (
          <div style={{
            display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12, marginBottom: 24,
          }}>
            {[
              { num: 1 as Step, title: 'Customer & Plant', icon: Building2 },
              { num: 2 as Step, title: 'System Administrator', icon: UserCog },
              { num: 3 as Step, title: 'Initial Team', icon: Users },
            ].map(({ num, title, icon: Icon }) => {
              const isActive = step === num;
              const isDone = step > num;
              return (
                <div
                  key={num}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px',
                    borderRadius: 12,
                    background: isActive ? 'var(--warm-white)' : 'rgba(255,255,255,0.55)',
                    border: isActive ? '1.5px solid var(--copper-bronze)' : '1px solid var(--border-subtle)',
                    color: isActive || isDone ? 'var(--charcoal)' : 'var(--ash)',
                  }}
                >
                  <div style={{
                    width: 28, height: 28, borderRadius: 8,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    background: isDone ? '#1E6F4E' : isActive ? 'var(--copper-bronze)' : 'var(--bone-white)',
                    color: isDone || isActive ? '#fff' : 'var(--ash)',
                    flexShrink: 0,
                  }}>
                    {isDone ? <CheckCircle2 size={15} /> : <Icon size={15} />}
                  </div>
                  <div>
                    <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ash)' }}>
                      Step {num}
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{title}</div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Main Card */}
        <div
          className="aqs-setup-card"
          style={{
            background: 'var(--warm-white)',
            borderRadius: 16,
            padding: 32,
            boxShadow: 'var(--shadow-ambient)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          {error && (
            <div style={{
              marginBottom: 20, padding: '12px 14px', borderRadius: 10,
              background: 'rgba(184, 50, 39, 0.08)', border: '1px solid rgba(184, 50, 39, 0.25)',
              color: '#9B241B', fontSize: 13, fontWeight: 500,
            }}>
              {error}
            </div>
          )}

          {/* STEP 1: CUSTOMER & PLANT DETAILS */}
          {step === 1 && (
            <div key="step-1" className="aqs-step-panel">
              <h2 style={{ fontSize: 17, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 4 }}>
                Customer & Plant Profile
              </h2>
              <p style={{ fontSize: 13, color: 'var(--ash)', marginBottom: 22 }}>
                This information identifies your organization across inspection reports, NC email escalations, and archives.
              </p>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
                <div>
                  <label className="form-label">
                    Customer / Company Name *
                    {companyName.trim().length >= 3 && <span className="aqs-field-valid-dot"><Check size={10} /></span>}
                  </label>
                  <input
                    className="input"
                    placeholder="e.g., Aarush Quality Services"
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                  />
                </div>
                <div>
                  <label className="form-label">Plant / Facility Name</label>
                  <input
                    className="input"
                    placeholder="e.g., Pune Quality & Inspection Center"
                    value={plantName}
                    onChange={(e) => setPlantName(e.target.value)}
                  />
                </div>
                <div>
                  <label className="form-label">
                    Primary Quality / IT Contact Email *
                    {EMAIL_REGEX.test(contactEmail.trim()) && <span className="aqs-field-valid-dot"><Check size={10} /></span>}
                  </label>
                  <input
                    type="email"
                    className="input"
                    placeholder="e.g., quality@aarushqualityservices.com"
                    value={contactEmail}
                    onChange={(e) => setContactEmail(e.target.value)}
                  />
                </div>
                <div>
                  <label className="form-label">Contact Phone (10 digits)</label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{
                      padding: '8px 10px', borderRadius: 8, background: 'var(--bone-white)',
                      border: '1px solid var(--border-subtle)', fontSize: 13, color: 'var(--ash)',
                      fontWeight: 500, flexShrink: 0,
                    }}>+91</span>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      className="input"
                      placeholder="10-digit mobile number"
                      value={contactPhone}
                      onChange={(e) => setContactPhone(sanitizePhone10(e.target.value))}
                    />
                  </div>
                  {contactPhone && (
                    <span style={{ fontSize: 11, color: contactPhone.length === 10 ? '#1E6F4E' : 'var(--ash)', marginTop: 4, display: 'inline-block' }}>
                      {contactPhone.length}/10 digits
                    </span>
                  )}
                </div>
                <div>
                  <label className="form-label">QMS Document Reference No.</label>
                  <input
                    className="input"
                    placeholder="AQS-QMS-01"
                    value={qmsDocNo}
                    onChange={(e) => setQmsDocNo(e.target.value)}
                  />
                </div>
                <div>
                  <label className="form-label">Company Logo (Optional, PNG/JPG &lt; 500 KB)</label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <label
                      className="btn btn-secondary"
                      style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0 }}
                    >
                      <Upload size={14} /> Choose Logo
                      <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={handleLogoUpload} />
                    </label>
                    {logoBase64 && (
                      <img
                        src={logoBase64}
                        alt="Company logo preview"
                        style={{ height: 34, maxWidth: 110, objectFit: 'contain', borderRadius: 6, border: '1px solid var(--border-subtle)', padding: 2 }}
                      />
                    )}
                  </div>
                </div>
              </div>

              <div style={{ marginTop: 16 }}>
                <label className="form-label">Plant Address</label>
                <textarea
                  className="input"
                  rows={2}
                  placeholder="e.g., Sinhagad Rd, Pune, IN"
                  value={plantAddress}
                  onChange={(e) => setPlantAddress(e.target.value)}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 28, gap: 12 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                  onClick={() => setStep(0)}
                >
                  <ArrowLeft size={15} /> Welcome
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}
                  onClick={() => { if (validateStep1()) setStep(2); }}
                >
                  Continue to System Administrator <ArrowRight size={15} />
                </button>
              </div>
            </div>
          )}

          {/* STEP 2: SYSTEM ADMINISTRATOR */}
          {step === 2 && (
            <div key="step-2" className="aqs-step-panel">
              <h2 style={{ fontSize: 17, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 4 }}>
                Create System Administrator Account
              </h2>
              <p style={{ fontSize: 13, color: 'var(--ash)', marginBottom: 16 }}>
                This replaces the default factory credentials. Both your password and Authority PIN are irreversibly hashed with BCrypt before storage and can never be viewed in plaintext.
              </p>

              <div style={{
                display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px',
                borderRadius: 10, background: 'rgba(105, 64, 60, 0.08)',
                border: '1px solid rgba(105, 64, 60, 0.22)', marginBottom: 20,
                fontSize: 12, color: 'var(--charcoal)',
              }}>
                <Lock size={14} color="var(--copper-bronze)" />
                <span>Zero-Plaintext Guarantee: Passwords &amp; Authority PINs are BCrypt-hashed server-side and never displayed again.</span>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
                <div>
                  <label className="form-label">
                    Administrator Full Name *
                    {adminFullName.trim().length >= 3 && <span className="aqs-field-valid-dot"><Check size={10} /></span>}
                  </label>
                  <input
                    className="input"
                    placeholder="e.g., Rajesh Kulkarni"
                    value={adminFullName}
                    onChange={(e) => setAdminFullName(e.target.value)}
                  />
                </div>
                <div>
                  <label className="form-label">
                    Administrator Username *
                    {adminUsername.trim().length >= 3 && <span className="aqs-field-valid-dot"><Check size={10} /></span>}
                  </label>
                  <input
                    className="input"
                    placeholder="e.g., rajesh.admin"
                    value={adminUsername}
                    onChange={(e) => setAdminUsername(e.target.value)}
                  />
                </div>
                <div>
                  <label className="form-label">
                    Administrator Email *
                    {EMAIL_REGEX.test(adminEmail.trim()) && <span className="aqs-field-valid-dot"><Check size={10} /></span>}
                  </label>
                  <input
                    type="email"
                    className="input"
                    placeholder="rajesh@customer-company.com"
                    value={adminEmail}
                    onChange={(e) => setAdminEmail(e.target.value)}
                  />
                </div>
                <div>
                  <label className="form-label">Phone (Optional, 10 digits)</label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{
                      padding: '8px 10px', borderRadius: 8, background: 'var(--bone-white)',
                      border: '1px solid var(--border-subtle)', fontSize: 13, color: 'var(--ash)',
                      fontWeight: 500, flexShrink: 0,
                    }}>+91</span>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      className="input"
                      placeholder="10-digit mobile number"
                      value={adminPhone}
                      onChange={(e) => setAdminPhone(sanitizePhone10(e.target.value))}
                    />
                  </div>
                </div>
                <div>
                  <label className="form-label">New Password * (min 8 chars, no emojis)</label>
                  <div style={{ position: 'relative' }}>
                    <input
                      type={showAdminPw ? 'text' : 'password'}
                      className="input"
                      style={{ paddingRight: 38 }}
                      placeholder="Letters, numbers & symbols"
                      value={adminPassword}
                      onBeforeInput={blockNonAsciiBeforeInput}
                      onPaste={(e) => handleAsciiPasswordPaste(e, adminPassword, setAdminPassword)}
                      onChange={(e) => setAdminPassword(sanitizeAsciiPassword(e.target.value))}
                    />
                    <button
                      type="button"
                      onClick={() => setShowAdminPw((v) => !v)}
                      style={{
                        position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)',
                        background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ash)',
                      }}
                    >
                      {showAdminPw ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                  {adminPassword ? (
                    <div style={{ marginTop: 6 }}>
                      <div style={{ height: 4, borderRadius: 2, background: 'var(--border-subtle)', overflow: 'hidden' }}>
                        <div style={{ width: `${pwStrength.pct}%`, height: '100%', background: pwStrength.color, transition: 'width 0.25s ease, background-color 0.25s ease' }} />
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4, gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 11, color: pwStrength.color, fontWeight: 600 }}>{pwStrength.label}</span>
                        <div style={{ display: 'flex', gap: 6, fontSize: 10.5 }}>
                          {[
                            { ok: adminPassword.length >= 8, text: '8+ chars' },
                            { ok: /[A-Z]/.test(adminPassword), text: 'A-Z' },
                            { ok: /\d/.test(adminPassword), text: '0-9' },
                            { ok: /[^A-Za-z0-9]/.test(adminPassword), text: 'Symbol' },
                          ].map((rule) => (
                            <span
                              key={rule.text}
                              style={{
                                color: rule.ok ? '#1E6F4E' : 'var(--ash)',
                                fontWeight: rule.ok ? 600 : 400,
                                transition: 'color 0.2s ease',
                              }}
                            >
                              {rule.text}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <span style={{ fontSize: 11, color: 'var(--ash)', marginTop: 4, display: 'inline-block' }}>
                      Letters, numbers, and symbols allowed (no spaces or emojis).
                    </span>
                  )}
                </div>
                <div>
                  <label className="form-label">
                    Confirm Password *
                    {adminConfirmPassword.length > 0 && adminPassword === adminConfirmPassword && (
                      <span className="aqs-field-valid-dot"><Check size={10} /></span>
                    )}
                  </label>
                  <input
                    type={showAdminPw ? 'text' : 'password'}
                    className="input"
                    placeholder="Re-enter password"
                    value={adminConfirmPassword}
                    onBeforeInput={blockNonAsciiBeforeInput}
                    onPaste={(e) => handleAsciiPasswordPaste(e, adminConfirmPassword, setAdminConfirmPassword)}
                    onChange={(e) => setAdminConfirmPassword(sanitizeAsciiPassword(e.target.value))}
                  />
                </div>
                <div>
                  <label className="form-label">NC Clearance Authority PIN (Optional, Hashed)</label>
                  <input
                    type="password"
                    className="input"
                    placeholder="e.g., 4-8 digit PIN"
                    value={adminPin}
                    onChange={(e) => setAdminPin(e.target.value)}
                  />
                </div>
                <div>
                  <label className="form-label">RFID / NFC Card UID (Optional — Tap Card)</label>
                  <input
                    className="input"
                    placeholder="Click here and tap RFID card"
                    value={adminNfc}
                    onChange={(e) => setAdminNfc(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 28 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}
                  onClick={() => { setError(''); setStep(1); }}
                >
                  <ArrowLeft size={15} /> Back
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}
                  onClick={() => { if (validateStep2()) setStep(3); }}
                >
                  Continue to Initial Team <ArrowRight size={15} />
                </button>
              </div>
            </div>
          )}

          {/* STEP 3: INITIAL TEAM / EMPLOYEES */}
          {step === 3 && (
            <div key="step-3" className="aqs-step-panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 18 }}>
                <div>
                  <h2 style={{ fontSize: 17, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 4 }}>
                    Onboard Initial Employees (Optional)
                  </h2>
                  <p style={{ fontSize: 13, color: 'var(--ash)' }}>
                    Add your first supervisors, quality inspectors, or shop-floor operators. You can also add or edit users anytime later in Settings &rarr; Users.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}
                  onClick={addEmployeeRow}
                >
                  <Plus size={14} /> Add Employee
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {employees.map((emp, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: 16, borderRadius: 12,
                      background: 'var(--bone-white)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--charcoal)' }}>
                        Employee #{idx + 1}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeEmployeeRow(idx)}
                        style={{
                          background: 'none', border: 'none', cursor: 'pointer',
                          color: 'var(--ash)', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12,
                        }}
                      >
                        <Trash2 size={13} /> Remove
                      </button>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
                      <input
                        className="input"
                        placeholder="Full Name"
                        value={emp.fullName}
                        onChange={(e) => updateEmployee(idx, 'fullName', e.target.value)}
                      />
                      <input
                        className="input"
                        placeholder="Username"
                        value={emp.username}
                        onChange={(e) => updateEmployee(idx, 'username', e.target.value)}
                      />
                      <input
                        type="email"
                        className="input"
                        placeholder="Email Address"
                        value={emp.email}
                        onChange={(e) => updateEmployee(idx, 'email', e.target.value)}
                      />
                      <select
                        className="input"
                        value={emp.role}
                        onChange={(e) => updateEmployee(idx, 'role', e.target.value)}
                      >
                        <option value="WORKER">Shop-Floor Operator</option>
                        <option value="QUALITY_INSPECTOR">Quality Inspector</option>
                        <option value="SUPERVISOR">Supervisor</option>
                        <option value="VIEWER">Viewer</option>
                        <option value="ADMIN">Admin</option>
                      </select>
                      <input
                        type="password"
                        className="input"
                        placeholder="Password (min 6, no emojis)"
                        value={emp.password}
                        onBeforeInput={blockNonAsciiBeforeInput}
                        onPaste={(e) =>
                          handleAsciiPasswordPaste(e, emp.password, (next) => updateEmployee(idx, 'password', next))
                        }
                        onChange={(e) => updateEmployee(idx, 'password', sanitizeAsciiPassword(e.target.value))}
                      />
                      <input
                        className="input"
                        placeholder="RFID Card UID (Optional)"
                        value={emp.nfcUid || ''}
                        onChange={(e) => updateEmployee(idx, 'nfcUid', e.target.value)}
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 28 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}
                  onClick={() => { setError(''); setStep(2); }}
                >
                  <ArrowLeft size={15} /> Back
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={submitting}
                  onClick={handleCompleteSetup}
                >
                  {submitting ? 'Completing Setup...' : 'Complete Setup & Lock Portal'}
                </button>
              </div>
            </div>
          )}

          {/* STEP 4: COMPLETION SUMMARY */}
          {step === 4 && summary && (
            <div key="step-4" className="aqs-step-panel" style={{ textAlign: 'center', padding: '16px 8px' }}>
              <div className="aqs-check-pop" style={{
                width: 56, height: 56, borderRadius: 16, margin: '0 auto 16px',
                background: 'rgba(30, 111, 78, 0.12)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
                <CheckCircle2 size={28} color="#1E6F4E" />
              </div>
              <h2 style={{ fontSize: 21, fontWeight: 600, color: 'var(--charcoal)', marginBottom: 6 }}>
                AQS-Vision System Initialized
              </h2>
              <p style={{ fontSize: 13, color: 'var(--ash)', marginBottom: 24 }}>
                The onboarding portal is now permanently locked and all credentials are securely hashed with BCrypt.
              </p>

              <div style={{
                textAlign: 'left', maxWidth: 460, margin: '0 auto 28px',
                padding: 18, borderRadius: 12, background: 'var(--bone-white)',
                border: '1px solid var(--border-subtle)', fontSize: 13,
                display: 'grid', gap: 8,
              }}>
                <div><strong>Customer:</strong> {summary.companyName}{summary.plantName ? ` (${summary.plantName})` : ''}</div>
                <div><strong>System Admin Username:</strong> {summary.adminUsername}</div>
                <div><strong>System Admin Email:</strong> {summary.adminEmail}</div>
                <div><strong>Initial Employees Created:</strong> {summary.employeesCreated}</div>
              </div>

              <button
                type="button"
                className="btn btn-primary"
                style={{ minWidth: 220 }}
                onClick={() => navigate('/login', { replace: true })}
              >
                Proceed to Sign In
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
