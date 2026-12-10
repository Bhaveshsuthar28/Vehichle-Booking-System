import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Home as HomeIcon, MapPin, Navigation } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { FinishRide } from '../components/FinishRide.Components.jsx';
import { SocketContext } from '../context/SocketDataContext.js';
import { CaptainDataContext } from '../context/UserDataContext.jsx';
import { useDeviceLocation } from '../components/useDeviceLocation.jsx';
import { LiveTracking } from '../components/LiveTracking.jsx';
import { BrandLogo, Button, Modal, useToast } from '../components/common/index.js';
import { RideStatus } from '../components/ride/RideStatus.jsx';
import {
  CAPTAIN_ACTIVE_RIDE_KEY,
  getApiErrorMessage,
  rideService,
} from '../services/api.js';
import { haversineKm, splitAddress } from '../utils/ride.utils.js';

export const CaptainRiding = () => {
  const [finishModalOpen, setFinishModalOpen] = useState(false);
  const [isFinishing, setIsFinishing] = useState(false);
  const [finishError, setFinishError] = useState('');
  const [userLiveLocation, setUserLiveLocation] = useState(null);
  const [activeRoute, setActiveRoute] = useState(null);
  const locationSeqRef = useRef(0);
  const lastRouteFetchAtRef = useRef(0);
  const hasRouteRef = useRef(false);

  const location = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const { socket, connectWithRole } = useContext(SocketContext);
  const { captain } = useContext(CaptainDataContext);
  const { coords: captainCoords, error: locationError } = useDeviceLocation({
    enableHighAccuracy: true,
  });

  const [rideData] = useState(() => {
    if (location.state?.ride) return location.state.ride;
    try {
      const persisted = sessionStorage.getItem(CAPTAIN_ACTIVE_RIDE_KEY);
      return persisted ? JSON.parse(persisted) : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (!rideData) {
      navigate('/captain-home', { replace: true });
      return;
    }
    sessionStorage.setItem(CAPTAIN_ACTIVE_RIDE_KEY, JSON.stringify(rideData));
  }, [rideData, navigate]);

  useEffect(() => {
    const cid = rideData?.captain?._id || captain?._id;
    if (!socket || !cid) return undefined;
    connectWithRole?.('captain');
    const emitJoin = () => socket.emit('join', { userType: 'Captain', userId: cid });
    if (socket.connected) emitJoin();
    socket.on('connect', emitJoin);
    return () => socket.off('connect', emitJoin);
  }, [socket, rideData?.captain?._id, captain?._id, connectWithRole]);

  useEffect(() => {
    if (!socket) return undefined;
    const handleUserLocation = ({ location: loc }) => {
      if (loc) setUserLiveLocation(loc);
    };
    socket.on('user-location', handleUserLocation);
    return () => socket.off('user-location', handleUserLocation);
  }, [socket]);

  useEffect(() => {
    const cid = rideData?.captain?._id || captain?._id;
    if (!socket || !cid || !captainCoords) return;
    locationSeqRef.current += 1;
    socket.emit('captain:location:update', {
      userId: cid,
      rideId: rideData?._id,
      location: { lat: captainCoords.lat, lng: captainCoords.lng },
      seq: locationSeqRef.current,
      ts: Date.now(),
    });
  }, [socket, rideData?._id, rideData?.captain?._id, captain?._id, captainCoords]);

  useEffect(() => {
    if (!rideData?._id) return undefined;
    const now = Date.now();
    if (hasRouteRef.current && lastRouteFetchAtRef.current && now - lastRouteFetchAtRef.current < 15000) {
      return undefined;
    }
    let active = true;
    rideService
      .getRideRoute(rideData._id, 'captain', captainCoords)
      .then((res) => {
        if (active && res.data) {
          hasRouteRef.current = true;
          lastRouteFetchAtRef.current = Date.now();
          setActiveRoute(res.data);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [rideData?._id, captainCoords]);

  const handleFinishRide = async () => {
    if (!rideData?._id || isFinishing) return;
    setIsFinishing(true);
    setFinishError('');

    try {
      await rideService.endRide(rideData._id);
      sessionStorage.removeItem(CAPTAIN_ACTIVE_RIDE_KEY);
      setFinishModalOpen(false);
      toast.success('Ride completed!');
      navigate('/captain-home', { replace: true });
    } catch (error) {
      const msg = getApiErrorMessage(error, 'Failed to complete ride. Please try again.');
      setFinishError(msg);
      toast.error(msg);
    } finally {
      setIsFinishing(false);
    }
  };

  const liveDistance = useMemo(
    () => haversineKm(captainCoords, userLiveLocation),
    [captainCoords, userLiveLocation]
  );

  if (!rideData) return null;

  const destinationParts = splitAddress(rideData.destination);

  return (
    <div className="flex h-dvh min-h-[560px] flex-col bg-[#F5F6F8]">
      <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between border-b border-[#E2E6ED] bg-white px-4">
        <BrandLogo size="sm" showBadge badgeText="On Trip" />
        <Link
          to="/captain-home"
          aria-label="Back to Captain dashboard"
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#E2E6ED] px-3 py-1.5 text-xs font-bold text-[#17243A] hover:bg-[#F5F6F8]"
        >
          <HomeIcon className="h-4 w-4" />
          <span>Dashboard</span>
        </Link>
      </header>

      <div className="relative min-h-[320px] w-full flex-1">
        <div className="absolute inset-0">
          <LiveTracking
            pickupAddress={rideData.pickup}
            destinationAddress={rideData.destination}
            pickupCoords={rideData.pickupCoords || null}
            destinationCoords={rideData.destinationCoords || activeRoute?.destination || null}
            userLocation={userLiveLocation}
            captainLocation={
              captainCoords ? { lat: captainCoords.lat, lng: captainCoords.lng } : null
            }
            vehicleType={rideData?.vehicleType || captain?.vehicle?.vehicleType || 'car'}
            routeGeometry={activeRoute?.geometry || null}
            routePhase={activeRoute?.phase || 'TO_DESTINATION'}
            routeMeta={activeRoute}
            heightClass="h-full"
            locationError={locationError}
          />
        </div>
      </div>

      <div className="border-t border-[#E2E6ED] bg-white p-4 shadow-rm-sheet pb-safe">
        <div className="mx-auto flex max-w-2xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <RideStatus status="ongoing" />
              {liveDistance != null && (
                <span className="text-xs font-semibold text-[#687386]">
                  Passenger {liveDistance} km away
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 text-sm font-bold text-[#17243A]">
              <MapPin className="h-4 w-4 shrink-0 text-[#DC4545]" aria-hidden="true" />
              <span className="truncate">
                Drop: {destinationParts.heading || rideData.destination}
              </span>
            </div>
          </div>

          <div className="flex gap-2.5 shrink-0">
            <a
              href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
                rideData.destination || ''
              )}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#E2E6ED] bg-[#F5F6F8] px-3.5 py-2 text-sm font-semibold text-[#17243A] hover:bg-[#E2E6ED] transition"
            >
              <Navigation className="h-4 w-4" />
              <span>Navigate</span>
            </a>

            <Button
              variant="success"
              onClick={() => {
                setFinishError('');
                setFinishModalOpen(true);
              }}
            >
              Complete Ride
            </Button>
          </div>
        </div>
      </div>

      <Modal
        open={finishModalOpen}
        onClose={() => {
          if (!isFinishing) setFinishModalOpen(false);
        }}
        variant="sheet"
        showClose={false}
      >
        <FinishRide
          ride={rideData}
          isFinishing={isFinishing}
          error={finishError}
          onFinishRide={handleFinishRide}
          onClose={() => setFinishModalOpen(false)}
        />
      </Modal>
    </div>
  );
};
