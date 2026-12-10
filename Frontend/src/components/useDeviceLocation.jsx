import { useEffect, useRef, useState } from 'react';

export const useDeviceLocation = (options = {}) => {
  const {
    enableHighAccuracy = true,
    timeout = 15000,
    maximumAge = 0,
    enabled = true,
  } = options;

  const [coords, setCoords] = useState(null);
  const [error, setError] = useState(null);
  const [permissionState, setPermissionState] = useState('prompt');
  const watchIdRef = useRef(null);
  const lastUpdateRef = useRef(0);

  useEffect(() => {
    if (!enabled) return undefined;

    if (!('geolocation' in navigator)) {
      setError('Geolocation is not supported by this browser.');
      setPermissionState('unsupported');
      return undefined;
    }

    if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'geolocation' })
        .then((status) => {
          setPermissionState(status.state);
          status.onchange = () => setPermissionState(status.state);
        })
        .catch(() => {});
    }

    watchIdRef.current = navigator.geolocation.watchPosition(
      ({ coords: pos }) => {
        const now = Date.now();
        if (now - lastUpdateRef.current < 1000) return;
        lastUpdateRef.current = now;
        setError(null);
        setPermissionState('granted');

        setCoords({
          lat: pos.latitude,
          lng: pos.longitude,
          accuracy: pos.accuracy,
          heading: pos.heading,
          speed: pos.speed,
          timestamp: now,
        });
      },
      (geoError) => {
        if (geoError.code === 1) {
          setPermissionState('denied');
          setError('Location permission denied. Enable location access in your browser settings.');
        } else if (geoError.code === 2) {
          setError('Location unavailable. Ensure GPS/network location is turned on.');
        } else if (geoError.code === 3) {
          setError('Location request timed out. Retrying...');
        } else {
          setError(geoError.message || 'Unable to access device location.');
        }
      },
      {
        enableHighAccuracy,
        timeout,
        maximumAge,
      }
    );

    return () => {
      if (watchIdRef.current != null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
    };
  }, [enableHighAccuracy, timeout, maximumAge, enabled]);

  return { coords, error, permissionState };
};
