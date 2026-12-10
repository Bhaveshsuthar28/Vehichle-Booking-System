import { Suspense, lazy } from 'react';
import 'remixicon/fonts/remixicon.css';
import { Link, Route, Routes } from 'react-router-dom';
import { UserProtectedWrapper as RequireUser } from './context/User.Protected.jsx';
import { CaptainProtectedWrapper as RequireCaptain } from './context/Captain.Protected.jsx';
import { Loader } from './components/common/States.jsx';
import { Button } from './components/common/Button.jsx';
import { Starter } from './pages/Starter.page.jsx';
import { UserLogin } from './pages/userLogin.page.jsx';
import { UserSignUp } from './pages/userSignup.page.jsx';
import { CaptainLogin } from './pages/captainLogin.page.jsx';
import { CaptainWelcome } from './pages/CaptainWelcome.page.jsx';
import { CaptainSignUp } from './pages/captainSignup.page.jsx';

const ForgotPassword = lazy(() =>
  import('./pages/ForgotPassword.page.jsx').then((m) => ({ default: m.ForgotPassword }))
);
const LegalPrivacy = lazy(() =>
  import('./pages/LegalPrivacy.page.jsx').then((m) => ({ default: m.LegalPrivacy }))
);
const Home = lazy(() =>
  import('./pages/Home.page.jsx').then((m) => ({ default: m.Home }))
);
const RidingLive = lazy(() =>
  import('./pages/Riding.User.page.jsx').then((m) => ({ default: m.RidingLive }))
);
const CapatainHome = lazy(() =>
  import('./pages/captain.home.page.jsx').then((m) => ({ default: m.CapatainHome }))
);
const CaptainRiding = lazy(() =>
  import('./pages/CaptainRiding.page.jsx').then((m) => ({ default: m.CaptainRiding }))
);
const UserHistory = lazy(() =>
  import('./pages/passenger/UserHistory.page.jsx').then((m) => ({ default: m.UserHistory }))
);
const UserProfile = lazy(() =>
  import('./pages/passenger/UserProfile.page.jsx').then((m) => ({ default: m.UserProfile }))
);
const CaptainEarnings = lazy(() =>
  import('./pages/captain/CaptainEarnings.page.jsx').then((m) => ({
    default: m.CaptainEarnings,
  }))
);
const CaptainVehicle = lazy(() =>
  import('./pages/captain/CaptainVehicle.page.jsx').then((m) => ({
    default: m.CaptainVehicle,
  }))
);
const CaptainProfile = lazy(() =>
  import('./pages/captain/CaptainProfile.page.jsx').then((m) => ({
    default: m.CaptainProfile,
  }))
);
const SupportSettingsPage = lazy(() =>
  import('./pages/shared/SupportSettings.page.jsx').then((m) => ({
    default: m.SupportSettingsPage,
  }))
);

const NotFoundPage = () => (
  <div className="flex min-h-screen flex-col items-center justify-center bg-[#F5F6F8] px-4 text-center">
    <p className="rounded-full bg-[#FFC928] px-3 py-1 text-xs font-extrabold text-[#17243A]">
      404
    </p>
    <h1 className="mt-3 text-2xl font-extrabold text-[#17243A]">Page not found</h1>
    <p className="mt-1 max-w-sm text-sm text-[#687386]">
      The RideMesh route you visited does not exist.
    </p>
    <Link to="/" className="mt-5">
      <Button>Go to Welcome Screen</Button>
    </Link>
  </div>
);

const App = () => (
  <Suspense fallback={<Loader fullScreen label="Loading RideMesh..." />}>
    <Routes>
      {/* Public & Auth Routes */}
      <Route path="/" element={<Starter />} />
      <Route path="/user-login" element={<UserLogin />} />
      <Route path="/user-signup" element={<UserSignUp />} />
      <Route path="/captain-login" element={<CaptainLogin />} />
      <Route path="/captain-welcome" element={<CaptainWelcome />} />
      <Route path="/captain-signup" element={<CaptainSignUp />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/legal" element={<LegalPrivacy />} />

      {/* Passenger Protected Routes */}
      <Route
        path="/home"
        element={
          <RequireUser>
            <Home />
          </RequireUser>
        }
      />
      <Route
        path="/riding"
        element={
          <RequireUser>
            <RidingLive />
          </RequireUser>
        }
      />
      <Route
        path="/user-history"
        element={
          <RequireUser>
            <UserHistory />
          </RequireUser>
        }
      />
      <Route
        path="/user-profile"
        element={
          <RequireUser>
            <UserProfile />
          </RequireUser>
        }
      />
      <Route
        path="/user-edit-profile"
        element={
          <RequireUser>
            <SupportSettingsPage role="user" mode="edit-profile" />
          </RequireUser>
        }
      />
      <Route
        path="/user-settings"
        element={
          <RequireUser>
            <SupportSettingsPage role="user" mode="settings" />
          </RequireUser>
        }
      />
      <Route
        path="/user-support"
        element={
          <RequireUser>
            <SupportSettingsPage role="user" mode="support" />
          </RequireUser>
        }
      />

      {/* Captain Protected Routes */}
      <Route
        path="/captain-home"
        element={
          <RequireCaptain>
            <CapatainHome />
          </RequireCaptain>
        }
      />
      <Route
        path="/captain-riding"
        element={
          <RequireCaptain>
            <CaptainRiding />
          </RequireCaptain>
        }
      />
      <Route
        path="/captain-earnings"
        element={
          <RequireCaptain>
            <CaptainEarnings />
          </RequireCaptain>
        }
      />
      <Route
        path="/captain-vehicle"
        element={
          <RequireCaptain>
            <CaptainVehicle />
          </RequireCaptain>
        }
      />
      <Route
        path="/captain-documents"
        element={
          <RequireCaptain>
            <CaptainVehicle />
          </RequireCaptain>
        }
      />
      <Route
        path="/captain-profile"
        element={
          <RequireCaptain>
            <CaptainProfile />
          </RequireCaptain>
        }
      />
      <Route
        path="/captain-edit-profile"
        element={
          <RequireCaptain>
            <SupportSettingsPage role="captain" mode="edit-profile" />
          </RequireCaptain>
        }
      />
      <Route
        path="/captain-settings"
        element={
          <RequireCaptain>
            <SupportSettingsPage role="captain" mode="settings" />
          </RequireCaptain>
        }
      />
      <Route
        path="/captain-support"
        element={
          <RequireCaptain>
            <SupportSettingsPage role="captain" mode="support" />
          </RequireCaptain>
        }
      />

      {/* 404 Fallback */}
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  </Suspense>
);

export default App;
