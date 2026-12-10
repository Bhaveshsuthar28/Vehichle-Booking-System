import { useState } from 'react';
import { ChevronDown, Info } from 'lucide-react';
import { Button } from './common/Button.jsx';
import { ConfirmationDialog } from './common/ConfirmationDialog.jsx';
import { CaptainCard } from './ride/CaptainCard.jsx';
import { FareSummary } from './ride/FareSummary.jsx';
import { RideStatus } from './ride/RideStatus.jsx';

export const WaitingForDriver = ({
  rideInfo,
  routeMeta = null,
  isCancelling = false,
  onMinimize,
  onCancelRide,
}) => {
  const [cancelModalOpen, setCancelModalOpen] = useState(false);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <RideStatus status={rideInfo?.arrivedAt ? 'arrived' : rideInfo?.status || 'accepted'} />
          <span
            className={`text-xs font-semibold ${
              rideInfo?.arrivedAt ? 'text-[#16A36A]' : 'text-[#687386]'
            }`}
          >
            {rideInfo?.arrivedAt
              ? 'Captain has arrived at pickup'
              : routeMeta?.etaMinutes != null
                ? `Captain arriving in ~${routeMeta.etaMinutes} min (${routeMeta.distanceKm ?? '--'} km)`
                : 'Captain is on the way'}
          </span>
        </div>
        {onMinimize && (
          <button
            type="button"
            onClick={onMinimize}
            aria-label="Minimize ride panel"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[#F5F6F8] text-[#17243A] hover:bg-[#E2E6ED] transition"
          >
            <ChevronDown className="h-5 w-5" />
          </button>
        )}
      </div>

      <CaptainCard captain={rideInfo?.captain} otp={rideInfo?.otp} />

      <FareSummary
        pickup={rideInfo?.pickup}
        destination={rideInfo?.destination}
        fare={rideInfo?.fare}
        distanceKm={rideInfo?.distance ?? null}
        durationMin={rideInfo?.durations ?? null}
        breakdown={rideInfo?.fareBreakdown || null}
        passengerCount={rideInfo?.passengerCount || null}
      />

      <div className="flex items-center gap-2 rounded-xl bg-[#F5F6F8] px-3 py-2 text-xs text-[#687386]">
        <Info className="h-4 w-4 shrink-0 text-[#17243A]" />
        <span>Captain contact calling/chat is awaiting backend integration.</span>
      </div>

      {onCancelRide && (
        <Button
          variant="outline"
          fullWidth
          loading={isCancelling}
          onClick={() => setCancelModalOpen(true)}
        >
          Cancel Ride
        </Button>
      )}

      <ConfirmationDialog
        open={cancelModalOpen}
        onClose={() => setCancelModalOpen(false)}
        onConfirm={() => {
          setCancelModalOpen(false);
          onCancelRide?.();
        }}
        loading={isCancelling}
        title="Cancel assigned ride?"
        description="Your assigned Captain will be notified that this ride was cancelled."
        confirmLabel="Confirm Cancellation"
        cancelLabel="Stay on Ride"
        confirmVariant="danger"
      />
    </div>
  );
};
