import { useEffect, useState } from 'react';
import { AlertCircle, RefreshCw, X } from 'lucide-react';
import { Button } from './common/Button.jsx';
import { ConfirmationDialog } from './common/ConfirmationDialog.jsx';
import { FareSummary } from './ride/FareSummary.jsx';
import { RideStatus } from './ride/RideStatus.jsx';

const SEARCH_TIMEOUT_SECONDS = 45;

export const LookingRide = ({
  ride,
  pick,
  destination,
  Fare = {},
  fareData = null,
  vehicleType,
  passengerCount = 1,
  tripMeta = null,
  isCancelling = false,
  onRetrySearch,
  onCancelRide,
}) => {
  const [elapsed, setElapsed] = useState(0);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);

  useEffect(() => {
    setElapsed(0);
    const timer = setInterval(() => {
      setElapsed((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [ride?._id]);

  const timedOut = elapsed >= SEARCH_TIMEOUT_SECONDS;

  return (
    <div className="space-y-4">
      {!timedOut ? (
        <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-[#E2E6ED]">
          <div className="animate-rm-progress absolute left-0 top-0 h-full w-1/3 rounded-full bg-[#FFC928]" />
        </div>
      ) : (
        <div className="flex items-start gap-2.5 rounded-2xl border border-[#E7A522]/40 bg-[#FFC928]/15 p-3">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#17243A]" />
          <div className="text-xs text-[#17243A]">
            <p className="font-bold">No captain accepted yet</p>
            <p className="mt-0.5 text-[#687386]">
              Captains near your pickup may be busy. You can keep waiting, retry dispatch, or dismiss this view.
            </p>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-lg font-extrabold text-[#17243A]">
            {timedOut ? 'Still looking for a Captain' : 'Finding a Captain nearby'}
          </h3>
          <p className="text-xs text-[#687386]">
            {vehicleType ? <span className="font-semibold capitalize text-[#17243A]">{vehicleType}</span> : 'Ride'}
            {ride?.searchRadiusKm ? ` · ${ride.searchRadiusKm} km radius` : ''}
            {ride?.dispatchedCount > 0 ? ` · ${ride.dispatchedCount} notified` : ''}
            {` · ${elapsed}s`}
          </p>
        </div>
        <RideStatus status={ride?.status || 'pending'} />
      </div>

      <FareSummary
        pickup={ride?.pickup || pick}
        destination={ride?.destination || destination}
        fare={ride?.fare ?? Fare?.[vehicleType]}
        distanceKm={ride?.distance ?? tripMeta?.distance ?? null}
        durationMin={ride?.durations ?? tripMeta?.time ?? null}
        breakdown={ride?.fareBreakdown || fareData?.quotes?.[vehicleType] || null}
        passengerCount={ride?.passengerCount || passengerCount}
        city={fareData?.city || null}
      />

      <div className="flex flex-col sm:flex-row gap-2.5">
        {timedOut && onRetrySearch && (
          <Button
            variant="primary"
            fullWidth
            onClick={() => {
              setElapsed(0);
              onRetrySearch();
            }}
            leftIcon={<RefreshCw className="h-4 w-4" />}
          >
            Retry Dispatch
          </Button>
        )}
        <Button
          variant="outline"
          fullWidth
          onClick={() => setConfirmCancelOpen(true)}
          leftIcon={<X className="h-4 w-4" />}
        >
          Cancel Request
        </Button>
      </div>

      <ConfirmationDialog
        open={confirmCancelOpen}
        onClose={() => setConfirmCancelOpen(false)}
        onConfirm={() => {
          setConfirmCancelOpen(false);
          onCancelRide?.();
        }}
        loading={isCancelling}
        title="Cancel ride request?"
        description="This will cancel your pending ride request on the server."
        confirmLabel="Cancel Ride"
        cancelLabel="Keep Waiting"
        confirmVariant="danger"
      />
    </div>
  );
};
