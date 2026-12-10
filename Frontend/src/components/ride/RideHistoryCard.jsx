import { Calendar, ChevronRight } from 'lucide-react';
import { formatCurrency, splitAddress } from '../../utils/ride.utils.js';
import { RideStatus } from './RideStatus.jsx';

export const RideHistoryCard = ({ ride, onSelect = null }) => {
  if (!ride) return null;
  const pickup = splitAddress(ride.pickup);
  const destination = splitAddress(ride.destination);
  const created = ride.createdAt
    ? new Date(ride.createdAt).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : null;

  return (
    <button
      type="button"
      onClick={() => onSelect?.(ride)}
      className="w-full rounded-2xl border border-[#E2E6ED] bg-white p-4 text-left shadow-rm-sm transition hover:border-[#17243A]/40"
    >
      <div className="flex items-center justify-between gap-2">
        <RideStatus status={ride.status} />
        <span className="text-base font-extrabold text-[#17243A]">
          {formatCurrency(ride.fare)}
        </span>
      </div>

      <div className="mt-3 space-y-1.5">
        <p className="truncate text-sm font-bold text-[#17243A]">
          From: {pickup.heading || ride.pickup}
        </p>
        <p className="truncate text-sm font-medium text-[#687386]">
          To: {destination.heading || ride.destination}
        </p>
      </div>

      <div className="mt-3 flex items-center justify-between border-t border-[#F5F6F8] pt-2.5 text-xs text-[#687386]">
        <span className="inline-flex items-center gap-1.5">
          <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
          {created || 'Timestamp unavailable'}
        </span>
        {onSelect && <ChevronRight className="h-4 w-4 text-[#17243A]" aria-hidden="true" />}
      </div>
    </button>
  );
};
