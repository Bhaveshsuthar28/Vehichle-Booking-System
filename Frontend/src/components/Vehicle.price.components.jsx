import { Users, X } from 'lucide-react';
import { VEHICLE_CATALOG } from '../utils/ride.utils.js';
import { ErrorState, Skeleton } from './common/index.js';
import { VehicleCard } from './ride/VehicleCard.jsx';

const PASSENGER_COUNTS = [1, 2, 3, 4];

export const VehiclePanel = ({
  Fare = {},
  fareData = null,
  tripMeta = null,
  availabilityCounts = null,
  availabilityRadiusKm = 5,
  passengerCount = 1,
  onPassengerCountChange,
  selectedVehicle = null,
  loading = false,
  error = '',
  onSelectVehicle,
  onClose,
  onRetry,
}) => {
  const quotes = fareData?.quotes || {};
  const city = fareData?.city || null;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-lg font-extrabold text-[#17243A]">Choose a Ride</h3>
          <p className="text-xs text-[#687386]">
            {tripMeta?.distance
              ? `${tripMeta.distance} km · approx. ${tripMeta.time} min`
              : city?.cityName
                ? `${city.cityName} fare profile`
                : 'Select vehicle & passenger count'}
          </p>
          {city?.cityName && (
            <p className="mt-0.5 text-[11px] font-semibold text-[#687386]">
              Tariff: {city.cityName}
              {city.isDevelopmentExample ? ' (Configured IN rate)' : ''}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close vehicle selection"
          className="flex h-10 w-10 items-center justify-center rounded-full bg-[#F5F6F8] text-[#17243A] hover:bg-[#E2E6ED] transition"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Strict Indian Vehicle Capacity Passenger Count Selector */}
      <div className="rounded-2xl border border-[#E2E6ED] bg-[#F5F6F8] p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#17243A]">
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            Passengers travelling
          </span>
          <span className="text-[11px] font-medium text-[#687386]">Excludes Captain</span>
        </div>
        <div className="grid grid-cols-4 gap-2" role="group" aria-label="Passenger count">
          {PASSENGER_COUNTS.map((count) => {
            const active = passengerCount === count;
            return (
              <button
                key={count}
                type="button"
                onClick={() => onPassengerCountChange?.(count)}
                aria-pressed={active}
                className={`min-h-[42px] rounded-xl text-sm font-extrabold transition ${
                  active
                    ? 'bg-[#17243A] text-[#FFC928] shadow-xs'
                    : 'border border-[#E2E6ED] bg-white text-[#17243A] hover:border-[#17243A]/40'
                }`}
              >
                {count}
              </button>
            );
          })}
        </div>
      </div>

      {loading ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading fares">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : error ? (
        <ErrorState title="Could not load fares" message={error} onRetry={onRetry} />
      ) : (
        <div className="space-y-2.5">
          {VEHICLE_CATALOG.map((vehicle) => (
            <VehicleCard
              key={vehicle.id}
              vehicle={vehicle}
              fare={quotes[vehicle.id]?.finalFareInr ?? Fare?.[vehicle.id]}
              quote={quotes[vehicle.id] || null}
              passengerCount={passengerCount}
              etaMinutes={tripMeta?.time ?? null}
              availableCount={
                availabilityCounts ? availabilityCounts[vehicle.id] ?? 0 : null
              }
              selected={selectedVehicle === vehicle.id}
              onSelect={onSelectVehicle}
            />
          ))}
          {availabilityCounts && (
            <p className="text-center text-[11px] font-medium text-[#687386]">
              Showing online captains within {availabilityRadiusKm} km matching capacity ({passengerCount} pax)
            </p>
          )}
        </div>
      )}
    </div>
  );
};
