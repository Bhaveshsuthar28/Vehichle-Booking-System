import { ArrowLeft } from 'lucide-react';
import { Button } from './common/Button.jsx';
import { VEHICLE_CATALOG } from '../utils/ride.utils.js';
import { FareSummary } from './ride/FareSummary.jsx';
import { VehicleIcon } from './ride/VehicleCard.jsx';

export const ConfirmedVehicle = ({
  pick,
  destination,
  Fare = {},
  fareData = null,
  tripMeta = null,
  vehicleType,
  passengerCount = 1,
  isSubmitting = false,
  error = '',
  onConfirm,
  onBack,
}) => {
  const vehicle = VEHICLE_CATALOG.find((v) => v.id === vehicleType) || VEHICLE_CATALOG[2];
  const quote = fareData?.quotes?.[vehicleType] || null;
  const resolvedFare = quote?.finalFareInr ?? Fare?.[vehicleType];
  const resolvedDistance = quote?.distanceKm ?? fareData?.distance ?? tripMeta?.distance ?? null;
  const resolvedDuration = quote?.durationMin ?? fareData?.time ?? tripMeta?.time ?? null;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          disabled={isSubmitting}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-2 text-sm font-semibold text-[#17243A] hover:bg-[#F5F6F8] disabled:opacity-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Change ride
        </button>
        <span className="rounded-full bg-[#FFC928]/25 px-3 py-1 text-xs font-bold text-[#17243A]">
          Confirm Booking
        </span>
      </div>

      <div className="flex items-center gap-3 rounded-2xl border border-[#E2E6ED] bg-white p-3.5">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#FFC928] text-[#17243A]">
          <VehicleIcon type={vehicle.id} className="h-6 w-6" />
        </div>
        <div className="min-w-0">
          <h3 className="text-base font-extrabold text-[#17243A]">
            {vehicle.name} · Max {vehicle.capacity} seats
          </h3>
          <p className="text-xs text-[#687386]">
            Booking for {passengerCount} passenger{passengerCount === 1 ? '' : 's'}
          </p>
        </div>
      </div>

      <FareSummary
        pickup={pick}
        destination={destination}
        fare={resolvedFare}
        distanceKm={resolvedDistance}
        durationMin={resolvedDuration}
        breakdown={quote}
        passengerCount={passengerCount}
        city={fareData?.city || null}
      />

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-[#DC4545]/30 bg-[#DC4545]/10 px-3.5 py-2.5 text-xs font-semibold text-[#DC4545]"
        >
          {error}
        </div>
      )}

      <Button
        fullWidth
        size="lg"
        loading={isSubmitting}
        onClick={onConfirm}
      >
        {isSubmitting ? 'Requesting Captain...' : 'Confirm & Find Captain'}
      </Button>
    </div>
  );
};
