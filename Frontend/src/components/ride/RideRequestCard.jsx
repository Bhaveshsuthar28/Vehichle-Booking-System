import { formatCurrency, getFullName } from '../../utils/ride.utils.js';
import { FareSummary } from './FareSummary.jsx';

export const RideRequestCard = ({ ride, distanceKm = null }) => {
  if (!ride) return null;

  const passengerName = getFullName(ride.user, 'Passenger');
  const initials = passengerName
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#FFC928] bg-[#FFC928]/15 px-4 py-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#17243A] text-sm font-extrabold text-[#FFC928]">
            {initials || 'PA'}
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#687386]">
              Passenger
            </p>
            <h4 className="truncate text-base font-bold text-[#17243A]">
              {passengerName}
            </h4>
          </div>
        </div>

        <div className="text-right shrink-0">
          <p className="text-lg font-extrabold text-[#17243A]">
            {formatCurrency(ride.fare)}
          </p>
          {distanceKm != null && (
            <p className="text-xs font-semibold text-[#687386]">
              {distanceKm} km away
            </p>
          )}
        </div>
      </div>

      <FareSummary
        pickup={ride.pickup}
        destination={ride.destination}
        fare={ride.fare}
        distanceKm={distanceKm ?? ride.distance ?? null}
        durationMin={ride.durations ?? null}
      />
    </div>
  );
};
