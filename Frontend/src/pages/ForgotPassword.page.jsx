import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, KeyRound, Mail, ShieldCheck } from 'lucide-react';
import { AuthShell } from '../components/layout/AuthShell.jsx';
import {
  Button,
  Input,
  PasswordInput,
  useToast,
} from '../components/common/index.js';
import { authService, getApiErrorMessage } from '../services/api.js';
import { isValidEmail } from '../utils/ride.utils.js';

export const ForgotPassword = () => {
  const [step, setStep] = useState(1); // 1: request OTP, 2: verify OTP, 3: set new password
  const [accountType, setAccountType] = useState('user');
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [resetAuthorizationToken, setResetAuthorizationToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [infoMessage, setInfoMessage] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const navigate = useNavigate();
  const toast = useToast();

  const handleRequestOtp = async (e) => {
    e.preventDefault();
    setError('');
    if (!isValidEmail(email)) {
      setError('Enter a valid registered email address.');
      return;
    }
    setIsSubmitting(true);
    try {
      const res = await authService.forgotPassword({
        email: email.trim(),
        accountType,
      });
      setInfoMessage(
        res.data?.message ||
          'If an active account matches that email, a 6-digit password reset code has been sent.'
      );
      toast.success('Password reset instructions sent if account exists.');
      setStep(2);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to initiate password reset right now.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    setError('');
    if (!/^\d{6}$/.test(otp.trim())) {
      setError('Enter the 6-digit verification code sent to your email.');
      return;
    }
    setIsSubmitting(true);
    try {
      const res = await authService.verifyResetOtp({
        email: email.trim(),
        accountType,
        otp: otp.trim(),
      });
      setResetAuthorizationToken(res.data?.resetAuthorizationToken || '');
      setInfoMessage('Verification code confirmed. Set a new password below.');
      setStep(3);
    } catch (err) {
      const attemptsLeft = err?.response?.data?.details?.attemptsRemaining;
      let msg = getApiErrorMessage(err, 'Invalid or expired reset code.');
      if (typeof attemptsLeft === 'number' && attemptsLeft > 0) {
        msg = `${msg} (${attemptsLeft} attempt${attemptsLeft === 1 ? '' : 's'} remaining)`;
      }
      setError(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResetPassword = async (e) => {
    e.preventDefault();
    setError('');
    if (newPassword.length < 6) {
      setError('New password must be at least 6 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Password confirmation does not match.');
      return;
    }
    setIsSubmitting(true);
    try {
      const res = await authService.resetPassword({
        resetAuthorizationToken,
        newPassword,
        confirmPassword,
      });
      toast.success(res.data?.message || 'Password updated. Please sign in.');
      navigate(accountType === 'captain' ? '/captain-login' : '/user-login', { replace: true });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Could not reset password. Please try again.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthShell
      title="Reset Password"
      subtitle="Verify your registered email with a 6-digit code to set a new password."
    >
      <div className="space-y-4">
        {step === 1 && (
          <div
            className="grid grid-cols-2 gap-2 rounded-xl bg-[#F5F6F8] p-1"
            role="group"
            aria-label="Account role"
          >
            {[
              { id: 'user', label: 'Passenger' },
              { id: 'captain', label: 'Captain' },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setAccountType(opt.id)}
                className={`min-h-[40px] rounded-lg text-xs font-bold transition ${
                  accountType === opt.id
                    ? 'bg-[#17243A] text-white'
                    : 'text-[#687386] hover:text-[#17243A]'
                }`}
              >
                {opt.label} Account
              </button>
            ))}
          </div>
        )}

        {infoMessage && (
          <div className="rounded-xl border border-[#16A36A]/30 bg-[#16A36A]/10 px-3.5 py-2.5 text-xs font-medium text-[#17243A]">
            {infoMessage}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-[#DC4545]/30 bg-[#DC4545]/10 px-3.5 py-2.5 text-sm font-medium text-[#DC4545]"
          >
            {error}
          </div>
        )}

        {step === 1 && (
          <form onSubmit={handleRequestOtp} noValidate className="space-y-4">
            <Input
              label="Registered email"
              type="email"
              placeholder="you@example.com"
              leftIcon={<Mail className="h-4 w-4" />}
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (error) setError('');
              }}
            />

            <Button type="submit" fullWidth loading={isSubmitting}>
              Send Reset Code
            </Button>
          </form>
        )}

        {step === 2 && (
          <form onSubmit={handleVerifyOtp} noValidate className="space-y-4">
            <Input
              label="6-digit reset OTP"
              type="text"
              inputMode="numeric"
              maxLength={6}
              placeholder="123456"
              leftIcon={<ShieldCheck className="h-4 w-4" />}
              value={otp}
              onChange={(e) => {
                setOtp(e.target.value.replace(/\D/g, '').slice(0, 6));
                if (error) setError('');
              }}
            />

            <Button type="submit" fullWidth loading={isSubmitting}>
              Verify Reset Code
            </Button>
            <Button
              type="button"
              variant="ghost"
              fullWidth
              onClick={() => {
                setStep(1);
                setOtp('');
                setError('');
              }}
            >
              Use another email
            </Button>
          </form>
        )}

        {step === 3 && (
          <form onSubmit={handleResetPassword} noValidate className="space-y-4">
            <PasswordInput
              label="New password"
              placeholder="Minimum 6 characters"
              value={newPassword}
              onChange={(e) => {
                setNewPassword(e.target.value);
                if (error) setError('');
              }}
            />
            <PasswordInput
              label="Confirm new password"
              placeholder="Re-enter new password"
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                if (error) setError('');
              }}
            />
            <Button
              type="submit"
              fullWidth
              loading={isSubmitting}
              leftIcon={<KeyRound className="h-4 w-4" />}
            >
              Update Password
            </Button>
          </form>
        )}

        <div className="flex items-center justify-between pt-2 text-sm">
          <Link
            to="/user-login"
            className="inline-flex items-center gap-1.5 font-semibold text-[#17243A] hover:underline"
          >
            <ArrowLeft className="h-4 w-4" />
            Passenger Login
          </Link>
          <Link
            to="/captain-login"
            className="font-semibold text-[#687386] hover:text-[#17243A] hover:underline"
          >
            Captain Login
          </Link>
        </div>
      </div>
    </AuthShell>
  );
};
