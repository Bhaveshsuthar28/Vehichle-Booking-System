import { useCallback, useEffect, useState } from 'react';
import { Clock, MapPin } from 'lucide-react';
import { Link } from 'react-router-dom';
import { PassengerLayout } from '../../components/layout/PassengerLayout.jsx';
import {
  Button,
  EmptyState,
  ErrorState,
  Modal,
  Skeleton,
} from '../../components/common/index.js';
import { RideHistoryCard } from '../../components/ride/RideHistoryCard.jsx';
import { FareSummary } from '../../components/ride/FareSummary.jsx';
import { CaptainCard } from '../../components/ride/CaptainCard.jsx';
import { RideStatus } from '../../components/ride/RideStatus.jsx';
import { getApiErrorMessage, rideService } from '../../services/api.js';

export const UserHistory = () => {
  const [rides, setRides] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, totalPages: 0, total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedRide, setSelectedRide] = useState(null);

  const loadHistory = useCallback(async (page = 1) => {
    setLoading(true);
    setError('');
    try {
      const response = await rideService.getUserHistory(page, 10);
      setRides(Array.isArray(response.data?.rides) ? response.data.rides : []);
      setPagination(
        response.data?.pagination || { page: 1, totalPages: 0, total: 0 }
      );
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load ride history.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHistory(1);
  }, [loadHistory]);

  return (
    <PassengerLayout
      title="Ride History"
      subtitle="View your recent trips and fare summaries."
    >
      <div className="space-y-4">
        {loading && (
          <div className="space-y-3">
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-28 w-full" />
          </div>
        )}

        {!loading && error && (
          <ErrorState
            title="Could not load ride history"
            message={error}
            onRetry={() => loadHistory(pagination.page)}
          />
        )}

        {!loading && !error && rides.length === 0 && (
          <EmptyState
            icon={<Clock className="h-6 w-6" />}
            title="No rides yet"
            description="Once you request a ride on RideMesh, your trip history will appear here."
            action={
              <Link to="/home">
                <Button leftIcon={<MapPin className="h-4 w-4" />}>
                  Book a Ride
                </Button>
              </Link>
            }
          />
        )}

        {!loading && !error && rides.length > 0 && (
          <>
            <div className="space-y-3">
              {rides.map((ride) => (
                <RideHistoryCard
                  key={ride._id}
                  ride={ride}
                  onSelect={(r) => setSelectedRide(r)}
                />
              ))}
            </div>

            {pagination.totalPages > 1 && (
              <div className="flex items-center justify-between pt-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pagination.page <= 1}
                  onClick={() => loadHistory(pagination.page - 1)}
                >
                  Previous
                </Button>
                <span className="text-xs font-semibold text-[#687386]">
                  Page {pagination.page} of {pagination.totalPages} ({pagination.total} trips)
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pagination.page >= pagination.totalPages}
                  onClick={() => loadHistory(pagination.page + 1)}
                >
                  Next
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      <Modal
        open={Boolean(selectedRide)}
        onClose={() => setSelectedRide(null)}
        title="Ride Details"
      >
        {selectedRide && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <RideStatus status={selectedRide.status} />
              <span className="text-xs text-[#687386]">
                ID: {selectedRide._id?.slice(-8) || 'N/A'}
              </span>
            </div>
            {selectedRide.captain && <CaptainCard captain={selectedRide.captain} />}
            <FareSummary
              pickup={selectedRide.pickup}
              destination={selectedRide.destination}
              fare={selectedRide.fare}
              distanceKm={selectedRide.distance ?? null}
              durationMin={selectedRide.durations ?? null}
            />
          </div>
        )}
      </Modal>
    </PassengerLayout>
  );
};
