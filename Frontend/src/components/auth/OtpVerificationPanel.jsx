import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, Mail, RefreshCw, ShieldCheck } from 'lucide-react';
import { Button } from '../common/index.js';

const OTP_DIGITS = 6;

const formatCountdown = (seconds) => {
  const safe = Math.max(0, Number(seconds) || 0);
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
};

export const OtpVerificationPanel = ({
  maskedEmail,
  accountType = 'user',
  initialExpirySeconds = 300,
  initialCooldownSeconds = 60,
  isVerifying = false,
  isResending = false,
  serverError = '',
  statusMessage = '',
  onVerify,
  onResend,
  onBack,
}) => {
  const [digits, setDigits] = useState(Array(OTP_DIGITS).fill(''));
  const [expiresRemaining, setExpiresRemaining] = useState(initialExpirySeconds);
  const [cooldownRemaining, setCooldownRemaining] = useState(initialCooldownSeconds);
  const [localError, setLocalError] = useState('');
  const inputRefs = useRef([]);

  useEffect(() => {
    setExpiresRemaining(initialExpirySeconds);
  }, [initialExpirySeconds]);

  useEffect(() => {
    setCooldownRemaining(initialCooldownSeconds);
  }, [initialCooldownSeconds]);

  useEffect(() => {
    inputRefs.current[0]?.focus();
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      setExpiresRemaining((prev) => (prev > 0 ? prev - 1 : 0));
      setCooldownRemaining((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const codeValue = digits.join('');
  const isExpired = expiresRemaining <= 0;

  const updateDigitAt = (index, rawValue) => {
    setLocalError('');
    const cleaned = String(rawValue || '').replace(/\D/g, '');
    if (!cleaned) {
      setDigits((prev) => {
        const next = [...prev];
        next[index] = '';
        return next;
      });
      return;
    }

    if (cleaned.length > 1) {
      const nextDigits = [...digits];
      for (let offset = 0; offset < cleaned.length && index + offset < OTP_DIGITS; offset += 1) {
        nextDigits[index + offset] = cleaned[offset];
      }
      setDigits(nextDigits);
      const targetFocus = Math.min(OTP_DIGITS - 1, index + cleaned.length);
      inputRefs.current[targetFocus]?.focus();
      return;
    }

    setDigits((prev) => {
      const next = [...prev];
      next[index] = cleaned;
      return next;
    });
    if (index < OTP_DIGITS - 1) {
      inputRefs.current[index + 1]?.focus();
    }
  };

  const handleKeyDown = (index, e) => {
    if (e.key === 'Backspace') {
      if (!digits[index] && index > 0) {
        e.preventDefault();
        setDigits((prev) => {
          const next = [...prev];
          next[index - 1] = '';
          return next;
        });
        inputRefs.current[index - 1]?.focus();
      }
    } else if (e.key === 'ArrowLeft' && index > 0) {
      e.preventDefault();
      inputRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowRight' && index < OTP_DIGITS - 1) {
      e.preventDefault();
      inputRefs.current[index + 1]?.focus();
    }
  };

  const handlePaste = (e) => {
    const pasted = (e.clipboardData?.getData('text') || '').replace(/\D/g, '').slice(0, OTP_DIGITS);
    if (!pasted) return;
    e.preventDefault();
    setLocalError('');
    const filled = Array(OTP_DIGITS)
      .fill('')
      .map((_, i) => pasted[i] || '');
    setDigits(filled);
    const focusIdx = Math.min(OTP_DIGITS - 1, Math.max(0, pasted.length - 1));
    inputRefs.current[focusIdx]?.focus();
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (isVerifying) return;
    if (isExpired) {
      setLocalError('Verification code expired. Please request a new OTP.');
      return;
    }
    if (codeValue.length !== OTP_DIGITS) {
      setLocalError(`Enter all ${OTP_DIGITS} digits from your email.`);
      return;
    }
    onVerify?.(codeValue);
  };

  const handleResendClick = async () => {
    if (cooldownRemaining > 0 || isResending) return;
    setLocalError('');
    const ok = await onResend?.();
    if (ok) {
      setDigits(Array(OTP_DIGITS).fill(''));
      inputRefs.current[0]?.focus();
    }
  };

  const displayedError = localError || serverError;

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4">
      <div className="rounded-2xl border border-[#E2E6ED] bg-[#F5F6F8] p-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FFC928] text-[#17243A]">
            <Mail className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold uppercase tracking-wide text-[#687386]">
              {accountType === 'captain' ? 'Captain Email Verification' : 'Passenger Email Verification'}
            </p>
            <p className="mt-0.5 text-sm text-[#17243A]">
              Enter the 6-digit code sent to{' '}
              <span className="font-bold">{maskedEmail}</span>
            </p>
          </div>
        </div>

        <div className="mt-3 flex items-center justify-between border-t border-[#E2E6ED] pt-2.5 text-xs">
          <span className="text-[#687386]">Code validity</span>
          <span
            className={`font-bold tabular-nums ${
              isExpired ? 'text-[#DC4545]' : 'text-[#17243A]'
            }`}
          >
            {isExpired ? 'Expired (00:00)' : `Expires in ${formatCountdown(expiresRemaining)}`}
          </span>
        </div>
      </div>

      {accountType === 'captain' && (
        <div className="flex items-start gap-2.5 rounded-xl border border-[#17243A]/15 bg-[#17243A]/5 px-3.5 py-2.5 text-xs text-[#17243A]">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#17243A]" aria-hidden="true" />
          <span>
            Verifying your email activates login access. Driver identity and vehicle document onboarding remain a separate verification step.
          </span>
        </div>
      )}

      {statusMessage && !displayedError && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-[#16A36A]/30 bg-[#16A36A]/10 px-3.5 py-2.5 text-sm font-medium text-[#16A36A]"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{statusMessage}</span>
        </div>
      )}

      {displayedError && (
        <div
          role="alert"
          className="rounded-xl border border-[#DC4545]/30 bg-[#DC4545]/10 px-3.5 py-2.5 text-sm font-medium text-[#DC4545]"
        >
          {displayedError}
        </div>
      )}

      <div>
        <label className="mb-2 block text-sm font-semibold text-[#17243A]">
          6-digit verification code
        </label>
        <div
          className="grid grid-cols-6 gap-2 sm:gap-2.5"
          onPaste={handlePaste}
          role="group"
          aria-label="Email verification code digits"
        >
          {digits.map((digit, index) => (
            <input
              key={index}
              ref={(el) => {
                inputRefs.current[index] = el;
              }}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={6}
              autoComplete={index === 0 ? 'one-time-code' : 'off'}
              aria-label={`Verification digit ${index + 1} of ${OTP_DIGITS}`}
              value={digit}
              onChange={(e) => updateDigitAt(index, e.target.value)}
              onKeyDown={(e) => handleKeyDown(index, e)}
              disabled={isVerifying}
              className={`min-h-[52px] w-full rounded-xl border bg-[#F5F6F8] text-center text-xl font-extrabold text-[#17243A] transition focus:bg-white focus:outline-none focus:ring-2 ${
                displayedError
                  ? 'border-[#DC4545] focus:ring-[#DC4545]/25'
                  : 'border-[#E2E6ED] focus:border-[#17243A] focus:ring-[#FFC928]/50'
              }`}
            />
          ))}
        </div>
        <p className="mt-1.5 text-xs text-[#687386]">
          Tip: You can paste the full 6-digit code directly from your email.
        </p>
      </div>

      <Button
        type="submit"
        fullWidth
        size="lg"
        loading={isVerifying}
        disabled={isExpired || codeValue.length !== OTP_DIGITS}
      >
        {isVerifying ? 'Verifying & Activating...' : 'Verify & Activate Account'}
      </Button>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between pt-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={isVerifying}
          onClick={onBack}
          leftIcon={<ArrowLeft className="h-4 w-4" />}
        >
          Edit registration details
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          loading={isResending}
          disabled={cooldownRemaining > 0 || isVerifying || isResending}
          onClick={handleResendClick}
          leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
        >
          {cooldownRemaining > 0
            ? `Resend OTP in ${cooldownRemaining}s`
            : 'Resend OTP'}
        </Button>
      </div>
    </form>
  );
};
