import { useContext, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Mail, User } from 'lucide-react';
import { CaptainDataContext } from '../context/UserDataContext.jsx';
import { AuthShell } from '../components/layout/AuthShell.jsx';
import { Button, Input, PasswordInput, useToast } from '../components/common/index.js';
import {
  CAPTAIN_TOKEN_KEY,
  authService,
  getApiErrorMessage,
} from '../services/api.js';
import { isValidEmail } from '../utils/ride.utils.js';

export const CaptainLogin = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const { setCaptain } = useContext(CaptainDataContext);
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();

  const validate = () => {
    const errors = {};
    if (!email.trim()) {
      errors.email = 'Email address is required.';
    } else if (!isValidEmail(email)) {
      errors.email = 'Enter a valid email address.';
    }
    if (!password) {
      errors.password = 'Password is required.';
    } else if (password.length < 6) {
      errors.password = 'Password must be at least 6 characters.';
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const SubmitHandler = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    setServerError('');
    if (!validate()) return;

    setIsSubmitting(true);
    try {
      const response = await authService.captainLogin({
        email: email.trim(),
        password,
      });

      if (response.status === 200 || response.status === 201) {
        const data = response.data;
        localStorage.setItem(CAPTAIN_TOKEN_KEY, data.token);
        setCaptain(data.captain);
        toast.success('Welcome back, Captain.');
        const redirectTo = location.state?.from?.pathname || '/captain-home';
        navigate(redirectTo, { replace: true });
      }
    } catch (error) {
      const msg = getApiErrorMessage(error, 'Invalid captain credentials.');
      setServerError(msg);
      toast.error(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthShell
      title="Captain Sign In"
      subtitle="Go online, accept rides, and track trips in real time."
      badgeText="Captain"
      footerSlot={
        <Link to="/user-login" className="block">
          <Button
            variant="outline"
            fullWidth
            leftIcon={<User className="h-4 w-4" />}
          >
            Sign in as Passenger
          </Button>
        </Link>
      }
    >
      <form onSubmit={SubmitHandler} noValidate className="space-y-4">
        {serverError && (
          <div
            role="alert"
            className="rounded-xl border border-[#DC4545]/30 bg-[#DC4545]/10 px-3.5 py-2.5 text-sm font-medium text-[#DC4545]"
          >
            {serverError}
          </div>
        )}

        <Input
          label="Captain email"
          type="email"
          autoComplete="email"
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

        <div>
          <PasswordInput
            label="Password"
            autoComplete="current-password"
            required
            placeholder="Enter your password"
            value={password}
            error={fieldErrors.password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (fieldErrors.password) setFieldErrors((p) => ({ ...p, password: '' }));
            }}
          />
          <div className="mt-1.5 flex justify-end">
            <Link
              to="/forgot-password"
              className="text-xs font-semibold text-[#687386] hover:text-[#17243A] underline"
            >
              Forgot password?
            </Link>
          </div>
        </div>

        <Button type="submit" fullWidth size="lg" loading={isSubmitting}>
          {isSubmitting ? 'Signing in...' : 'Sign In as Captain'}
        </Button>

        <p className="pt-1 text-center text-sm text-[#687386]">
          Want to join the RideMesh fleet?{' '}
          <Link to="/captain-signup" className="font-bold text-[#17243A] underline">
            Register as Captain
          </Link>
        </p>
      </form>
    </AuthShell>
  );
};
