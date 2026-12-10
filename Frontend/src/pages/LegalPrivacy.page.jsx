import { ArrowLeft, Shield } from 'lucide-react';
import { Link } from 'react-router-dom';
import { BrandLogo } from '../components/common/BrandLogo.jsx';
import { Card } from '../components/common/Card.jsx';

export const LegalPrivacy = () => {
  return (
    <div className="min-h-screen bg-[#F5F6F8] text-[#17243A]">
      <header className="border-b border-[#E2E6ED] bg-white">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between px-4 sm:px-6">
          <Link to="/">
            <BrandLogo size="sm" />
          </Link>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-bold text-[#17243A] hover:underline"
          >
            <ArrowLeft className="h-4 w-4" />
            Home
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-4 px-4 py-6 sm:px-6">
        <div className="flex items-center gap-2.5">
          <Shield className="h-6 w-6 text-[#17243A]" aria-hidden="true" />
          <h1 className="text-2xl font-extrabold tracking-tight">
            Terms of Service &amp; Privacy Notice
          </h1>
        </div>

        <Card padding="p-5" className="space-y-2">
          <h2 className="text-base font-bold">1. Location Data Usage</h2>
          <p className="text-sm text-[#687386] leading-relaxed">
            RideMesh requests browser geolocation permission to center the map, reverse-geocode
            pickup addresses, discover nearby Captains, and share live trip coordinates during an
            active ride.
          </p>
        </Card>

        <Card padding="p-5" className="space-y-2">
          <h2 className="text-base font-bold">2. Account &amp; Session Storage</h2>
          <p className="text-sm text-[#687386] leading-relaxed">
            Authentication tokens are stored in browser localStorage (`userToken` / `captainToken`)
            and active trip state is stored temporarily in sessionStorage (`userActiveRide` /
            `captainActiveRide`).
          </p>
        </Card>

        <Card padding="p-5" className="space-y-2">
          <h2 className="text-base font-bold">3. Payments &amp; Cancellations</h2>
          <p className="text-sm text-[#687386] leading-relaxed">
            In the current release, fares are settled directly with the Captain in cash (online
            payment gateways are scheduled for future integration). Server-side ride cancellation
            is supported before a trip begins.
          </p>
        </Card>
      </main>
    </div>
  );
};
