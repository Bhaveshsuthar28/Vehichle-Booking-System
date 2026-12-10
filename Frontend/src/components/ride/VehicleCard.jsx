import { Bike, Car, ShieldCheck, Users } from 'lucide-react';
import { formatCurrency } from '../../utils/ride.utils.js';

export const VehicleIcon = ({ type, className = 'h-7 w-7' }) => {
  if (type === 'bike') {
    return <Bike className={className} aria-hidden="true" />;
  }
  if (type === 'auto') {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
      >
        <path d="M5 16V9a4 4 0 0 1 4-4h6l3 5v6H5Z" />
        <path d="M9 5v11" />
        <circle cx="7" cy="18" r="2" />
        <circle cx="17" cy="18" r="2" />
      </svg>
    );
  }
  return <Car className={className} aria-hidden="true" />;
};

export const VehicleCard = ({
  vehicle,
  fare,
  etaMinutes,
  availableCount = null,
  passengerCount = 1,
  quote = null,
  selected = false,
  onSelect,
}) => {
  const maxCapacity = Number(quote?.maxCapacity || vehicle.capacity || 1);
  const exceedsCapacity = passengerCount > maxCapacity;
  const resolvedFare = quote?.finalFareInr ?? fare;

  return (
    <button
      type="button"
      disabled={exceedsCapacity}
      onClick={() => !exceedsCapacity && onSelect?.(vehicle.id)}
      aria-pressed={selected}
      className={`flex w-full items-center justify-between gap-3 rounded-2xl border-2 p-3.5 text-left transition min-h-[76px] ${
        exceedsCapacity
          ? 'cursor-not-allowed border-[#E2E6ED] bg-[#F5F6F8] opacity-60'
          : selected
            ? 'border-[#17243A] bg-[#FFC928]/15'
            : 'border-[#E2E6ED] bg-white hover:border-[#17243A]/40 active:scale-[0.99]'
      }`}
    >
      <div className="flex items-center gap-3 min-w-0">
        <div
          className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${
            exceedsCapacity
              ? 'bg-[#E2E6ED] text-[#687386]'
              : selected
                ? 'bg-[#FFC928] text-[#17243A]'
                : 'bg-[#F5F6F8] text-[#17243A]'
          }`}
        >
          <VehicleIcon type={vehicle.id} className="h-6 w-6" />
        </div>

        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-extrabold text-[#17243A]">{vehicle.name}</span>
            <span className="inline-flex items-center gap-1 rounded-md bg-[#F5F6F8] px-1.5 py-0.5 text-[11px] font-semibold text-[#687386]">
              <Users className="h-3 w-3" aria-hidden="true" />
              Max {maxCapacity}
            </span>
            {!exceedsCapacity && availableCount != null && (
              <span
                className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${
                  availableCount > 0
                    ? 'bg-[#16A36A]/15 text-[#16A36A]'
                    : 'bg-[#F5F6F8] text-[#687386]'
                }`}
              >
                {availableCount > 0 ? `${availableCount} nearby` : 'None nearby'}
              </span>
            )}
          </div>
          <p className="truncate text-xs text-[#687386]">
            {exceedsCapacity ? `Supports max ${maxCapacity} passenger${maxCapacity === 1 ? '' : 's'}` : vehicle.tagline}
          </p>
          {!exceedsCapacity && quote && (
            <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-semibold text-[#687386]">
              <ShieldCheck className="h-3 w-3 text-[#16A36A]" aria-hidden="true" />
              {quote.minimumApplied ? 'Min fare applied • Includes GST' : 'Distance + time • Includes GST'}
            </p>
          )}
        </div>
      </div>

      <div className="text-right shrink-0">
        <p className="text-base font-extrabold text-[#17243A]">
          {exceedsCapacity ? 'Unavailable' : formatCurrency(resolvedFare)}
        </p>
        {!exceedsCapacity && etaMinutes != null && (
          <p className="text-xs font-medium text-[#687386]">~{etaMinutes} min</p>
        )}
      </div>
    </button>
  );
};
