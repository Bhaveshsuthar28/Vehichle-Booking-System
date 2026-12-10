import { Clock, LocateFixed, MapPin, Search, X } from 'lucide-react';
import { EmptyState, ErrorState, Skeleton } from './common/States.jsx';

export const LocationSearchPanel = ({
  suggestions = [],
  activeField = null,
  query = '',
  loading = false,
  error = '',
  recentLocations = [],
  showUseCurrent = false,
  currentLocationLoading = false,
  locationError = '',
  onUseCurrentLocation,
  onSelectLocation,
  onRetry,
  onClearRecent,
}) => {
  const list = Array.isArray(suggestions) ? suggestions : [];
  const trimmedQuery = (query ?? '').trim();

  const handleSelect = (item) => {
    const label = typeof item === 'string' ? item : item?.name;
    if (!label) return;
    onSelectLocation?.(label);
  };

  return (
    <div className="space-y-3 pb-4">
      {activeField === 'pickup' && (
        <button
          type="button"
          onClick={onUseCurrentLocation}
          disabled={!showUseCurrent || currentLocationLoading}
          className="flex min-h-[50px] w-full items-center gap-3 rounded-2xl border border-[#FFC928] bg-[#FFC928]/15 px-3.5 py-2.5 text-left transition hover:bg-[#FFC928]/25 disabled:opacity-55 disabled:cursor-not-allowed"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#FFC928] text-[#17243A]">
            <LocateFixed className={`h-4 w-4 ${currentLocationLoading ? 'animate-pulse' : ''}`} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-[#17243A]">
              {currentLocationLoading ? 'Detecting current location...' : 'Use current GPS location'}
            </p>
            <p className="truncate text-xs text-[#687386]">
              {locationError
                ? locationError
                : showUseCurrent
                ? 'Automatically fill pickup from your device'
                : 'Waiting for GPS permission...'}
            </p>
          </div>
        </button>
      )}

      {loading && (
        <div className="space-y-2.5 pt-1" aria-busy="true" aria-label="Searching locations">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      )}

      {!loading && error && (
        <ErrorState
          title="Could not load suggestions"
          message={error}
          onRetry={onRetry}
        />
      )}

      {!loading && !error && list.length > 0 && (
        <div className="divide-y divide-[#F5F6F8] rounded-2xl border border-[#E2E6ED] bg-white">
          {list.map((element, index) => {
            const label =
              typeof element === 'string'
                ? element
                : element?.name ?? 'Unknown location';
            return (
              <button
                key={element?.place_id ?? `${label}-${index}`}
                type="button"
                onClick={() => handleSelect(element)}
                className="flex min-h-[54px] w-full items-center gap-3 px-3.5 py-2.5 text-left transition hover:bg-[#F5F6F8] first:rounded-t-2xl last:rounded-b-2xl"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F5F6F8] text-[#17243A]">
                  <MapPin className="h-4 w-4" aria-hidden="true" />
                </span>
                <span className="line-clamp-2 text-sm font-medium text-[#17243A]">
                  {label}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {!loading && !error && trimmedQuery.length >= 3 && list.length === 0 && (
        <EmptyState
          icon={<Search className="h-5 w-5" />}
          title="No matching locations"
          description={`No places found for "${trimmedQuery}". Try a nearby landmark or street name.`}
        />
      )}

      {!loading && !error && trimmedQuery.length < 3 && (
        <div className="space-y-2 pt-1">
          {recentLocations.length > 0 ? (
            <>
              <div className="flex items-center justify-between px-1">
                <span className="text-xs font-bold uppercase tracking-wider text-[#687386]">
                  Recent places
                </span>
                {onClearRecent && (
                  <button
                    type="button"
                    onClick={onClearRecent}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#687386] hover:text-[#17243A]"
                  >
                    <X className="h-3 w-3" /> Clear
                  </button>
                )}
              </div>
              <div className="divide-y divide-[#F5F6F8] rounded-2xl border border-[#E2E6ED] bg-white">
                {recentLocations.map((loc) => (
                  <button
                    key={loc}
                    type="button"
                    onClick={() => handleSelect(loc)}
                    className="flex min-h-[50px] w-full items-center gap-3 px-3.5 py-2.5 text-left transition hover:bg-[#F5F6F8] first:rounded-t-2xl last:rounded-b-2xl"
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#F5F6F8] text-[#687386]">
                      <Clock className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <span className="truncate text-sm font-medium text-[#17243A]">
                      {loc}
                    </span>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p className="px-1 text-xs text-[#687386]">
              Type at least 3 characters to search pickup or drop-off addresses.
            </p>
          )}
        </div>
      )}
    </div>
  );
};
