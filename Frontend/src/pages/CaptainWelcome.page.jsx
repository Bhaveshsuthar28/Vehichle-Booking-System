import { ArrowLeft, ArrowRight, User } from 'lucide-react';
import { Link } from 'react-router-dom';
import { BrandLogo } from '../components/common/BrandLogo.jsx';
import { Button } from '../components/common/Button.jsx';

export const CaptainWelcome = () => {
  return (
    <div className="min-h-screen bg-[#17243A] text-white flex flex-col justify-between overflow-x-hidden">
      <header className="border-b border-white/10">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between px-4 sm:px-6">
          <Link to="/" aria-label="RideMesh Home">
            <BrandLogo size="md" variant="light" showBadge badgeText="Captain" />
          </Link>
          <Link
            to="/user-login"
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/20 transition"
          >
            <User className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Passenger App</span>
          </Link>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-4 py-8 sm:px-6 lg:grid lg:grid-cols-12 lg:items-center lg:gap-10">
        <div className="lg:col-span-6 space-y-4">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-white/75 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Welcome
          </Link>

          <h1 className="text-3xl sm:text-4xl font-extrabold leading-tight tracking-tight">
            Captain Operations Portal
          </h1>

          <p className="max-w-md text-sm sm:text-base text-white/75 leading-relaxed">
            Sign in with your Captain account or register your Bike, Auto, or Car to
            receive nearby ride requests, verify passenger OTPs, and navigate active trips.
          </p>
        </div>

        <div className="mt-8 lg:mt-0 lg:col-span-6">
          <div className="rounded-2xl bg-white p-6 text-[#17243A] shadow-rm-md">
            <h2 className="text-lg font-extrabold">Captain Sign In &amp; Onboarding</h2>
            <p className="mt-1 text-sm text-[#687386]">
              Access your driver dashboard or register a vehicle.
            </p>

            <div className="mt-5 space-y-3">
              <Link to="/captain-login" className="block">
                <Button
                  fullWidth
                  size="lg"
                  rightIcon={<ArrowRight className="h-4 w-4" />}
                >
                  Captain Sign In
                </Button>
              </Link>

              <Link to="/captain-signup" className="block">
                <Button fullWidth size="lg" variant="secondary">
                  Register Vehicle &amp; Account
                </Button>
              </Link>
            </div>

            <div className="mt-5 flex items-center justify-between border-t border-[#F5F6F8] pt-4 text-xs text-[#687386]">
              <span>Need a ride instead?</span>
              <Link to="/user-login" className="font-bold text-[#17243A] underline">
                Passenger Sign In
              </Link>
            </div>
          </div>
        </div>
      </main>

      <footer className="border-t border-white/10 px-4 py-4 pb-safe">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 text-xs text-white/60">
          <span>RideMesh Captain</span>
          <Link to="/legal" className="hover:text-white underline">
            Terms &amp; Privacy
          </Link>
        </div>
      </footer>
    </div>
  );
};
