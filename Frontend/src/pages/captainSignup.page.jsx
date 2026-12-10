import { useContext, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CheckCircle2, Mail, Phone, ShieldAlert, User } from 'lucide-react';
import { CaptainDataContext } from '../context/UserDataContext.jsx';
import { AuthShell } from '../components/layout/AuthShell.jsx';
import { Button, Input, PasswordInput, useToast } from '../components/common/index.js';
import { OtpVerificationPanel } from '../components/auth/OtpVerificationPanel.jsx';
import {
  CAPTAIN_TOKEN_KEY,
  authService,
  getApiErrorMessage,
  vehicleService,
} from '../services/api.js';
import { isValidEmail } from '../utils/ride.utils.js';
import {
  VEHICLE_CAPACITY_MAP,
  normalizeVehicleRegistration,
  validateIndianVehicleRegistration,
} from '../utils/indiaVehicleValidation.js';

const PENDING_CAPTAIN_OTP_KEY = 'ridemesh_pending_otp_captain';
const PHONE_PATTERN = /^[+\d\s()-]{7,20}$/;

const readStoredPending = () => {
  try {
    const raw = sessionStorage.getItem(PENDING_CAPTAIN_OTP_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

export const CaptainSignUp = () => {
  const storedInitial = readStoredPending();
  const [step, setStep] = useState(storedInitial?.pendingToken ? 3 : 1);
  const [firstname, setFirstname] = useState('');
  const [lastname, setLastname] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [vehicleColor, setVehicleColor] = useState('');
  const [plate, setPlate] = useState('');
  const [capacity, setCapacity] = useState('');
  const [vehicleType, setVehicleType] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [otpError, setOtpError] = useState('');
  const [otpStatus, setOtpStatus] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isVerifyingOtp, setIsVerifyingOtp] = useState(false);
  const [isResendingOtp, setIsResendingOtp] = useState(false);
  const [pendingOtp, setPendingOtp] = useState(storedInitial);
  const [plateValidation, setPlateValidation] = useState(null);
  const [isCheckingPlate, setIsCheckingPlate] = useState(false);

  const { setCaptain } = useContext(CaptainDataContext);
  const navigate = useNavigate();
  const toast = useToast();

  // Restore non-sensitive pending OTP verification across browser refresh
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
          sessionStorage.removeItem(PENDING_CAPTAIN_OTP_KEY);
          setPendingOtp(null);
          setStep(1);
          return;
        }
        setPendingOtp({
          pendingToken: stored.pendingToken,
          maskedEmail: data.maskedEmail || stored.maskedEmail,
          expiresInSeconds: data.secondsRemaining ?? 0,
          cooldownSeconds: data.cooldownRemainingSeconds ?? 0,
        });
        setStep(3);
      })
      .catch(() => {
        if (active) {
          sessionStorage.removeItem(PENDING_CAPTAIN_OTP_KEY);
          setPendingOtp(null);
          setStep(1);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  const validateStep1 = () => {
    const errors = {};
    if (firstname.trim().length < 3) errors.firstname = 'Min 3 characters required.';
    if (lastname.trim().length < 3) errors.lastname = 'Min 3 characters required.';
    if (!isValidEmail(email)) errors.email = 'Enter a valid email address.';
    if (phone.trim() && !PHONE_PATTERN.test(phone.trim())) {
      errors.phone = 'Enter a valid phone number (7–20 digits).';
    }
    if (password.length < 6) errors.password = 'Min 6 characters required.';
    if (confirmPassword !== password) errors.confirmPassword = 'Passwords do not match.';
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const validateStep2 = () => {
    const errors = {};
    if (vehicleColor.trim().length < 3) errors.vehicleColor = 'Min 3 characters required.';
    const plateCheck = validateIndianVehicleRegistration(plate);
    if (!plateCheck.valid) {
      errors.plate = plateCheck.message;
    } else if (plateValidation?.duplicateRegistered) {
      errors.plate = 'This vehicle registration number is already linked to another Captain account.';
    }
    if (!['car', 'bike', 'auto'].includes(vehicleType)) {
      errors.vehicleType = 'Select a vehicle type.';
    } else {
      const fixedCap = VEHICLE_CAPACITY_MAP[vehicleType];
      if (!fixedCap) errors.capacity = 'Invalid vehicle capacity.';
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const verifyPlateAvailability = async (rawValue) => {
    const localResult = validateIndianVehicleRegistration(rawValue);
    if (!localResult.valid) {
      setPlateValidation(localResult);
      return;
    }
    setIsCheckingPlate(true);
    try {
      const res = await vehicleService.validateRegistration(localResult.normalizedPlate, false);
      setPlateValidation(res.data);
      if (res.data?.duplicateRegistered) {
        setFieldErrors((p) => ({
          ...p,
          plate: 'This vehicle registration number is already registered.',
        }));
      }
    } catch {
      setPlateValidation(localResult);
    } finally {
      setIsCheckingPlate(false);
    }
  };

  const handleNextStep = () => {
    setServerError('');
    if (validateStep1()) {
      setStep(2);
    }
  };

  const SubmitHandler = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    setServerError('');

    if (step === 1) {
      handleNextStep();
      return;
    }

    if (!validateStep1()) {
      setStep(1);
      return;
    }
    if (!validateStep2()) return;

    setIsSubmitting(true);
    try {
      const response = await authService.captainRegister({
        fullname: {
          firstname: firstname.trim(),
          lastname: lastname.trim(),
        },
        email: email.trim(),
        ...(phone.trim() ? { phone: phone.trim() } : {}),
        password,
        confirmPassword,
          vehicle: {
          color: vehicleColor.trim(),
          plate: normalizeVehicleRegistration(plate),
          capacity: VEHICLE_CAPACITY_MAP[vehicleType] || Number(capacity),
          vehicleType,
        },
      });

      const data = response.data;
      if (data?.pendingToken) {
        const sessionMeta = {
          pendingToken: data.pendingToken,
          maskedEmail: data.maskedEmail,
          expiresInSeconds: data.expiresInSeconds ?? 300,
          cooldownSeconds: data.resendCooldownSeconds ?? 60,
        };
        sessionStorage.setItem(PENDING_CAPTAIN_OTP_KEY, JSON.stringify(sessionMeta));
        setPendingOtp(sessionMeta);
        setOtpError('');
        setOtpStatus('Verification code sent to your email.');
        setStep(3);
        toast.success(`OTP sent to ${data.maskedEmail}`);
      }
    } catch (error) {
      const msg = getApiErrorMessage(error, 'Failed to initiate captain registration.');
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
      sessionStorage.removeItem(PENDING_CAPTAIN_OTP_KEY);
      localStorage.setItem(CAPTAIN_TOKEN_KEY, data.token);
      setCaptain(data.captain);
      toast.success('Email verified! Captain account & vehicle registered.');
      navigate('/captain-home', { replace: true });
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
      sessionStorage.setItem(PENDING_CAPTAIN_OTP_KEY, JSON.stringify(updatedMeta));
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

  const handleBackFromOtp = () => {
    sessionStorage.removeItem(PENDING_CAPTAIN_OTP_KEY);
    setPendingOtp(null);
    setOtpError('');
    setOtpStatus('');
    setStep(2);
  };

  const titles = {
    1: 'Register as Captain',
    2: 'Vehicle Registration',
    3: 'Verify Captain Email',
  };
  const subtitles = {
    1: 'Step 1 of 3 — Enter your personal account details.',
    2: 'Step 2 of 3 — Register the vehicle you will drive.',
    3: 'Step 3 of 3 — Enter the 6-digit OTP sent to your email.',
  };

  return (
    <AuthShell
      title={titles[step] || titles[1]}
      subtitle={subtitles[step] || subtitles[1]}
      badgeText="Captain"
      footerSlot={
        <Link to="/user-signup" className="block">
          <Button
            variant="outline"
            fullWidth
            leftIcon={<User className="h-4 w-4" />}
          >
            Sign up as Passenger instead
          </Button>
        </Link>
      }
    >
      <div className="mb-5 flex gap-2" aria-label="Registration progress">
        <div className="h-1.5 flex-1 rounded-full bg-[#FFC928]" />
        <div
          className={`h-1.5 flex-1 rounded-full ${
            step >= 2 ? 'bg-[#FFC928]' : 'bg-[#E2E6ED]'
          }`}
        />
        <div
          className={`h-1.5 flex-1 rounded-full ${
            step >= 3 ? 'bg-[#FFC928]' : 'bg-[#E2E6ED]'
          }`}
        />
      </div>

      {step === 3 && pendingOtp ? (
        <OtpVerificationPanel
          maskedEmail={pendingOtp.maskedEmail}
          accountType="captain"
          initialExpirySeconds={pendingOtp.expiresInSeconds}
          initialCooldownSeconds={pendingOtp.cooldownSeconds}
          isVerifying={isVerifyingOtp}
          isResending={isResendingOtp}
          serverError={otpError}
          statusMessage={otpStatus}
          onVerify={handleVerifyOtp}
          onResend={handleResendOtp}
          onBack={handleBackFromOtp}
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

          {step === 1 ? (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="First name"
                  required
                  placeholder="Vikram"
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
                  required
                  placeholder="Patel"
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
                inputMode="email"
                required
                placeholder="captain@example.com"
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

              <Button
                type="button"
                fullWidth
                size="lg"
                onClick={handleNextStep}
                rightIcon={<ArrowRight className="h-4 w-4" />}
              >
                Continue to Vehicle Details
              </Button>
            </>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="Vehicle color"
                  required
                  placeholder="Yellow / White"
                  value={vehicleColor}
                  error={fieldErrors.vehicleColor}
                  onChange={(e) => {
                    setVehicleColor(e.target.value);
                    if (fieldErrors.vehicleColor) setFieldErrors((p) => ({ ...p, vehicleColor: '' }));
                  }}
                />

                <div>
                  <Input
                    label="Vehicle Registration Number"
                    required
                    placeholder="GJ01AB1234"
                    autoCapitalize="characters"
                    value={plate}
                    error={
                      fieldErrors.plate ||
                      (plateValidation && !plateValidation.valid ? plateValidation.message : '')
                    }
                    onBlur={() => {
                      if (plate.trim()) {
                        const normalized = normalizeVehicleRegistration(plate);
                        setPlate(normalized);
                        verifyPlateAvailability(normalized);
                      }
                    }}
                    onChange={(e) => {
                      const clean = e.target.value.toUpperCase().replace(/[^A-Z0-9\s-]/g, '');
                      setPlate(clean);
                      const live = clean.trim() ? validateIndianVehicleRegistration(clean) : null;
                      setPlateValidation(live);
                      if (fieldErrors.plate) setFieldErrors((p) => ({ ...p, plate: '' }));
                    }}
                  />
                  {isCheckingPlate && (
                    <p className="mt-1 text-xs font-medium text-[#687386]">
                      Checking Indian registration format & availability...
                    </p>
                  )}
                  {!isCheckingPlate && plateValidation?.valid && !plateValidation?.duplicateRegistered && (
                    <div className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-[#E7A522]/40 bg-[#FFC928]/15 px-2.5 py-1.5 text-[11px] font-medium text-[#17243A]">
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#16A36A]" />
                      <span>
                        {plateValidation.formattedPlate} ({plateValidation.stateName}) —{' '}
                        {plateValidation.statusMessage ||
                          'Registration format validated — official vehicle verification pending.'}
                      </span>
                    </div>
                  )}
                  {!isCheckingPlate && plateValidation?.duplicateRegistered && (
                    <div className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-[#DC4545]/30 bg-[#DC4545]/10 px-2.5 py-1.5 text-[11px] font-medium text-[#DC4545]">
                      <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>Duplicate registration detected on another account.</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="w-full">
                  <label
                    htmlFor="captain-vehicle-type"
                    className="mb-1.5 block text-sm font-semibold text-[#17243A]"
                  >
                    Vehicle type<span className="ml-0.5 text-[#DC4545]">*</span>
                  </label>
                  <select
                    id="captain-vehicle-type"
                    required
                    value={vehicleType}
                    onChange={(e) => {
                      const nextType = e.target.value;
                      setVehicleType(nextType);
                      if (VEHICLE_CAPACITY_MAP[nextType]) {
                        setCapacity(String(VEHICLE_CAPACITY_MAP[nextType]));
                      }
                      if (fieldErrors.vehicleType) setFieldErrors((p) => ({ ...p, vehicleType: '' }));
                    }}
                    aria-invalid={Boolean(fieldErrors.vehicleType)}
                    className={`min-h-[46px] w-full rounded-xl border bg-[#F5F6F8] px-3.5 text-base text-[#17243A] focus:bg-white focus:outline-none focus:ring-2 ${
                      fieldErrors.vehicleType
                        ? 'border-[#DC4545] focus:ring-[#DC4545]/25'
                        : 'border-[#E2E6ED] focus:border-[#17243A] focus:ring-[#FFC928]/40'
                    }`}
                  >
                    <option value="" disabled>
                      Select type
                    </option>
                    <option value="bike">Bike (Max 1 passenger)</option>
                    <option value="auto">Auto (Max 3 passengers)</option>
                    <option value="car">Cab / Car (Max 4 passengers)</option>
                  </select>
                  {fieldErrors.vehicleType && (
                    <p role="alert" className="mt-1.5 text-xs font-medium text-[#DC4545]">
                      {fieldErrors.vehicleType}
                    </p>
                  )}
                </div>

                <Input
                  label="Passenger capacity (locked)"
                  type="text"
                  readOnly
                  value={
                    vehicleType && VEHICLE_CAPACITY_MAP[vehicleType]
                      ? `${VEHICLE_CAPACITY_MAP[vehicleType]} passenger${
                          VEHICLE_CAPACITY_MAP[vehicleType] === 1 ? '' : 's'
                        }`
                      : 'Select vehicle type'
                  }
                  error={fieldErrors.capacity}
                  hint="Policy capacity excluding Captain"
                />
              </div>

              <div className="flex gap-3 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  fullWidth
                  disabled={isSubmitting}
                  onClick={() => setStep(1)}
                  leftIcon={<ArrowLeft className="h-4 w-4" />}
                >
                  Back
                </Button>
                <Button type="submit" fullWidth loading={isSubmitting}>
                  {isSubmitting ? 'Sending verification code...' : 'Send Email OTP'}
                </Button>
              </div>
            </>
          )}

          <p className="pt-1 text-center text-sm text-[#687386]">
            Already registered?{' '}
            <Link to="/captain-login" className="font-bold text-[#17243A] underline">
              Sign in
            </Link>
          </p>
        </form>
      )}
    </AuthShell>
  );
};
