import { useEffect, useState } from 'react';
import { AlertCircle, Clock } from 'lucide-react';
import { Button } from './common/Button.jsx';
import { RideRequestCard } from './ride/RideRequestCard.jsx';

const DEFAULT_OFFER_WINDOW_SECONDS = 20;

export const RidePopUp = ({
  ride,
  distanceKm = null,
  isConfirming = false,
  error = '',
  closedNotice = '',
  onAccept,
  onIgnore,
}) => {
  const computeInitialSeconds = (offerExpiresAt) => {
    if (offerExpiresAt && Number.isFinite(Number(offerExpiresAt))) {
      return Math.max(0, Math.ceil((Number(offerExpiresAt) - Date.now()) / 1000));
    }
    return DEFAULT_OFFER_WINDOW_SECONDS;
  };

  const [secondsLeft, setSecondsLeft] = useState(() =>
    computeInitialSeconds(ride?.offerExpiresAt)
  );

  useEffect(() => {
    if (!ride?._id) return undefined;
    setSecondsLeft(computeInitialSeconds(ride?.offerExpiresAt));
    const interval = setInterval(() => {
      setSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(interval);
  }, [ride?._id, ride?.offerExpiresAt]);

  if (!ride) return null;

  const expired = secondsLeft <= 0;
  const isClosed = Boolean(closedNotice) || expired;
  const effectiveDistance =
    ride.distanceToPickupKm != null ? ride.distanceToPickupKm : distanceKm;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-lg font-extrabold text-[#17243A]">
            {closedNotice
              ? 'Offer Closed'
              : expired
              ? 'Ride Offer Expired'
              : 'New Ride Request'}
          </h3>
          <p className="text-xs text-[#687386]">
            {closedNotice
              ? closedNotice
              : expired
              ? 'This offer window closed. Dismiss to wait for the next ride.'
              : `${(ride.vehicleType || 'Ride').toUpperCase()} · Review pickup, drop-off, and fare.`}
          </p>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${
            isClosed
              ? 'bg-[#DC4545]/10 text-[#DC4545]'
              : 'bg-[#FFC928] text-[#17243A]'
          }`}
        >
          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
          {closedNotice ? 'Closed' : expired ? 'Expired' : `${secondsLeft}s`}
        </span>
      </div>

      {closedNotice && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-[#E7A522]/40 bg-[#FFC928]/15 px-3.5 py-2.5 text-sm font-semibold text-[#17243A]"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{closedNotice}</span>
        </div>
      )}

      {error && !closedNotice && (
        <div
          role="alert"
          className="rounded-xl border border-[#DC4545]/30 bg-[#DC4545]/10 px-3.5 py-2.5 text-sm font-medium text-[#DC4545]"
        >
          {error}
        </div>
      )}

      <RideRequestCard ride={ride} distanceKm={effectiveDistance} />

      <div className="flex gap-3 pt-1">
        <Button
          variant="outline"
          fullWidth
          disabled={isConfirming}
          onClick={onIgnore}
        >
          {isClosed ? 'Dismiss' : 'Decline'}
        </Button>

        <Button
          variant="success"
          fullWidth
          loading={isConfirming}
          disabled={isClosed}
          onClick={onAccept}
        >
          {isConfirming ? 'Accepting...' : 'Accept Ride'}
        </Button>
      </div>
    </div>
  );
};
