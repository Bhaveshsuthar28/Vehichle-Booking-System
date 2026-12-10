import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ChevronDown, ArrowRight } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { SocketContext } from '../context/SocketDataContext.js';
import { UserDataContext } from '../context/UserDataContext.jsx';
import { PassengerLayout } from '../components/layout/PassengerLayout.jsx';
import { Button, useToast } from '../components/common/index.js';
import {
  CurrentLocationIconButton,
  LocationInput,
} from '../components/ride/LocationInput.jsx';
import { LocationSearchPanel } from '../components/LocationPanel.components.jsx';
import { VehiclePanel } from '../components/Vehicle.price.components.jsx';
import { ConfirmedVehicle } from '../components/Confirmed.vehicle.jsx';
import { LookingRide } from '../components/LookingForDriver.jsx';
import { WaitingForDriver } from '../components/WaitingForDriverPanel.jsx';
import { LiveTracking } from '../components/LiveTracking.jsx';
import { useDeviceLocation } from '../components/useDeviceLocation.jsx';
import {
  USER_ACTIVE_RIDE_KEY,
  availabilityService,
  getApiErrorMessage,
  mapService,
  rideService,
} from '../services/api.js';
import { VEHICLE_CATALOG } from '../utils/ride.utils.js';
import { VEHICLE_CAPACITY_MAP } from '../utils/indiaVehicleValidation.js';
import { VehicleIcon } from '../components/ride/VehicleCard.jsx';

const RECENT_LOCATIONS_KEY = 'ridemesh_recent_locations';

