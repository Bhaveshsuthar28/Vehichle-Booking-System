import { ArrowRight, Car } from 'lucide-react';
import { Link } from 'react-router-dom';
import heroBanner from '../assests/ridemesh-hero.jpg';
import { BrandLogo } from '../components/common/BrandLogo.jsx';
import { Button } from '../components/common/Button.jsx';

export const Starter = () => {
  return (
    <div className="min-h-screen bg-[#F5F6F8] text-[#17243A] flex flex-col justify-between overflow-x-hidden">
      <header className="border-b border-[#E2E6ED] bg-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <BrandLogo size="md" />
          <Link
            to="/captain-welcome"
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-[#E2E6ED] bg-[#F5F6F8] px-3.5 py-2 text-xs font-bold text-[#17243A] hover:bg-[#E2E6ED]/60 transition"
          >
            <Car className="h-4 w-4" aria-hidden="true" />
            <span>Captain Portal</span>
          </Link>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center px-4 py-6 sm:px-6 lg:grid lg:grid-cols-12 lg:items-center lg:gap-10">
        <div className="lg:col-span-7 space-y-5">
          <div className="rounded-3xl border border-[#E2E6ED] bg-white p-2 shadow-rm-md">
            <div className="relative overflow-hidden rounded-2xl bg-[#EAF2FF] aspect-[16/9]">
              <img
                src={heroBanner}
                alt="RideMesh Bike, Auto, and Cab rides across the city"
                className="h-full w-full object-cover object-center"
              />
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[#17243A]/15 to-transparent" />
            </div>
          </div>

          <div className="space-y-3">
            <span className="inline-flex items-center gap-2 rounded-full border border-[#E2E6ED] bg-white px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-[#687386] shadow-rm-sm">
              <span className="h-2 w-2 rounded-full bg-[#FFC928]" aria-hidden="true" />
              Urban Mobility Platform
            </span>

            <h1 className="text-3xl sm:text-4xl font-extrabold leading-tight tracking-tight text-[#17243A]">
              Book Bike, Auto, or Cab rides with live tracking.
            </h1>

            <p className="max-w-xl text-sm sm:text-base text-[#687386] leading-relaxed">
              Enter your pickup and drop-off points to view route fares, match with a nearby
              Captain, and verify your trip with a 4-digit PIN.
            </p>
          </div>
        </div>

        <div className="mt-8 lg:mt-0 lg:col-span-5">
          <div className="rounded-2xl border border-[#E2E6ED] bg-white p-6 shadow-rm-sm">
            <h2 className="text-lg font-extrabold text-[#17243A]">
              Continue to RideMesh
            </h2>
            <p className="mt-1 text-sm text-[#687386]">
              Select Passenger to request a ride, or Captain to accept trips.
            </p>

            <div className="mt-5 space-y-3">
              <Link to="/user-login" className="block">
                <Button
                  fullWidth
                  size="lg"
                  rightIcon={<ArrowRight className="h-4 w-4" />}
                >
                  Passenger Sign In
                </Button>
              </Link>

              <Link to="/captain-welcome" className="block">
                <Button
                  fullWidth
                  size="lg"
                  variant="secondary"
                  leftIcon={<Car className="h-4 w-4 text-[#FFC928]" />}
                >
                  Drive with RideMesh (Captain)
                </Button>
              </Link>
            </div>

            <div className="mt-5 flex items-center justify-between border-t border-[#F5F6F8] pt-4 text-xs text-[#687386]">
              <span>New passenger?</span>
              <Link to="/user-signup" className="font-bold text-[#17243A] underline">
                Create account
              </Link>
            </div>
          </div>
        </div>
      </main>

      <footer className="border-t border-[#E2E6ED] bg-white px-4 py-4 pb-safe">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 text-xs text-[#687386]">
          <span>RideMesh Mobility</span>
          <div className="flex items-center gap-4">
            <Link to="/legal" className="hover:text-[#17243A] underline">
              Terms &amp; Privacy
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
};
