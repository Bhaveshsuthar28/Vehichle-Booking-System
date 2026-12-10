import { useContext, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Car, Mail, Phone, User } from 'lucide-react';
import { UserDataContext } from '../context/UserDataContext.jsx';
import { AuthShell } from '../components/layout/AuthShell.jsx';
import { Button, Input, PasswordInput, useToast } from '../components/common/index.js';
import { OtpVerificationPanel } from '../components/auth/OtpVerificationPanel.jsx';
import {
  USER_TOKEN_KEY,
  authService,
  getApiErrorMessage,
} from '../services/api.js';
import { isValidEmail } from '../utils/ride.utils.js';

const PENDING_USER_OTP_KEY = 'ridemesh_pending_otp_user';
const PHONE_PATTERN = /^[+\d\s()-]{7,20}$/;

const readStoredPending = () => {
  try {
    const raw = sessionStorage.getItem(PENDING_USER_OTP_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

export const UserSignUp = () => {
  const [firstname, setFirstname] = useState('');
  const [lastname, setLastname] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [otpError, setOtpError] = useState('');
  const [otpStatus, setOtpStatus] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isVerifyingOtp, setIsVerifyingOtp] = useState(false);
  const [isResendingOtp, setIsResendingOtp] = useState(false);
  const [pendingOtp, setPendingOtp] = useState(() => readStoredPending());

  const { setuser } = useContext(UserDataContext);
  const navigate = useNavigate();
  const toast = useToast();

  // Restore non-sensitive pending verification state cleanly across page refresh
  useEffect(() => {
    const stored = readStoredPending();
    if (!stored?.pendingToken) return undefined;

    let active = true;
    authService
      .getEmailVerificationStatus(stored.pendingToken)
      .then((res) => {
        if (!active) return;
        const data = res.data;
        if (!data || (!data.pending && !data.expired)) {
          sessionStorage.removeItem(PENDING_USER_OTP_KEY);
          setPendingOtp(null);
          return;
        }
        setPendingOtp({
          pendingToken: stored.pendingToken,
          maskedEmail: data.maskedEmail || stored.maskedEmail,
          expiresInSeconds: data.secondsRemaining ?? 0,
          cooldownSeconds: data.cooldownRemainingSeconds ?? 0,
        });
      })
      .catch(() => {
        if (active) {
          sessionStorage.removeItem(PENDING_USER_OTP_KEY);
          setPendingOtp(null);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  const validate = () => {
    const errors = {};
    if (firstname.trim().length < 3) {
      errors.firstname = 'First name must be at least 3 characters.';
    }
    if (lastname.trim().length < 3) {
      errors.lastname = 'Last name must be at least 3 characters.';
    }
    if (!email.trim()) {
      errors.email = 'Email address is required.';
    } else if (!isValidEmail(email)) {
      errors.email = 'Enter a valid email address.';
    }
    if (phone.trim() && !PHONE_PATTERN.test(phone.trim())) {
      errors.phone = 'Enter a valid phone number (7–20 digits).';
    }
    if (password.length < 6) {
      errors.password = 'Password must be at least 6 characters.';
    }
    if (confirmPassword !== password) {
      errors.confirmPassword = 'Passwords do not match.';
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const SubmitHandler = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    setServerError('');
    setOtpError('');
    if (!validate()) return;

    setIsSubmitting(true);
    try {
      const response = await authService.userRegister({
        fullname: {
          firstname: firstname.trim(),
          lastname: lastname.trim(),
        },
        email: email.trim(),
        ...(phone.trim() ? { phone: phone.trim() } : {}),
        password,
        confirmPassword,
      });

      const data = response.data;
      if (data?.pendingToken) {
        const sessionMeta = {
          pendingToken: data.pendingToken,
          maskedEmail: data.maskedEmail,
          expiresInSeconds: data.expiresInSeconds ?? 300,
          cooldownSeconds: data.resendCooldownSeconds ?? 60,
        };
        sessionStorage.setItem(PENDING_USER_OTP_KEY, JSON.stringify(sessionMeta));
        setPendingOtp(sessionMeta);
        setOtpStatus('Verification code sent to your email.');
        toast.success(`OTP sent to ${data.maskedEmail}`);
      }
    } catch (error) {
      const msg = getApiErrorMessage(error, 'Failed to send verification email.');
      setServerError(msg);
      toast.error(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleVerifyOtp = async (otpCode) => {
    if (!pendingOtp?.pendingToken || isVerifyingOtp) return;
    setOtpError('');
    setIsVerifyingOtp(true);
    try {
      const res = await authService.verifyEmailOtp({
        pendingToken: pendingOtp.pendingToken,
        otp: otpCode,
      });
      const data = res.data;
      sessionStorage.removeItem(PENDING_USER_OTP_KEY);
      localStorage.setItem(USER_TOKEN_KEY, data.token);
      setuser(data.user);
      toast.success('Email verified! Welcome to RideMesh.');
      navigate('/home', { replace: true });
    } catch (error) {
      const attemptsLeft = error?.response?.data?.details?.attemptsRemaining;
      let msg = getApiErrorMessage(error, 'Verification failed.');
      if (typeof attemptsLeft === 'number' && attemptsLeft > 0) {
        msg = `${msg} (${attemptsLeft} attempt${attemptsLeft === 1 ? '' : 's'} remaining)`;
      }
      setOtpError(msg);
      toast.error(msg);
    } finally {
      setIsVerifyingOtp(false);
    }
  };

  const handleResendOtp = async () => {
    if (!pendingOtp?.pendingToken || isResendingOtp) return false;
    setOtpError('');
    setIsResendingOtp(true);
    try {
      const res = await authService.resendEmailOtp(pendingOtp.pendingToken);
      const data = res.data;
      const updatedMeta = {
        pendingToken: pendingOtp.pendingToken,
        maskedEmail: data.maskedEmail || pendingOtp.maskedEmail,
        expiresInSeconds: data.expiresInSeconds ?? 300,
        cooldownSeconds: data.resendCooldownSeconds ?? 60,
      };
      sessionStorage.setItem(PENDING_USER_OTP_KEY, JSON.stringify(updatedMeta));
      setPendingOtp(updatedMeta);
      setOtpStatus('New verification code sent to your email.');
      toast.success('Verification code resent.');
      return true;
    } catch (error) {
      const msg = getApiErrorMessage(error, 'Could not resend verification code.');
      setOtpError(msg);
      toast.error(msg);
      return false;
    } finally {
      setIsResendingOtp(false);
    }
  };

  const handleBackToForm = () => {
    sessionStorage.removeItem(PENDING_USER_OTP_KEY);
    setPendingOtp(null);
    setOtpError('');
    setOtpStatus('');
  };

  return (
    <AuthShell
      title={pendingOtp ? 'Verify Your Email' : 'Create Passenger Account'}
      subtitle={
        pendingOtp
          ? 'Complete your Passenger registration by entering your 6-digit email code.'
          : 'Join RideMesh to book quick, reliable rides.'
      }
      footerSlot={
        <Link to="/captain-signup" className="block">
          <Button
            variant="secondary"
            fullWidth
            leftIcon={<Car className="h-4 w-4 text-[#FFC928]" />}
          >
            Join as a Captain instead
          </Button>
        </Link>
      }
    >
      {pendingOtp ? (
        <OtpVerificationPanel
          maskedEmail={pendingOtp.maskedEmail}
          accountType="user"
          initialExpirySeconds={pendingOtp.expiresInSeconds}
          initialCooldownSeconds={pendingOtp.cooldownSeconds}
          isVerifying={isVerifyingOtp}
          isResending={isResendingOtp}
          serverError={otpError}
          statusMessage={otpStatus}
          onVerify={handleVerifyOtp}
          onResend={handleResendOtp}
          onBack={handleBackToForm}
        />
      ) : (
        <form onSubmit={SubmitHandler} noValidate className="space-y-4">
          {serverError && (
            <div
              role="alert"
              className="rounded-xl border border-[#DC4545]/30 bg-[#DC4545]/10 px-3.5 py-2.5 text-sm font-medium text-[#DC4545]"
            >
              {serverError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="First name"
              type="text"
              autoComplete="given-name"
              required
              placeholder="Aarav"
              leftIcon={<User className="h-4 w-4" />}
              value={firstname}
              error={fieldErrors.firstname}
              onChange={(e) => {
                setFirstname(e.target.value);
                if (fieldErrors.firstname) setFieldErrors((p) => ({ ...p, firstname: '' }));
              }}
            />
            <Input
              label="Last name"
              type="text"
              autoComplete="family-name"
              required
              placeholder="Sharma"
              value={lastname}
              error={fieldErrors.lastname}
              onChange={(e) => {
                setLastname(e.target.value);
                if (fieldErrors.lastname) setFieldErrors((p) => ({ ...p, lastname: '' }));
              }}
            />
          </div>

          <Input
            label="Email address"
            type="email"
            autoComplete="email"
            inputMode="email"
            required
            placeholder="you@example.com"
            leftIcon={<Mail className="h-4 w-4" />}
            value={email}
            error={fieldErrors.email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (fieldErrors.email) setFieldErrors((p) => ({ ...p, email: '' }));
            }}
          />

          <Input
            label="Phone number (optional)"
            type="tel"
            autoComplete="tel"
            inputMode="tel"
            placeholder="+91 98765 43210"
            leftIcon={<Phone className="h-4 w-4" />}
            value={phone}
            error={fieldErrors.phone}
            onChange={(e) => {
              setPhone(e.target.value);
              if (fieldErrors.phone) setFieldErrors((p) => ({ ...p, phone: '' }));
            }}
          />

          <PasswordInput
            label="Password"
            autoComplete="new-password"
            required
            placeholder="Minimum 6 characters"
            value={password}
            error={fieldErrors.password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (fieldErrors.password) setFieldErrors((p) => ({ ...p, password: '' }));
            }}
          />

          <PasswordInput
            label="Confirm password"
            autoComplete="new-password"
            required
            placeholder="Re-enter password"
            value={confirmPassword}
            error={fieldErrors.confirmPassword}
            onChange={(e) => {
              setConfirmPassword(e.target.value);
              if (fieldErrors.confirmPassword) {
                setFieldErrors((p) => ({ ...p, confirmPassword: '' }));
              }
            }}
          />

          <Button type="submit" fullWidth size="lg" loading={isSubmitting}>
            {isSubmitting ? 'Sending verification code...' : 'Continue & Verify Email'}
          </Button>

          <p className="text-center text-xs text-[#687386]">
            By signing up, you agree to our{' '}
            <Link to="/legal" className="font-semibold text-[#17243A] underline">
              Terms &amp; Privacy Policy
            </Link>
            .
          </p>

          <p className="pt-1 text-center text-sm text-[#687386]">
            Already have an account?{' '}
            <Link to="/user-login" className="font-bold text-[#17243A] underline">
              Sign in
            </Link>
          </p>
        </form>
      )}
    </AuthShell>
  );
};