const readRecentLocations = () => {
  try {
    const raw = localStorage.getItem(RECENT_LOCATIONS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const persistRecentLocation = (address) => {
  if (!address || typeof address !== 'string') return readRecentLocations();
  const clean = address.trim();
  if (!clean) return readRecentLocations();
  const next = [clean, ...readRecentLocations().filter((x) => x !== clean)].slice(0, 5);
  try {
    localStorage.setItem(RECENT_LOCATIONS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota issues
  }
  return next;
};

export const Home = () => {
  const [pick, setPick] = useState('');
  const [destination, setDestination] = useState('');
  const [activeField, setActiveField] = useState(null);
  const [searchOpen, setSearchOpen] = useState(false);

  // Booking step: 'idle' | 'vehicle' | 'confirm' | 'looking' | 'waiting'
  const [bookingStep, setBookingStep] = useState('idle');

  const [pickupSuggestions, setPickupSuggestions] = useState([]);
  const [destinationSuggestions, setDestinationSuggestions] = useState([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [suggestionsError, setSuggestionsError] = useState('');
  const [recentLocations, setRecentLocations] = useState(readRecentLocations);

  const [fare, setFare] = useState({});
  const [fareData, setFareData] = useState(null);
  const [tripMeta, setTripMeta] = useState(null);
  const [fareLoading, setFareLoading] = useState(false);
  const [fareError, setFareError] = useState('');

  const [passengerCount, setPassengerCount] = useState(1);
  const [vehicleType, setVehicleType] = useState(null);
  const [isCreatingRide, setIsCreatingRide] = useState(false);
  const [isCancellingRide, setIsCancellingRide] = useState(false);
  const [createRideError, setCreateRideError] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(null);
  const [activeRoute, setActiveRoute] = useState(null);
  const lastRouteFetchAtRef = useRef(0);
  const hasRouteRef = useRef(false);
  const [rideInfo, setRideInfo] = useState(() => {
    try {
      const saved = sessionStorage.getItem(USER_ACTIVE_RIDE_KEY);
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [waitingMinimized, setWaitingMinimized] = useState(false);
  const [captainLiveLocation, setCaptainLiveLocation] = useState(null);
  const [isResolvingPickup, setIsResolvingPickup] = useState(false);
  const [tripValidationError, setTripValidationError] = useState('');

  const [availability, setAvailability] = useState({
    counts: null,
    cells: [],
    radiusKm: 5,
    available: true,
    stale: false,
    loading: false,
    error: '',
    timestamp: null,
  });
  const [availabilityAnchor, setAvailabilityAnchor] = useState(null);
  const lastAvailabilityFetchRef = useRef({ lat: null, lng: null, ts: 0 });

  const { socket, isConnected, connectWithRole } = useContext(SocketContext);
  const { user } = useContext(UserDataContext);
  const navigate = useNavigate();
  const toast = useToast();

  const { coords: userCoords, error: locationError } = useDeviceLocation({
    enableHighAccuracy: true,
  });
  const userMapLocation = userCoords ? { lat: userCoords.lat, lng: userCoords.lng } : null;
  const GEOAPIFY_API_KEY = import.meta.env.VITE_GEOAPIFY_API_KEY;

  const suggestAbortRef = useRef(null);

  // Recover active ride from backend across browser close/refresh
  useEffect(() => {
    if (!user?._id) return undefined;
    let active = true;
    rideService
      .getUserActiveRide()
      .then((res) => {
        if (!active) return;
        const serverRide = res.data?.ride || null;
        if (serverRide) {
          setRideInfo(serverRide);
          sessionStorage.setItem(USER_ACTIVE_RIDE_KEY, JSON.stringify(serverRide));
        } else {
          sessionStorage.removeItem(USER_ACTIVE_RIDE_KEY);
          setRideInfo(null);
          setBookingStep((prev) =>
            prev === 'looking' || prev === 'waiting' ? 'idle' : prev
          );
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [user?._id]);

  // Restore active ride UI step if user refreshed while waiting for driver
  useEffect(() => {
    if (!rideInfo) return;
    if (rideInfo.status === 'accepted') {
      setBookingStep('waiting');
    } else if (rideInfo.status === 'ongoing') {
      navigate('/riding', { state: { ride: rideInfo }, replace: true });
    } else if (rideInfo.status === 'pending') {
      setBookingStep('looking');
    }
  }, [rideInfo, navigate]);

  // Connect authenticated socket and keep identity joined across reconnects
  useEffect(() => {
    if (!user?._id || !socket) return undefined;

    connectWithRole?.('user');

    const emitJoin = () => {
      socket.emit('join', { userType: 'user', userId: user._id });
    };

    if (socket.connected) {
      emitJoin();
    }
    socket.on('connect', emitJoin);

    return () => {
      socket.off('connect', emitJoin);
    };
  }, [user?._id, socket, connectWithRole]);

  // Listen to ride lifecycle socket events
  useEffect(() => {
    if (!socket) return undefined;

    const handleRideConfirmed = (data) => {
      setRideInfo(data);
      setBookingStep('waiting');
      setWaitingMinimized(false);
      lastRouteFetchAtRef.current = 0;
      sessionStorage.setItem(USER_ACTIVE_RIDE_KEY, JSON.stringify(data));
      toast.success('Captain assigned! Share the OTP when your ride arrives.');
    };

    const handleCaptainArrived = (data) => {
      const updated = data?.ride || (data?._id ? data : null);
      if (updated) {
        setRideInfo(updated);
        sessionStorage.setItem(USER_ACTIVE_RIDE_KEY, JSON.stringify(updated));
      } else {
        setRideInfo((prev) => {
          if (!prev) return prev;
          const next = { ...prev, arrivedAt: data?.arrivedAt || new Date().toISOString() };
          sessionStorage.setItem(USER_ACTIVE_RIDE_KEY, JSON.stringify(next));
          return next;
        });
      }
      toast.success('Your Captain has arrived at the pickup point!');
    };

    const handleRideStarted = (data) => {
      if (data) {
        setRideInfo(data);
        sessionStorage.setItem(USER_ACTIVE_RIDE_KEY, JSON.stringify(data));
        navigate('/riding', { state: { ride: data } });
      } else {
        const persisted = sessionStorage.getItem(USER_ACTIVE_RIDE_KEY);
        if (persisted) {
          navigate('/riding', { state: { ride: JSON.parse(persisted) } });
        }
      }
    };

    const handleRideCancelled = () => {
      sessionStorage.removeItem(USER_ACTIVE_RIDE_KEY);
      setRideInfo(null);
      setCaptainLiveLocation(null);
      setActiveRoute(null);
      setBookingStep('idle');
      toast.warning('Ride was cancelled.');
    };

    const handleCaptainReleased = (data) => {
      const nextRide = data?._id ? { ...data, status: 'pending', captain: null } : null;
      if (nextRide) {
        setRideInfo(nextRide);
        sessionStorage.setItem(USER_ACTIVE_RIDE_KEY, JSON.stringify(nextRide));
      }
      setCaptainLiveLocation(null);
      setActiveRoute(null);
      hasRouteRef.current = false;
      setBookingStep('looking');
      toast.warning('Assigned Captain cancelled before pickup. Searching for another Captain...');
    };

    const handleNoCaptain = (payload) => {
      sessionStorage.removeItem(USER_ACTIVE_RIDE_KEY);
      setRideInfo(null);
      setActiveRoute(null);
      setBookingStep('confirm');
      setCreateRideError(
        payload?.message || 'No captains accepted your request in time. Please try again.'
      );
      toast.warning('No captains available nearby right now.');
    };

    const handleCaptainDisconnected = () => {
      toast.warning('Your Captain temporarily lost connection.');
    };

    const handleCaptainLocation = (payload) => {
      const loc =
        payload?.location ||
        (Number.isFinite(payload?.lat) && Number.isFinite(payload?.lng)
          ? { lat: payload.lat, lng: payload.lng }
          : null);
      if (loc) setCaptainLiveLocation(loc);
    };

    socket.on('ride-confirmed', handleRideConfirmed);
    socket.on('ride:captain:accepted', handleRideConfirmed);
    socket.on('captain-arrived', handleCaptainArrived);
    socket.on('ride:captain:arrived', handleCaptainArrived);
    socket.on('ride-started', handleRideStarted);
    socket.on('ride:started', handleRideStarted);
    socket.on('ride-cancelled', handleRideCancelled);
    socket.on('ride:cancelled', handleRideCancelled);
    socket.on('ride:captain:released', handleCaptainReleased);
    socket.on('ride-researching', handleCaptainReleased);
    socket.on('ride-no-captain', handleNoCaptain);
    socket.on('captain-disconnected', handleCaptainDisconnected);
    socket.on('captain-location', handleCaptainLocation);
    socket.on('ride:captain:location', handleCaptainLocation);

    return () => {
      socket.off('ride-confirmed', handleRideConfirmed);
      socket.off('ride:captain:accepted', handleRideConfirmed);
      socket.off('captain-arrived', handleCaptainArrived);
      socket.off('ride:captain:arrived', handleCaptainArrived);
      socket.off('ride-started', handleRideStarted);
      socket.off('ride:started', handleRideStarted);
      socket.off('ride-cancelled', handleRideCancelled);
      socket.off('ride:cancelled', handleRideCancelled);
      socket.off('ride:captain:released', handleCaptainReleased);
      socket.off('ride-researching', handleCaptainReleased);
      socket.off('ride-no-captain', handleNoCaptain);
      socket.off('captain-disconnected', handleCaptainDisconnected);
      socket.off('captain-location', handleCaptainLocation);
      socket.off('ride:captain:location', handleCaptainLocation);
    };
  }, [socket, navigate, toast]);

  // Update availability anchor when pickup text settles or GPS updates
  useEffect(() => {
    const trimmedPick = pick.trim();
    if (trimmedPick.length < 3) {
      if (userCoords) {
        setAvailabilityAnchor((prev) => {
          if (
            prev &&
            Math.abs(prev.lat - userCoords.lat) < 0.002 &&
            Math.abs(prev.lng - userCoords.lng) < 0.002
          ) {
            return prev;
          }
          return { lat: userCoords.lat, lng: userCoords.lng };
        });
      }
      return undefined;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await mapService.getCoordinate(trimmedPick, controller.signal);
        if (res.data?.lat != null && res.data?.lng != null) {
          setAvailabilityAnchor({ lat: res.data.lat, lng: res.data.lng });
        }
      } catch {
        // Keep last valid anchor if address is mid-edit
      }
    }, 600);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [pick, userCoords]);

  const fetchAvailability = useCallback(async (anchor, force = false) => {
    if (!anchor || !user?._id) return;
    const now = Date.now();
    const prev = lastAvailabilityFetchRef.current;
    const movedEnough =
      prev.lat == null ||
      Math.abs(prev.lat - anchor.lat) >= 0.002 ||
      Math.abs(prev.lng - anchor.lng) >= 0.002;
    if (!force && !movedEnough && now - prev.ts < 15_000) return;

    lastAvailabilityFetchRef.current = { lat: anchor.lat, lng: anchor.lng, ts: now };
    setAvailability((p) => ({ ...p, loading: true, error: '' }));

    try {
      const res = await availabilityService.getNearby(anchor.lat, anchor.lng, 5);
      const data = res.data || {};
      setAvailability({
        counts: data.counts || { bike: 0, auto: 0, car: 0 },
        cells: Array.isArray(data.cells) ? data.cells : [],
        radiusKm: data.radiusKm || 5,
        available: data.available !== false,
        stale: Boolean(data.stale),
        loading: false,
        error: data.available === false ? data.reason || 'Availability unavailable' : '',
        timestamp: data.timestamp || new Date().toISOString(),
      });
    } catch (err) {
      setAvailability((p) => ({
        ...p,
        loading: false,
        stale: true,
        error: getApiErrorMessage(err, 'Unable to refresh nearby availability.'),
      }));
    }
  }, [user?._id]);

  useEffect(() => {
    if (!availabilityAnchor || bookingStep === 'waiting') return undefined;
    fetchAvailability(availabilityAnchor, true);
    const interval = setInterval(() => {
      fetchAvailability(availabilityAnchor, true);
    }, 20_000);
    return () => clearInterval(interval);
  }, [availabilityAnchor, bookingStep, fetchAvailability]);

  // Broadcast passenger GPS coordinates
  useEffect(() => {
    if (!socket || !user?._id || !userCoords) return;
    socket.emit('update-location-user', {
      userId: user._id,
      location: { lat: userCoords.lat, lng: userCoords.lng },
    });
  }, [socket, user, userCoords]);

  // Debounced location suggestions
  const currentQuery = activeField === 'pickup' ? pick : activeField === 'destination' ? destination : '';

  const fetchSuggestions = useCallback(async (query, field) => {
    const trimmed = (query ?? '').trim();
    if (trimmed.length < 3) {
      if (field === 'pickup') setPickupSuggestions([]);
      else setDestinationSuggestions([]);
      setSuggestionsError('');
      setSuggestionsLoading(false);
      return;
    }

    if (suggestAbortRef.current) {
      suggestAbortRef.current.abort();
    }
    const controller = new AbortController();
    suggestAbortRef.current = controller;

    setSuggestionsLoading(true);
    setSuggestionsError('');

    try {
      const response = await mapService.getSuggestions(trimmed, controller.signal);
      const data = Array.isArray(response.data) ? response.data : [];
      if (field === 'pickup') setPickupSuggestions(data);
      else setDestinationSuggestions(data);
    } catch (err) {
      if (err.name === 'CanceledError' || err.code === 'ERR_CANCELED') return;
      if (err?.response?.status === 404) {
        if (field === 'pickup') setPickupSuggestions([]);
        else setDestinationSuggestions([]);
      } else {
        setSuggestionsError(getApiErrorMessage(err, 'Unable to search locations.'));
      }
    } finally {
      setSuggestionsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!searchOpen || !activeField) return undefined;
    const timer = setTimeout(() => {
      fetchSuggestions(currentQuery, activeField);
    }, 350);
    return () => clearTimeout(timer);
  }, [currentQuery, activeField, searchOpen, fetchSuggestions]);

  const fillPickupWithCurrentLocation = useCallback(async () => {
    if (!userCoords || !GEOAPIFY_API_KEY) {
      toast.warning(locationError || 'Waiting for device GPS location.');
      return;
    }

    setIsResolvingPickup(true);
    try {
      const response = await fetch(
        `https://api.geoapify.com/v1/geocode/reverse?lat=${userCoords.lat}&lon=${userCoords.lng}&limit=1&apiKey=${GEOAPIFY_API_KEY}`
      );
      if (!response.ok) throw new Error('Reverse geocode failed');
      const data = await response.json();
      const formatted = data.features?.[0]?.properties?.formatted;
      if (formatted) {
        setPick(formatted);
        setTripValidationError('');
        if (!destination.trim()) {
          setActiveField('destination');
        } else {
          setSearchOpen(false);
          setActiveField(null);
        }
      } else {
        toast.error('Could not resolve your street address. Please type it manually.');
      }
    } catch {
      toast.error('Failed to look up your current address.');
    } finally {
      setIsResolvingPickup(false);
    }
  }, [userCoords, GEOAPIFY_API_KEY, destination, locationError, toast]);

  const handleSelectSuggestion = (label) => {
    setTripValidationError('');
    setRecentLocations(persistRecentLocation(label));

    if (activeField === 'pickup') {
      setPick(label);
      setPickupSuggestions([]);
      if (!destination.trim()) {
        setActiveField('destination');
        return;
      }
    } else if (activeField === 'destination') {
      setDestination(label);
      setDestinationSuggestions([]);
      if (!pick.trim()) {
        setActiveField('pickup');
        return;
      }
    }
    setSearchOpen(false);
    setActiveField(null);
  };

  // Fetch live Captain-to-Pickup route when waiting for pickup
  useEffect(() => {
    if (bookingStep !== 'waiting' || !rideInfo?._id) {
      if (bookingStep !== 'waiting') {
        hasRouteRef.current = false;
        setActiveRoute(null);
      }
      return undefined;
    }
    const now = Date.now();
    if (hasRouteRef.current && lastRouteFetchAtRef.current && now - lastRouteFetchAtRef.current < 15000) {
      return undefined;
    }
    let active = true;
    rideService
      .getRideRoute(rideInfo._id, 'user', captainLiveLocation)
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
  }, [bookingStep, rideInfo?._id, captainLiveLocation]);

  const handleFindTrip = async (preselectedType = null, overridePassengerCount = null) => {
    const cleanPick = pick.trim();
    const cleanDest = destination.trim();
    const targetPassengers = overridePassengerCount ?? passengerCount;

    if (cleanPick.length < 3 || cleanDest.length < 3) {
      setTripValidationError('Enter valid pickup and destination addresses (min 3 characters).');
      setSearchOpen(true);
      return;
    }

    if (cleanPick.toLowerCase() === cleanDest.toLowerCase()) {
      setTripValidationError('Pickup and destination cannot be the same location.');
      return;
    }

    setTripValidationError('');
    setSearchOpen(false);
    setActiveField(null);
    setBookingStep('vehicle');
    setFareLoading(true);
    setFareError('');
    setRecentLocations(persistRecentLocation(cleanPick));
    setRecentLocations(persistRecentLocation(cleanDest));

    if (preselectedType) {
      setVehicleType(preselectedType);
    }

    try {
      const [fareRes, distRes] = await Promise.allSettled([
        rideService.getFare(cleanPick, cleanDest, { passengerCount: targetPassengers }),
        mapService.getDistanceTime(cleanPick, cleanDest),
      ]);

      if (fareRes.status === 'fulfilled') {
        const data = fareRes.value.data || {};
        setFare(data.fares || data);
        setFareData(data);
      } else {
        setFare({});
        setFareData(null);
        setFareError(getApiErrorMessage(fareRes.reason, 'Could not calculate fares for this route.'));
      }

      if (distRes.status === 'fulfilled') {
        setTripMeta(distRes.value.data || null);
      } else {
        setTripMeta(null);
      }
    } finally {
      setFareLoading(false);
    }
  };

  const handlePassengerCountChange = (nextCount) => {
    setPassengerCount(nextCount);
    if (vehicleType && (VEHICLE_CAPACITY_MAP[vehicleType] || 1) < nextCount) {
      setVehicleType(null);
    }
    if (pick.trim().length >= 3 && destination.trim().length >= 3) {
      handleFindTrip(null, nextCount);
    }
  };

  const handleCreateRide = async () => {
    if (isCreatingRide || !vehicleType) return;
    setIsCreatingRide(true);
    setCreateRideError('');

    const requestKey =
      idempotencyKey ||
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `ride-${Date.now()}`);
    if (!idempotencyKey) setIdempotencyKey(requestKey);

    try {
      const selectedQuote = fareData?.quotes?.[vehicleType];
      const response = await rideService.createRide(
        {
          pickup: pick.trim(),
          destination: destination.trim(),
          vehicleType,
          passengerCount,
          ...(selectedQuote?.quoteId ? { fareQuoteId: selectedQuote.quoteId } : {}),
        },
        requestKey
      );

      const created = response.data;
      setRideInfo(created);
      sessionStorage.setItem(USER_ACTIVE_RIDE_KEY, JSON.stringify(created));
      setIdempotencyKey(null);
      setBookingStep('looking');
      toast.info(
        created.dispatchedCount > 0
          ? 'Ride requested! Searching for nearby captains.'
          : 'Ride created. Waiting for available captains nearby.'
      );
    } catch (error) {
      const msg = getApiErrorMessage(error, 'Failed to request ride. Please try again.');
      setCreateRideError(msg);
      toast.error(msg);
    } finally {
      setIsCreatingRide(false);
    }
  };

  const handleCancelRide = async () => {
    if (isCancellingRide) return;
    if (!rideInfo?._id) {
      sessionStorage.removeItem(USER_ACTIVE_RIDE_KEY);
      setRideInfo(null);
      setBookingStep('idle');
      return;
    }

    setIsCancellingRide(true);
    try {
      await rideService.cancelRide(rideInfo._id, 'Cancelled by passenger');
      sessionStorage.removeItem(USER_ACTIVE_RIDE_KEY);
      setRideInfo(null);
      setCaptainLiveLocation(null);
      setBookingStep('idle');
      toast.info('Ride cancelled.');
    } catch (error) {
      const msg = getApiErrorMessage(error, 'Unable to cancel ride right now.');
      toast.error(msg);
    } finally {
      setIsCancellingRide(false);
    }
  };

  const isBookingModalActive = bookingStep !== 'idle' && !(bookingStep === 'waiting' && waitingMinimized);

  return (
    <PassengerLayout
      fullBleed
      hideBottomNav={searchOpen || isBookingModalActive}
      rightSlot={
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${
            isConnected
              ? 'bg-[#16A36A]/15 text-[#16A36A]'
              : 'bg-[#E7A522]/20 text-[#17243A]'
          }`}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              isConnected ? 'bg-[#16A36A]' : 'bg-[#E7A522]'
            }`}
          />
          {isConnected ? 'Live' : 'Reconnecting'}
        </span>
      }
    >
      <div className="relative h-[calc(100vh-3.5rem)] w-full overflow-hidden">
        {/* Background interactive map */}
        <div className="absolute inset-0 z-0">
          <LiveTracking
            pickupAddress={rideInfo ? rideInfo.pickup : bookingStep !== 'idle' ? pick : null}
            destinationAddress={
              rideInfo ? rideInfo.destination : bookingStep !== 'idle' ? destination : null
            }
            pickupCoords={rideInfo?.pickupCoords || fareData?.originCoords || null}
            destinationCoords={rideInfo?.destinationCoords || fareData?.destinationCoords || null}
            userLocation={userMapLocation}
            captainLocation={rideInfo ? captainLiveLocation : null}
            vehicleType={rideInfo?.vehicleType || vehicleType || 'car'}
            routeGeometry={activeRoute?.geometry || null}
            routePhase={
              bookingStep === 'waiting'
                ? activeRoute?.phase || 'TO_PICKUP'
                : bookingStep !== 'idle'
                  ? 'PREVIEW'
                  : null
            }
            routeMeta={activeRoute}
            availabilityCells={bookingStep === 'idle' || bookingStep === 'vehicle' ? availability.cells : []}
            heightClass="h-full"
            locationError={locationError}
          />
        </div>

        {/* Live Vehicle Availability Pill on Map */}
        {bookingStep === 'idle' && !searchOpen && availabilityAnchor && (
          <div className="absolute left-3 right-14 top-3 z-10 flex flex-wrap items-center gap-1.5">
            <div className="inline-flex flex-wrap items-center gap-2 rounded-2xl border border-[#E2E6ED] bg-white/95 px-3 py-1.5 text-xs shadow-rm-sm backdrop-blur">
              <span className="font-extrabold text-[#17243A]">
                Nearby ({availability.radiusKm} km):
              </span>
              {availability.error || !availability.available ? (
                <span className="font-semibold text-[#E7A522]">
                  {availability.error || 'Availability unavailable'}
                </span>
              ) : availability.counts ? (
                <>
                  <span className="font-semibold text-[#17243A]">
                    Bike <span className="text-[#16A36A]">{availability.counts.bike}</span>
                  </span>
                  <span className="text-[#E2E6ED]">|</span>
                  <span className="font-semibold text-[#17243A]">
                    Auto <span className="text-[#16A36A]">{availability.counts.auto}</span>
                  </span>
                  <span className="text-[#E2E6ED]">|</span>
                  <span className="font-semibold text-[#17243A]">
                    Cab <span className="text-[#16A36A]">{availability.counts.car}</span>
                  </span>
                  {availability.stale && (
                    <span className="rounded bg-[#E7A522]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#17243A]">
                      Stale
                    </span>
                  )}
                </>
              ) : (
                <span className="text-[#687386]">Checking...</span>
              )}
            </div>
          </div>
        )}

        {/* Floating resume pill if captain assigned and user minimized */}
        {bookingStep === 'waiting' && waitingMinimized && rideInfo && (
          <div className="absolute inset-x-4 top-4 z-20 mx-auto max-w-md">
            <button
              type="button"
              onClick={() => setWaitingMinimized(false)}
              className="flex w-full items-center justify-between rounded-2xl bg-[#17243A] px-4 py-3 text-white shadow-rm-md"
            >
              <div className="text-left">
                <p className="text-xs font-semibold text-[#FFC928]">Captain Assigned</p>
                <p className="text-sm font-bold">Tap to view ride details & OTP</p>
              </div>
              <ArrowRight className="h-5 w-5 text-[#FFC928]" />
            </button>
          </div>
        )}

        {/* Home idle / Search Sheet */}
        {bookingStep === 'idle' && (
          <div
            className={`absolute inset-x-0 bottom-0 z-20 mx-auto w-full max-w-2xl transition-all duration-200 ${
              searchOpen ? 'top-0 flex flex-col bg-white' : 'pb-16 md:pb-4 px-3 sm:px-4'
            }`}
          >
            <div
              className={`bg-white ${
                searchOpen
                  ? 'border-b border-[#E2E6ED] px-4 py-4'
                  : 'rounded-3xl border border-[#E2E6ED] p-4 shadow-rm-sheet'
              }`}
            >
              <div className="mb-3 flex items-center justify-between gap-2">
                <div>
                  <h1 className="text-lg font-extrabold text-[#17243A]">
                    {searchOpen ? 'Plan your trip' : 'Where are you going?'}
                  </h1>
                  {!searchOpen && (
                    <p className="text-xs text-[#687386]">
                      Select pickup & destination to view live fares
                    </p>
                  )}
                </div>

                {searchOpen && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchOpen(false);
                      setActiveField(null);
                    }}
                    aria-label="Close location search"
                    className="flex h-10 w-10 items-center justify-center rounded-full bg-[#F5F6F8] text-[#17243A] hover:bg-[#E2E6ED]"
                  >
                    <ChevronDown className="h-5 w-5" />
                  </button>
                )}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleFindTrip();
                }}
                className="space-y-2.5"
              >
                <LocationInput
                  id="pickup-input"
                  label="Pickup location"
                  placeholder="Enter pickup location"
                  dotColor="bg-[#16A36A]"
                  value={pick}
                  active={activeField === 'pickup' && searchOpen}
                  onFocus={() => {
                    setSearchOpen(true);
                    setActiveField('pickup');
                  }}
                  onChange={(e) => {
                    setPick(e.target.value);
                    setTripValidationError('');
                    if (!searchOpen) setSearchOpen(true);
                    setActiveField('pickup');
                  }}
                  onClear={() => setPick('')}
                  rightAction={
                    <CurrentLocationIconButton
                      loading={isResolvingPickup}
                      disabled={!userCoords}
                      onClick={fillPickupWithCurrentLocation}
                    />
                  }
                />

                <LocationInput
                  id="destination-input"
                  label="Destination location"
                  placeholder="Where to?"
                  dotColor="bg-[#DC4545]"
                  value={destination}
                  active={activeField === 'destination' && searchOpen}
                  onFocus={() => {
                    setSearchOpen(true);
                    setActiveField('destination');
                  }}
                  onChange={(e) => {
                    setDestination(e.target.value);
                    setTripValidationError('');
                    if (!searchOpen) setSearchOpen(true);
                    setActiveField('destination');
                  }}
                  onClear={() => setDestination('')}
                />

                {tripValidationError && (
                  <p role="alert" className="text-xs font-semibold text-[#DC4545]">
                    {tripValidationError}
                  </p>
                )}

                {!searchOpen && (
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    {VEHICLE_CATALOG.map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => {
                          if (pick.trim().length >= 3 && destination.trim().length >= 3) {
                            handleFindTrip(v.id);
                          } else {
                            setSearchOpen(true);
                            setActiveField(pick.trim() ? 'destination' : 'pickup');
                            toast.info(`Enter pickup & destination to book a ${v.name}.`);
                          }
                        }}
                        className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#E2E6ED] bg-[#F5F6F8] px-2 py-2 text-xs font-bold text-[#17243A] hover:border-[#FFC928] hover:bg-[#FFC928]/20 transition"
                      >
                        <VehicleIcon type={v.id} className="h-4 w-4 shrink-0" />
                        <span>{v.name}</span>
                      </button>
                    ))}
                  </div>
                )}

                {(searchOpen || (pick.trim().length >= 3 && destination.trim().length >= 3)) && (
                  <Button
                    type="submit"
                    fullWidth
                    size="lg"
                    disabled={pick.trim().length < 3 || destination.trim().length < 3}
                    rightIcon={<ArrowRight className="h-4 w-4" />}
                  >
                    Find Rides & Fares
                  </Button>
                )}
              </form>
            </div>

            {searchOpen && (
              <div className="flex-1 overflow-y-auto px-4 pt-3 pb-safe">
                <LocationSearchPanel
                  suggestions={activeField === 'pickup' ? pickupSuggestions : destinationSuggestions}
                  activeField={activeField}
                  query={currentQuery}
                  loading={suggestionsLoading}
                  error={suggestionsError}
                  recentLocations={recentLocations}
                  showUseCurrent={Boolean(userCoords)}
                  currentLocationLoading={isResolvingPickup}
                  locationError={locationError}
                  onUseCurrentLocation={fillPickupWithCurrentLocation}
                  onSelectLocation={handleSelectSuggestion}
                  onRetry={() => fetchSuggestions(currentQuery, activeField)}
                  onClearRecent={() => {
                    localStorage.removeItem(RECENT_LOCATIONS_KEY);
                    setRecentLocations([]);
                  }}
                />
              </div>
            )}
          </div>
        )}

        {/* Vehicle Selection Sheet */}
        {bookingStep === 'vehicle' && (
          <div className="absolute inset-x-0 bottom-0 z-20 mx-auto max-w-2xl rounded-t-3xl border-t border-[#E2E6ED] bg-white p-5 shadow-rm-sheet max-h-[75vh] overflow-y-auto pb-safe">
            <VehiclePanel
              Fare={fare}
              fareData={fareData}
              tripMeta={tripMeta}
              availabilityCounts={availability.available ? availability.counts : null}
              availabilityRadiusKm={availability.radiusKm}
              passengerCount={passengerCount}
              onPassengerCountChange={handlePassengerCountChange}
              selectedVehicle={vehicleType}
              loading={fareLoading}
              error={fareError}
              onSelectVehicle={(type) => {
                setVehicleType(type);
                setCreateRideError('');
                setIdempotencyKey(
                  typeof crypto !== 'undefined' && crypto.randomUUID
                    ? crypto.randomUUID()
                    : `ride-${Date.now()}`
                );
                setBookingStep('confirm');
              }}
              onClose={() => setBookingStep('idle')}
              onRetry={() => handleFindTrip(vehicleType)}
            />
          </div>
        )}

        {/* Booking Confirmation Sheet */}
        {bookingStep === 'confirm' && (
          <div className="absolute inset-x-0 bottom-0 z-20 mx-auto max-w-2xl rounded-t-3xl border-t border-[#E2E6ED] bg-white p-5 shadow-rm-sheet max-h-[80vh] overflow-y-auto pb-safe">
            <ConfirmedVehicle
              pick={pick}
              destination={destination}
              Fare={fare}
              fareData={fareData}
              tripMeta={tripMeta}
              vehicleType={vehicleType}
              passengerCount={passengerCount}
              isSubmitting={isCreatingRide}
              error={createRideError}
              onConfirm={handleCreateRide}
              onBack={() => setBookingStep('vehicle')}
            />
          </div>
        )}

        {/* Finding Captain Sheet */}
        {bookingStep === 'looking' && (
          <div className="absolute inset-x-0 bottom-0 z-20 mx-auto max-w-2xl rounded-t-3xl border-t border-[#E2E6ED] bg-white p-5 shadow-rm-sheet max-h-[80vh] overflow-y-auto pb-safe">
            <LookingRide
              ride={rideInfo}
              pick={pick}
              destination={destination}
              Fare={fare}
              fareData={fareData}
              vehicleType={vehicleType}
              passengerCount={passengerCount}
              tripMeta={tripMeta}
              isCancelling={isCancellingRide}
              onRetrySearch={handleCreateRide}
              onCancelRide={handleCancelRide}
            />
          </div>
        )}

        {/* Waiting For Captain Sheet */}
        {bookingStep === 'waiting' && !waitingMinimized && (
          <div className="absolute inset-x-0 bottom-0 z-20 mx-auto max-w-2xl rounded-t-3xl border-t border-[#E2E6ED] bg-white p-5 shadow-rm-sheet max-h-[82vh] overflow-y-auto pb-safe">
            <WaitingForDriver
              rideInfo={rideInfo}
              routeMeta={activeRoute}
              isCancelling={isCancellingRide}
              onMinimize={() => setWaitingMinimized(true)}
              onCancelRide={handleCancelRide}
            />
          </div>
        )}
      </div>
    </PassengerLayout>
  );
};
