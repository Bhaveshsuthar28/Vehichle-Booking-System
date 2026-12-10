import { useCallback, useEffect, useMemo, useState } from 'react';
import { Wallet } from 'lucide-react';
import { Link } from 'react-router-dom';
import { CaptainLayout } from '../../components/layout/CaptainLayout.jsx';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Modal,
  Skeleton,
} from '../../components/common/index.js';
import { RideHistoryCard } from '../../components/ride/RideHistoryCard.jsx';
import { FareSummary } from '../../components/ride/FareSummary.jsx';
import { RideStatus } from '../../components/ride/RideStatus.jsx';
import { getApiErrorMessage, rideService } from '../../services/api.js';
import { formatCurrency } from '../../utils/ride.utils.js';

export const CaptainEarnings = () => {
  const [rides, setRides] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, totalPages: 0, total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedRide, setSelectedRide] = useState(null);

  const loadHistory = useCallback(async (page = 1) => {
    setLoading(true);
    setError('');
    try {
      const response = await rideService.getCaptainHistory(page, 10);
      setRides(Array.isArray(response.data?.rides) ? response.data.rides : []);
      setPagination(
        response.data?.pagination || { page: 1, totalPages: 0, total: 0 }
      );
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load captain ride history.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHistory(1);
  }, [loadHistory]);

  const pageStats = useMemo(() => {
    const completed = rides.filter((r) => r.status === 'completed');
    const pageTotalFare = completed.reduce((sum, r) => sum + (Number(r.fare) || 0), 0);
    return {
      completedCount: completed.length,
      pageTotalFare,
    };
  }, [rides]);

  return (
    <CaptainLayout
      title="Earnings & Trips"
      subtitle="Your assigned rides and completed trip fares."
    >
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Card padding="p-4">
            <p className="text-xs font-bold uppercase tracking-wider text-[#687386]">
              Page Completed Fares
            </p>
            <p className="mt-1 text-2xl font-extrabold text-[#17243A]">
              {loading ? '--' : formatCurrency(pageStats.pageTotalFare)}
            </p>
            <p className="mt-0.5 text-xs text-[#687386]">From rides shown below</p>
          </Card>
          <Card padding="p-4">
            <p className="text-xs font-bold uppercase tracking-wider text-[#687386]">
              Completed (This Page)
            </p>
            <p className="mt-1 text-2xl font-extrabold text-[#17243A]">
              {loading ? '--' : pageStats.completedCount}
            </p>
            <p className="mt-0.5 text-xs text-[#687386]">Cash settlement</p>
          </Card>
          <Card padding="p-4">
            <p className="text-xs font-bold uppercase tracking-wider text-[#687386]">
              Total Assigned Trips
            </p>
            <p className="mt-1 text-2xl font-extrabold text-[#17243A]">
              {loading ? '--' : pagination.total}
            </p>
            <p className="mt-0.5 text-xs text-[#687386]">All statuses</p>
          </Card>
        </div>

        {loading && (
          <div className="space-y-3">
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-28 w-full" />
          </div>
        )}

        {!loading && error && (
          <ErrorState
            title="Could not load trips"
            message={error}
            onRetry={() => loadHistory(pagination.page)}
          />
        )}

        {!loading && !error && rides.length === 0 && (
          <EmptyState
            icon={<Wallet className="h-6 w-6" />}
            title="No assigned trips yet"
            description="Accept ride requests from your Captain Dashboard to see completed trips and fares here."
            action={
              <Link to="/captain-home">
                <Button variant="primary">Back to Dashboard</Button>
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
                  Page {pagination.page} of {pagination.totalPages}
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
        title="Trip Details"
      >
        {selectedRide && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <RideStatus status={selectedRide.status} />
              <span className="text-xs text-[#687386]">
                ID: {selectedRide._id?.slice(-8) || 'N/A'}
              </span>
            </div>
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
    </CaptainLayout>
  );
};
