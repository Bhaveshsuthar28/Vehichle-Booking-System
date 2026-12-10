import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { LogOut } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { CaptainInfo } from '../components/Captain.Info.jsx';
import { RidePopUp } from '../components/RidePopUp.jsx';
import { ConfirmRidePopup } from '../components/ConfirmridePopup.jsx';
import { LiveTracking } from '../components/LiveTracking.jsx';
import { useDeviceLocation } from '../components/useDeviceLocation.jsx';
import { CaptainLayout } from '../components/layout/CaptainLayout.jsx';
import { ConfirmationDialog, Modal, useToast } from '../components/common/index.js';
import { SocketContext } from '../context/SocketDataContext.js';
import { CaptainDataContext } from '../context/UserDataContext.jsx';
import {
  CAPTAIN_ACTIVE_RIDE_KEY,
  authService,
  getApiErrorMessage,
  rideService,
} from '../services/api.js';
import { haversineKm } from '../utils/ride.utils.js';

export const CapatainHome = () => {
  const [isOnline, setIsOnline] = useState(true);
  const [ridePopupOpen, setRidePopupOpen] = useState(false);
  const [confirmOtpOpen, setConfirmOtpOpen] = useState(false);
  const [ride, setRide] = useState(null);
  const [isConfirmingRide, setIsConfirmingRide] = useState(false);
  const [confirmError, setConfirmError] = useState('');
  const [offerClosedNotice, setOfferClosedNotice] = useState('');
  const [userLiveLocation, setUserLiveLocation] = useState(null);
  const [logoutDialogOpen, setLogoutDialogOpen] = useState(false);
  const [activeRoute, setActiveRoute] = useState(null);
  const locationSeqRef = useRef(0);
  const lastRouteFetchAtRef = useRef(0);
  const hasRouteRef = useRef(false);

  const { socket, isConnected, connectWithRole, disconnectSocket } = useContext(SocketContext);
  const { captain, setCaptain, logoutCaptain } = useContext(CaptainDataContext);
  const { coords: captainCoords, error: locationError } = useDeviceLocation({
    enableHighAccuracy: true,
    enabled: isOnline,
  });
  const latestCoordsRef = useRef(null);
  latestCoordsRef.current = captainCoords;
  const activeRideIdRef = useRef(null);
  activeRideIdRef.current = confirmOtpOpen ? ride?._id || null : null;

  const navigate = useNavigate();
  const toast = useToast();

  // Recover active ride if captain refreshed or closed browser mid-ride
  useEffect(() => {
    if (!captain?._id) return undefined;
    let active = true;
    rideService
      .getCaptainActiveRide()
      .then((res) => {
        if (!active) return;
        const activeRide = res.data?.ride;
        if (activeRide?.status === 'ongoing') {
          sessionStorage.setItem(CAPTAIN_ACTIVE_RIDE_KEY, JSON.stringify(activeRide));
          navigate('/captain-riding', { state: { ride: activeRide }, replace: true });
        } else if (activeRide?.status === 'accepted') {
          setRide(activeRide);
          setConfirmOtpOpen(true);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [captain?._id, navigate]);

  // Sync backend captain online status & connect authenticated socket
  useEffect(() => {
    if (!captain?._id || !socket) return undefined;

    if (!isOnline) {
      return undefined;
    }

    connectWithRole?.('captain');
    const coords = latestCoordsRef.current;
    authService
      .updateCaptainStatus(
        'active',
        coords ? { lat: coords.lat, lng: coords.lng } : null
      )
      .then((res) => {
        if (res.data?.captain) setCaptain(res.data.captain);
      })
      .catch(() => {});

    const emitJoin = () => {
      socket.emit('join', { userType: 'Captain', userId: captain._id });
    };

    if (socket.connected) {
      emitJoin();
    }
    socket.on('connect', emitJoin);

    const heartbeatInterval = setInterval(() => {
      if (socket.connected) {
        socket.emit('captain-heartbeat');
        if (latestCoordsRef.current) {
          locationSeqRef.current += 1;
          socket.emit('captain:location:update', {
            userId: captain._id,
            rideId: activeRideIdRef.current || undefined,
            location: {
              lat: latestCoordsRef.current.lat,
              lng: latestCoordsRef.current.lng,
            },
            seq: locationSeqRef.current,
            ts: Date.now(),
          });
        }
      }
    }, 15_000);

    return () => {
      socket.off('connect', emitJoin);
      clearInterval(heartbeatInterval);
    };
  }, [captain?._id, socket, isOnline, connectWithRole, setCaptain]);

  // Listen for incoming rides, cancellations, and passenger location updates
  useEffect(() => {
    if (!socket || !captain?._id) return undefined;

    const handleNewRide = (payload) => {
      if (!isOnline || confirmOtpOpen) return;
      setRide(payload);
      setConfirmError('');
      setOfferClosedNotice('');
      setRidePopupOpen(true);
      toast.info('New ride request received!');
    };

    const handleOfferClosed = (payload) => {
      if (!payload?.rideId) return;
      setRide((current) => {
        if (current?._id === payload.rideId) {
          const msg = payload.message || 'Ride accepted by another Captain.';
          setOfferClosedNotice(msg);
          toast.info(msg);
        }
        return current;
      });
    };

    const handleRideCancelled = () => {
      setRidePopupOpen(false);
      setConfirmOtpOpen(false);
      setRide(null);
      setOfferClosedNotice('');
      setUserLiveLocation(null);
      sessionStorage.removeItem(CAPTAIN_ACTIVE_RIDE_KEY);
      toast.warning('Passenger cancelled the ride.');
    };

    const handleUserLocation = ({ location }) => {
      if (location) setUserLiveLocation(location);
    };

    socket.on('new-ride', handleNewRide);
    socket.on('ride-offer-closed', handleOfferClosed);
    socket.on('ride-cancelled', handleRideCancelled);
    socket.on('user-location', handleUserLocation);

    return () => {
      socket.off('new-ride', handleNewRide);
      socket.off('ride-offer-closed', handleOfferClosed);
      socket.off('ride-cancelled', handleRideCancelled);
      socket.off('user-location', handleUserLocation);
    };
  }, [socket, captain?._id, isOnline, confirmOtpOpen, toast]);

  // Broadcast captain GPS location when online with monotonic seq
  useEffect(() => {
    if (!socket || !captain?._id || !captainCoords || !isOnline) return;
    locationSeqRef.current += 1;
    socket.emit('captain:location:update', {
      userId: captain._id,
      rideId: confirmOtpOpen ? ride?._id : undefined,
      location: { lat: captainCoords.lat, lng: captainCoords.lng },
      seq: locationSeqRef.current,
      ts: Date.now(),
    });
  }, [socket, captain?._id, captainCoords, isOnline, confirmOtpOpen, ride?._id]);

  // Fetch TO_PICKUP route from backend once Captain accepts ride
  useEffect(() => {
    if (!confirmOtpOpen || !ride?._id) {
      hasRouteRef.current = false;
      setActiveRoute(null);
      return undefined;
    }
    const now = Date.now();
    if (hasRouteRef.current && lastRouteFetchAtRef.current && now - lastRouteFetchAtRef.current < 15000) {
      return undefined;
    }
    let active = true;
    rideService
      .getRideRoute(ride._id, 'captain', captainCoords)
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
  }, [confirmOtpOpen, ride?._id, captainCoords]);

  const handleToggleOnline = async () => {
    if (confirmOtpOpen) return;
    const next = !isOnline;
    setIsOnline(next);
    try {
      const res = await authService.updateCaptainStatus(
        next ? 'active' : 'inactive',
        next && captainCoords ? { lat: captainCoords.lat, lng: captainCoords.lng } : null
      );
      if (res.data?.captain) setCaptain(res.data.captain);
      toast.info(
        next
          ? 'You are now Online and listening for rides.'
          : 'You are Offline. Incoming ride alerts paused.'
      );
    } catch (err) {
      setIsOnline(!next);
      toast.error(getApiErrorMessage(err, 'Failed to update availability status.'));
    }
  };

  const handleRejectRide = async () => {
    const rideId = ride?._id;
    setRidePopupOpen(false);
    setRide(null);
    if (!rideId) return;
    try {
      await rideService.rejectRide(rideId);
    } catch {
      // Ignore if ride was already taken or expired
    }
  };

  const handleAcceptRide = async () => {
    if (isConfirmingRide || !ride?._id) return;
    setIsConfirmingRide(true);
    setConfirmError('');

    try {
      const response = await rideService.confirmRide(ride._id);
      if (response.data) {
        setRide(response.data);
      }
      setRidePopupOpen(false);
      setConfirmOtpOpen(true);
      toast.success('Ride accepted! Head to pickup and verify passenger OTP.');
    } catch (error) {
      const msg = getApiErrorMessage(
        error,
        'Unable to accept ride. It may have been taken by another captain.'
      );
      setConfirmError(msg);
      toast.error(msg);
    } finally {
      setIsConfirmingRide(false);
    }
  };

  const handleLogout = async () => {
    await logoutCaptain();
    disconnectSocket?.();
    setLogoutDialogOpen(false);
    toast.info('Signed out from Captain Portal.');
    navigate('/captain-login', { replace: true });
  };

  const distanceToUser = useMemo(
    () => haversineKm(captainCoords, userLiveLocation),
    [captainCoords, userLiveLocation]
  );

  return (
    <CaptainLayout
      fullBleed
      hideBottomNav={ridePopupOpen || confirmOtpOpen}
      rightSlot={
        <button
          type="button"
          onClick={() => setLogoutDialogOpen(true)}
          aria-label="Sign out"
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#E2E6ED] px-3 py-1.5 text-xs font-bold text-[#17243A] hover:bg-[#F5F6F8] transition"
        >
          <LogOut className="h-4 w-4 text-[#DC4545]" />
          <span className="hidden sm:inline">Sign Out</span>
        </button>
      }
    >
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-4 pb-24 md:pb-8 sm:px-6 lg:grid lg:grid-cols-12 lg:items-start">
        <div className="h-[44vh] min-h-[260px] lg:h-[calc(100vh-7rem)] lg:col-span-7 rounded-3xl overflow-hidden border border-[#E2E6ED] shadow-rm-sm">
          <LiveTracking
            pickupAddress={ride ? ride.pickup : null}
            destinationAddress={ride ? ride.destination : null}
            pickupCoords={ride?.pickupCoords || null}
            destinationCoords={ride?.destinationCoords || null}
            userLocation={ride ? userLiveLocation : null}
            captainLocation={
              captainCoords ? { lat: captainCoords.lat, lng: captainCoords.lng } : null
            }
            vehicleType={ride?.vehicleType || captain?.vehicle?.vehicleType || 'car'}
            routeGeometry={activeRoute?.geometry || null}
            routePhase={confirmOtpOpen ? activeRoute?.phase || 'TO_PICKUP' : null}
            routeMeta={activeRoute}
            heightClass="h-full"
            roundedClass="rounded-3xl"
            locationError={locationError}
          />
        </div>

        <div className="lg:col-span-5">
          <CaptainInfo
            isOnline={isOnline}
            hasActiveRide={confirmOtpOpen}
            onToggleOnline={handleToggleOnline}
            isSocketConnected={isConnected}
            hasGps={Boolean(captainCoords)}
            locationError={locationError}
          />
        </div>
      </div>

      <Modal
        open={ridePopupOpen}
        onClose={() => {
          if (!isConfirmingRide) setRidePopupOpen(false);
        }}
        variant="sheet"
        showClose={false}
      >
        <RidePopUp
          ride={ride}
          distanceKm={distanceToUser}
          isConfirming={isConfirmingRide}
          error={confirmError}
          closedNotice={offerClosedNotice}
          onAccept={handleAcceptRide}
          onIgnore={handleRejectRide}
        />
      </Modal>

      <Modal
        open={confirmOtpOpen}
        onClose={() => setConfirmOtpOpen(false)}
        variant="sheet"
        showClose={false}
      >
        <ConfirmRidePopup
          ride={ride}
          distanceKm={distanceToUser}
          onClose={() => setConfirmOtpOpen(false)}
          onRideUpdated={(updated) => setRide(updated)}
          onRideReleased={() => {
            setConfirmOtpOpen(false);
            setRidePopupOpen(false);
            setRide(null);
            setOfferClosedNotice('');
            setUserLiveLocation(null);
            setActiveRoute(null);
            hasRouteRef.current = false;
          }}
        />
      </Modal>

      <ConfirmationDialog
        open={logoutDialogOpen}
        onClose={() => setLogoutDialogOpen(false)}
        onConfirm={handleLogout}
        title="Sign out from Captain Portal?"
        description="You will stop receiving ride requests on this device until you sign in again."
        confirmLabel="Sign Out"
        cancelLabel="Stay Online"
        confirmVariant="danger"
      />
    </CaptainLayout>
  );
};
