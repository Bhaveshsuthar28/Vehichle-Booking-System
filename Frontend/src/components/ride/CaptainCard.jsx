import { ShieldCheck } from 'lucide-react';
import { getFullName } from '../../utils/ride.utils.js';
import { VehicleIcon } from './VehicleCard.jsx';

export const CaptainCard = ({ captain, otp = null }) => {
  const name = getFullName(captain, 'Assigned Captain');
  const vehicle = captain?.vehicle;
  const initials = name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="rounded-2xl border border-[#E2E6ED] bg-white p-4 shadow-rm-sm">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#17243A] text-base font-extrabold text-[#FFC928]">
            {initials || 'RM'}
          </div>
          <div className="min-w-0">
            <h3 className="truncate text-base font-bold text-[#17243A]">{name}</h3>
            <p className="text-xs font-medium text-[#687386] capitalize">
              {vehicle?.color ? `${vehicle.color} ` : ''}
              {vehicle?.vehicleType || 'Vehicle'}
              {vehicle?.capacity ? ` · ${vehicle.capacity} seats` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="rounded-xl border border-[#E2E6ED] bg-[#F5F6F8] px-3 py-1.5 text-right">
            <p className="text-[10px] font-bold uppercase tracking-wider text-[#687386]">
              Plate
            </p>
            <p className="text-sm font-extrabold tracking-wide text-[#17243A]">
              {vehicle?.plate || '--'}
            </p>
          </div>
          <div className="hidden sm:flex h-10 w-10 items-center justify-center rounded-xl bg-[#FFC928]/20 text-[#17243A]">
            <VehicleIcon type={vehicle?.vehicleType} className="h-5 w-5" />
          </div>
        </div>
      </div>

      {otp && (
        <div className="mt-3.5 flex items-center justify-between rounded-xl bg-[#17243A] px-3.5 py-2.5 text-white">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#FFC928]" aria-hidden="true" />
            <span className="text-xs font-semibold text-white/85">
              Share OTP with Captain to start ride
            </span>
          </div>
          <span className="rounded-lg bg-[#FFC928] px-2.5 py-1 text-sm font-extrabold tracking-[0.25em] text-[#17243A]">
            {otp}
          </span>
        </div>
      )}
    </div>
  );
};
