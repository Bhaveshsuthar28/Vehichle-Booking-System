import { useState } from 'react';
import { ChevronDown, ChevronUp, Clock, Navigation, Users } from 'lucide-react';
import {
  formatCurrency,
  formatDuration,
} from '../../utils/ride.utils.js';

const formatDistanceKm = (km) => {
  const num = Number(km);
  if (!Number.isFinite(num) || num <= 0) return '--';
  return `${num.toFixed(1)} km`;
};

const formatPaise = (paise) => {
  const num = Number(paise);
  if (!Number.isFinite(num)) return '--';
  return `₹${(num / 100).toFixed(2)}`;
};

export const FareSummary = ({
  pickup,
  destination,
  fare,
  distanceKm,
  durationMin,
  breakdown = null,
  passengerCount = null,
  city = null,
  rightSlot = null,
}) => {
  const [showDetails, setShowDetails] = useState(Boolean(breakdown));

  const cityName = breakdown?.cityName || city?.cityName;

  return (
    <div className="rounded-2xl border border-[#E2E6ED] bg-[#F5F6F8] p-4 space-y-3">
      <div className="space-y-2.5">
        <div className="flex items-start gap-2.5">
          <span className="mt-1.5 h-2.5 w-2.5 rounded-full bg-[#16A36A] shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#687386]">
              Pickup
            </p>
            <p className="text-sm font-semibold text-[#17243A] break-words">
              {pickup || 'Current location'}
            </p>
          </div>
        </div>

        <div className="ml-1 h-3 border-l-2 border-dashed border-[#E2E6ED]" />

        <div className="flex items-start gap-2.5">
          <span className="mt-1.5 h-2.5 w-2.5 rounded-full bg-[#DC4545] shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#687386]">
              Destination
            </p>
            <p className="text-sm font-semibold text-[#17243A] break-words">
              {destination || '--'}
            </p>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E6ED] pt-3">
        <div className="flex flex-wrap items-center gap-3 text-xs font-semibold text-[#687386]">
          {distanceKm != null && (
            <span className="inline-flex items-center gap-1">
              <Navigation className="h-3.5 w-3.5 text-[#17243A]" />
              {formatDistanceKm(distanceKm)}
            </span>
          )}
          {durationMin != null && (
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3.5 w-3.5 text-[#17243A]" />
              {formatDuration(durationMin)}
            </span>
          )}
          {passengerCount != null && (
            <span className="inline-flex items-center gap-1">
              <Users className="h-3.5 w-3.5 text-[#17243A]" />
              {passengerCount} {Number(passengerCount) === 1 ? 'pax' : 'pax'}
            </span>
          )}
        </div>

        {rightSlot || (
          <div className="text-right">
            <span className="text-xs font-medium text-[#687386]">Est. Fare </span>
            <span className="text-lg font-extrabold text-[#17243A]">
              {formatCurrency(fare)}
            </span>
          </div>
        )}
      </div>

      {breakdown && (
        <div className="border-t border-[#E2E6ED] pt-2.5">
          <button
            type="button"
            onClick={() => setShowDetails((prev) => !prev)}
            className="flex w-full items-center justify-between text-xs font-bold text-[#17243A]"
          >
            <span>
              {cityName ? `${cityName} Tariff Breakdown` : 'Fare Breakdown'}
              {breakdown.minimumApplied ? ' (Min. fare applied)' : ''}
            </span>
            {showDetails ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>

          {showDetails && (
            <div className="mt-2 space-y-1 text-xs text-[#687386]">
              <div className="flex justify-between">
                <span>Base fare</span>
                <span className="font-semibold text-[#17243A]">{formatPaise(breakdown.baseFarePaise)}</span>
              </div>
              <div className="flex justify-between">
                <span>Distance charge ({formatDistanceKm(breakdown.distanceKm ?? distanceKm)})</span>
                <span className="font-semibold text-[#17243A]">{formatPaise(breakdown.distanceFarePaise)}</span>
              </div>
              <div className="flex justify-between">
                <span>Time charge ({formatDuration(breakdown.durationMin ?? durationMin)})</span>
                <span className="font-semibold text-[#17243A]">{formatPaise(breakdown.timeFarePaise)}</span>
              </div>
              {Number(breakdown.demandAdjustmentPaise || 0) > 0 && (
                <div className="flex justify-between">
                  <span>Demand adjustment ({breakdown.demandMultiplier}x)</span>
                  <span className="font-semibold text-[#E7A522]">
                    +{formatPaise(breakdown.demandAdjustmentPaise)}
                  </span>
                </div>
              )}
              <div className="flex justify-between">
                <span>Platform fee</span>
                <span className="font-semibold text-[#17243A]">{formatPaise(breakdown.platformFeePaise)}</span>
              </div>
              <div className="flex justify-between">
                <span>GST ({breakdown.gstPercent ?? 5}%)</span>
                <span className="font-semibold text-[#17243A]">{formatPaise(breakdown.taxPaise)}</span>
              </div>
              {breakdown.cancellationPolicy && (
                <p className="pt-1 text-[11px] text-[#687386]">
                  Cancellation: Free before acceptance • {formatPaise(breakdown.cancellationPolicy.afterAcceptancePaise)} after acceptance • {formatPaise(breakdown.cancellationPolicy.afterArrivalPaise)} after arrival.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
