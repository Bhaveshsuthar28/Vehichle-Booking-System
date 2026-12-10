import { useContext } from 'react';
import { Link } from 'react-router-dom';
import { Car, MapPin, Radio, Wallet } from 'lucide-react';
import { CaptainDataContext } from '../context/UserDataContext.jsx';
import { Card, ErrorState, Loader } from './common/index.js';
import { getFullName } from '../utils/ride.utils.js';
import { VehicleIcon } from './ride/VehicleCard.jsx';

export const CaptainInfo = ({
  isOnline = true,
  hasActiveRide = false,
  onToggleOnline,
  isSocketConnected = false,
  hasGps = false,
  locationError = null,
}) => {
  const { captain, isloading, error, updateCaptain } = useContext(CaptainDataContext);

  if (isloading && !captain) {
    return <Loader label="Loading captain profile..." />;
  }

  if (error && !captain) {
    return (
      <ErrorState
        title="Could not load captain profile"
        message={error}
        onRetry={updateCaptain}
      />
    );
  }

  if (!captain) return null;

  const fullName = getFullName(captain, 'Captain');
  const initials = fullName
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  const vehicle = captain.vehicle;

  return (
    <div className="space-y-3">
      <Card padding="p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#17243A] text-base font-extrabold text-[#FFC928]">
              {initials}
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-base font-extrabold text-[#17243A]">
                {fullName}
              </h2>
              <p className="truncate text-xs text-[#687386]">
                {vehicle?.plate || 'No plate'} · {vehicle?.color || ''}{' '}
                <span className="capitalize">{vehicle?.vehicleType || 'Vehicle'}</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={isOnline}
            disabled={hasActiveRide}
            onClick={onToggleOnline}
            className={`inline-flex min-h-[42px] shrink-0 items-center gap-2 rounded-full px-3.5 py-2 text-xs font-bold transition ${
              hasActiveRide
                ? 'bg-[#17243A] text-[#FFC928] cursor-not-allowed'
                : isOnline
                ? 'bg-[#16A36A] text-white'
                : 'bg-[#E2E6ED] text-[#17243A]'
            }`}
          >
            <span
              className={`h-2.5 w-2.5 rounded-full ${
                hasActiveRide ? 'bg-[#FFC928]' : isOnline ? 'bg-white' : 'bg-[#687386]'
              }`}
            />
            <span>{hasActiveRide ? 'On Ride' : isOnline ? 'Online' : 'Offline'}</span>
          </button>
        </div>

        <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[#F5F6F8] pt-3 text-center">
          <div className="rounded-xl bg-[#F5F6F8] p-2.5">
            <Radio
              className={`mx-auto h-4 w-4 ${
                isSocketConnected && isOnline ? 'text-[#16A36A]' : 'text-[#687386]'
              }`}
              aria-hidden="true"
            />
            <p className="mt-1 text-xs font-bold text-[#17243A]">
              {isOnline ? (isSocketConnected ? 'Connected' : 'Reconnecting') : 'Paused'}
            </p>
            <p className="text-[11px] text-[#687386]">Dispatch</p>
          </div>

          <div className="rounded-xl bg-[#F5F6F8] p-2.5">
            <MapPin
              className={`mx-auto h-4 w-4 ${
                hasGps ? 'text-[#16A36A]' : 'text-[#E7A522]'
              }`}
              aria-hidden="true"
            />
            <p className="mt-1 text-xs font-bold text-[#17243A]">
              {hasGps ? 'GPS Active' : 'No GPS'}
            </p>
            <p className="text-[11px] text-[#687386]">Location</p>
          </div>

          <Link
            to="/captain-earnings"
            className="rounded-xl bg-[#FFC928]/20 p-2.5 hover:bg-[#FFC928]/35 transition"
          >
            <Wallet className="mx-auto h-4 w-4 text-[#17243A]" aria-hidden="true" />
            <p className="mt-1 text-xs font-bold text-[#17243A]">Earnings</p>
            <p className="text-[11px] text-[#687386]">View summary</p>
          </Link>
        </div>

        {locationError && (
          <p role="alert" className="mt-3 rounded-xl bg-[#DC4545]/10 px-3 py-2 text-xs font-medium text-[#DC4545]">
            {locationError}
          </p>
        )}
      </Card>

      <div className="flex items-center justify-between rounded-2xl border border-[#E2E6ED] bg-white px-4 py-3 text-xs text-[#687386]">
        <div className="flex items-center gap-2">
          <Car className="h-4 w-4 text-[#17243A]" aria-hidden="true" />
          <span>
            {isOnline
              ? 'Listening for incoming ride offers within 120 km.'
              : 'You are offline. Switch Online to receive ride requests.'}
          </span>
        </div>
        <VehicleIcon type={vehicle?.vehicleType} className="h-4 w-4 text-[#17243A] shrink-0" />
      </div>
    </div>
  );
};
