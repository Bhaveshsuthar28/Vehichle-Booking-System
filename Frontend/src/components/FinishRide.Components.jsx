import { CheckCircle2 } from 'lucide-react';
import { Button } from './common/Button.jsx';
import { RideRequestCard } from './ride/RideRequestCard.jsx';

export const FinishRide = ({
  ride,
  isFinishing = false,
  error = '',
  onFinishRide,
  onClose,
}) => {
  if (!ride) return null;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2.5">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#16A36A]/15 text-[#16A36A]">
          <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
        </div>
        <div>
          <h3 className="text-lg font-extrabold text-[#17243A]">Complete this Ride</h3>
          <p className="text-xs text-[#687386]">
            Confirm cash collection or trip arrival before ending the ride.
          </p>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-[#DC4545]/30 bg-[#DC4545]/10 px-3.5 py-2.5 text-sm font-medium text-[#DC4545]"
        >
          {error}
        </div>
      )}

      <RideRequestCard ride={ride} />

      <div className="flex gap-3 pt-1">
        {onClose && (
          <Button
            type="button"
            variant="outline"
            fullWidth
            disabled={isFinishing}
            onClick={onClose}
          >
            Cancel
          </Button>
        )}
        <Button
          type="button"
          variant="success"
          fullWidth
          loading={isFinishing}
          onClick={onFinishRide}
        >
          {isFinishing ? 'Completing...' : 'Complete Ride'}
        </Button>
      </div>
    </div>
  );
};
