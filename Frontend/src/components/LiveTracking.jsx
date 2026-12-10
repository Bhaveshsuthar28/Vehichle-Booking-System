import { useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { LocateFixed, Navigation, WifiOff } from 'lucide-react';

const DEFAULT_CENTER = [77.5946, 12.9716];

const isValidCoord = (coord) =>
  coord &&
  Number.isFinite(Number(coord.lat)) &&
  Number.isFinite(Number(coord.lng)) &&
  Number(coord.lat) >= -90 &&
  Number(coord.lat) <= 90 &&
  Number(coord.lng) >= -180 &&
  Number(coord.lng) <= 180;

const createAccuracyCircleGeoJson = (lat, lng, accuracyMeters) => {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    !Number.isFinite(accuracyMeters) ||
    accuracyMeters <= 0
  ) {
    return { type: 'FeatureCollection', features: [] };
  }
  const clampedMeters = Math.min(Math.max(accuracyMeters, 8), 2000);
  const steps = 48;
  const coords = [];
  const earthRadius = 6378137;
  const latRad = (lat * Math.PI) / 180;
  for (let i = 0; i <= steps; i += 1) {
    const angle = (i / steps) * 2 * Math.PI;
    const dLat = (clampedMeters * Math.cos(angle)) / earthRadius;
    const dLng = (clampedMeters * Math.sin(angle)) / (earthRadius * Math.cos(latRad));
    coords.push([lng + (dLng * 180) / Math.PI, lat + (dLat * 180) / Math.PI]);
  }
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [coords] } }],
  };
};

const createPassengerDotElement = () => {
  const wrap = document.createElement('div');
  wrap.className = 'rm-passenger-marker';
  wrap.setAttribute('aria-label', 'Your current GPS location');
  wrap.innerHTML = `
    <div style="position:relative;width:24px;height:24px;display:flex;align-items:center;justify-content:center;">
      <span style="position:absolute;inset:0;border-radius:9999px;background:rgba(37,99,235,0.22);"></span>
      <span style="position:relative;width:13px;height:13px;border-radius:9999px;background:#2563EB;border:2.5px solid #FFFFFF;box-shadow:0 2px 6px rgba(23,36,58,0.45);"></span>
    </div>
  `;
  return wrap;
};

const createPinMarkerElement = ({ color, label }) => {
  const wrap = document.createElement('div');
  wrap.style.display = 'flex';
  wrap.style.flexDirection = 'column';
  wrap.style.alignItems = 'center';
  wrap.innerHTML = `
    <span style="margin-bottom:3px;padding:2px 6px;border-radius:6px;background:#17243A;color:#FFFFFF;font-size:10px;font-weight:700;letter-spacing:0.03em;box-shadow:0 2px 6px rgba(0,0,0,0.25);white-space:nowrap;">${label}</span>
    <span style="width:18px;height:18px;border-radius:9999px;background:${color};border:3px solid #FFFFFF;box-shadow:0 3px 8px rgba(23,36,58,0.4);"></span>
  `;
  return wrap;
};

const getVehicleSvgMarkup = (vehicleType) => {
  if (vehicleType === 'bike') {
    return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#17243A" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="18.5" cy="17.5" r="3.5"/><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="15" cy="5" r="1"/><path d="M12 17.5V14l-3-3 4-3 2 3h2"/></svg>`;
  }
  if (vehicleType === 'auto') {
    return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#17243A" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M5 16V9a4 4 0 0 1 4-4h6l3 5v6H5Z"/><path d="M9 5v11"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/></svg>`;
  }
  return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#17243A" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/></svg>`;
};

const createCaptainVehicleElement = (vehicleType) => {
  const wrap = document.createElement('div');
  wrap.className = 'rm-captain-marker';
  wrap.setAttribute('aria-label', `Captain ${vehicleType || 'car'} location`);
  wrap.innerHTML = `
    <div style="width:36px;height:36px;border-radius:9999px;background:#FFC928;border:2.5px solid #17243A;box-shadow:0 4px 12px rgba(23,36,58,0.4);display:flex;align-items:center;justify-content:center;">
      ${getVehicleSvgMarkup(vehicleType)}
    </div>
  `;
  return wrap;
};

export const LiveTracking = ({
  pickupAddress,
  destinationAddress,
  pickupCoords: pickupCoordsProp = null,
  destinationCoords: destinationCoordsProp = null,
  userLocation,
  captainLocation,
  vehicleType = 'car',
  routeGeometry = null,
  routePhase = null,
  routeMeta = null,
  availabilityCells = [],
  heightClass = 'h-[50vh]',
  roundedClass = '',
  locationError = '',
}) => {
  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const markersRef = useRef({
    user: null,
    captain: null,
    captainType: null,
    pickup: null,
    destination: null,
    cells: [],
  });
  const hasFittedInitialRef = useRef(false);

  const styleReadyRef = useRef(false);
  const initialCoordsRef = useRef(
    isValidCoord(userLocation)
      ? [Number(userLocation.lng), Number(userLocation.lat)]
      : isValidCoord(captainLocation)
        ? [Number(captainLocation.lng), Number(captainLocation.lat)]
        : DEFAULT_CENTER
  );
  const [styleReady, setStyleReady] = useState(false);
  const [geocodedPickupCoords, setGeocodedPickupCoords] = useState(null);
  const [geocodedDestinationCoords, setGeocodedDestinationCoords] = useState(null);
  const [mapLoadError, setMapLoadError] = useState(false);

  const propPickLat = pickupCoordsProp?.lat;
  const propPickLng = pickupCoordsProp?.lng;
  const pickupCoords = useMemo(() => {
    if (isValidCoord({ lat: propPickLat, lng: propPickLng })) {
      return { lat: Number(propPickLat), lng: Number(propPickLng) };
    }
    return geocodedPickupCoords;
  }, [propPickLat, propPickLng, geocodedPickupCoords]);

  const propDestLat = destinationCoordsProp?.lat;
  const propDestLng = destinationCoordsProp?.lng;
  const destinationCoords = useMemo(() => {
    if (isValidCoord({ lat: propDestLat, lng: propDestLng })) {
      return { lat: Number(propDestLat), lng: Number(propDestLng) };
    }
    return geocodedDestinationCoords;
  }, [propDestLat, propDestLng, geocodedDestinationCoords]);

  const GEOAPIFY_API_KEY = import.meta.env.VITE_GEOAPIFY_API_KEY;

  const mapStyleUrl = useMemo(() => {
    if (!GEOAPIFY_API_KEY) {
      return {
        version: 8,
        sources: {
          osm: {
            type: 'raster',
            tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
            tileSize: 256,
            attribution: '© OpenStreetMap contributors',
          },
        },
        layers: [{ id: 'osm-tiles', type: 'raster', source: 'osm' }],
      };
    }
    return `https://maps.geoapify.com/v1/styles/osm-bright/style.json?apiKey=${GEOAPIFY_API_KEY}`;
  }, [GEOAPIFY_API_KEY]);

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return undefined;

    const initialCenter = initialCoordsRef.current;

    let map;
    try {
      map = new maplibregl.Map({
        container: mapContainerRef.current,
        style: mapStyleUrl,
        center: initialCenter,
        zoom: 14,
        attributionControl: false,
      });

      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
      mapRef.current = map;

      map.on('load', () => {
        if (!map.getSource('user-accuracy')) {
          map.addSource('user-accuracy', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] },
          });
          map.addLayer({
            id: 'user-accuracy-fill',
            type: 'fill',
            source: 'user-accuracy',
            paint: { 'fill-color': '#2563EB', 'fill-opacity': 0.14 },
          });
          map.addLayer({
            id: 'user-accuracy-stroke',
            type: 'line',
            source: 'user-accuracy',
            paint: { 'line-color': '#2563EB', 'line-width': 1.5, 'line-opacity': 0.38 },
          });
        }

        if (!map.getSource('route')) {
          map.addSource('route', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] },
          });
          map.addLayer({
            id: 'route-casing',
            type: 'line',
            source: 'route',
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: { 'line-color': '#FFFFFF', 'line-width': 8, 'line-opacity': 0.9 },
          });
          map.addLayer({
            id: 'route-line',
            type: 'line',
            source: 'route',
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: { 'line-color': '#17243A', 'line-width': 5, 'line-opacity': 0.95 },
          });
        }
        styleReadyRef.current = true;
        setStyleReady(true);
      });

      map.on('error', () => {
        if (!styleReadyRef.current) setMapLoadError(true);
      });
    } catch {
      setMapLoadError(true);
    }

    let resizeObserver = null;
    if (typeof ResizeObserver !== 'undefined' && mapContainerRef.current && mapRef.current) {
      resizeObserver = new ResizeObserver(() => {
        mapRef.current?.resize();
      });
      resizeObserver.observe(mapContainerRef.current);
    }

    const currentMarkers = markersRef.current;

    return () => {
      resizeObserver?.disconnect();
      Object.entries(currentMarkers).forEach(([key, value]) => {
        if (key === 'cells' && Array.isArray(value)) {
          value.forEach((m) => m.remove());
          currentMarkers.cells = [];
        } else if (value && typeof value.remove === 'function') {
          value.remove();
          currentMarkers[key] = null;
        }
      });
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
      }
      styleReadyRef.current = false;
      setStyleReady(false);
    };
  }, [mapStyleUrl]);

  // Geocode pickup & destination text only when explicit coordinates are not already supplied
  useEffect(() => {
    if (isValidCoord(pickupCoordsProp) || !pickupAddress || !GEOAPIFY_API_KEY) {
      setGeocodedPickupCoords(null);
      return undefined;
    }
    const controller = new AbortController();
    fetch(
      `https://api.geoapify.com/v1/geocode/search?text=${encodeURIComponent(pickupAddress)}&limit=1&apiKey=${GEOAPIFY_API_KEY}`,
      { signal: controller.signal }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const coords = data?.features?.[0]?.geometry?.coordinates;
        if (coords && coords.length >= 2) {
          setGeocodedPickupCoords({ lng: coords[0], lat: coords[1] });
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [pickupAddress, pickupCoordsProp, GEOAPIFY_API_KEY]);

  useEffect(() => {
    if (isValidCoord(destinationCoordsProp) || !destinationAddress || !GEOAPIFY_API_KEY) {
      setGeocodedDestinationCoords(null);
      return undefined;
    }
    const controller = new AbortController();
    fetch(
      `https://api.geoapify.com/v1/geocode/search?text=${encodeURIComponent(destinationAddress)}&limit=1&apiKey=${GEOAPIFY_API_KEY}`,
      { signal: controller.signal }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const coords = data?.features?.[0]?.geometry?.coordinates;
        if (coords && coords.length >= 2) {
          setGeocodedDestinationCoords({ lng: coords[0], lat: coords[1] });
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [destinationAddress, destinationCoordsProp, GEOAPIFY_API_KEY]);

  // Plot server-computed dual-phase routeGeometry OR fallback preview Geoapify route
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReady) return undefined;

    const src = map.getSource('route');
    if (!src) return undefined;

    // Style route line color/dash based on active navigation phase
    try {
      if (routePhase === 'TO_PICKUP') {
        map.setPaintProperty('route-line', 'line-color', '#17243A');
        map.setPaintProperty('route-line', 'line-dasharray', [2, 1.5]);
      } else if (routePhase === 'TO_DESTINATION') {
        map.setPaintProperty('route-line', 'line-color', '#16A36A');
        map.setPaintProperty('route-line', 'line-dasharray', undefined);
      } else {
        map.setPaintProperty('route-line', 'line-color', '#17243A');
        map.setPaintProperty('route-line', 'line-dasharray', undefined);
      }
    } catch {
      // Ignore paint errors before style ready
    }

    if (routeGeometry && (routeGeometry.coordinates?.length || routeGeometry.geometry?.coordinates?.length)) {
      const feature =
        routeGeometry.type === 'Feature'
          ? routeGeometry
          : { type: 'Feature', geometry: routeGeometry };
      src.setData({ type: 'FeatureCollection', features: [feature] });
      return undefined;
    }

    const originPt =
      routePhase === 'TO_PICKUP' && isValidCoord(captainLocation)
        ? captainLocation
        : pickupCoords;
    const targetPt = routePhase === 'TO_PICKUP' ? pickupCoords : destinationCoords;

    if (!isValidCoord(originPt) || !isValidCoord(targetPt) || !GEOAPIFY_API_KEY) {
      src.setData({ type: 'FeatureCollection', features: [] });
      return undefined;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(
        `https://api.geoapify.com/v1/routing?waypoints=${originPt.lat},${originPt.lng}|${targetPt.lat},${targetPt.lng}&mode=drive&apiKey=${GEOAPIFY_API_KEY}`,
        { signal: controller.signal }
      )
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data?.features?.length > 0) {
            src.setData(data);
          }
        })
        .catch(() => {});
    }, routePhase === 'TO_PICKUP' || routePhase === 'TO_DESTINATION' ? 900 : 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    styleReady,
    routeGeometry,
    routePhase,
    pickupCoords,
    destinationCoords,
    captainLocation,
    GEOAPIFY_API_KEY,
  ]);

  const fittedRouteKeyRef = useRef('');

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReady) return undefined;

    const accSrc = map.getSource('user-accuracy');
    if (accSrc) {
      if (isValidCoord(userLocation) && Number(userLocation.accuracy) > 0) {
        accSrc.setData(
          createAccuracyCircleGeoJson(
            Number(userLocation.lat),
            Number(userLocation.lng),
            Number(userLocation.accuracy)
          )
        );
      } else {
        accSrc.setData({ type: 'FeatureCollection', features: [] });
      }
    }

    const syncStaticMarker = (key, coord, elementFactory) => {
      const existing = markersRef.current[key];
      if (!isValidCoord(coord)) {
        if (existing) {
          existing.remove();
          markersRef.current[key] = null;
        }
        return;
      }
      const lngLat = [Number(coord.lng), Number(coord.lat)];
      if (existing) {
        existing.setLngLat(lngLat);
      } else {
        markersRef.current[key] = new maplibregl.Marker({ element: elementFactory(), anchor: 'center' })
          .setLngLat(lngLat)
          .addTo(map);
      }
    };

    syncStaticMarker('user', userLocation, createPassengerDotElement);
    syncStaticMarker('pickup', pickupCoords, () =>
      createPinMarkerElement({ color: '#16A36A', label: 'Pickup' })
    );
    syncStaticMarker('destination', destinationCoords, () =>
      createPinMarkerElement({ color: '#DC4545', label: 'Dropoff' })
    );

    // Sync Captain vehicle-specific SVG marker
    if (!isValidCoord(captainLocation)) {
      if (markersRef.current.captain) {
        markersRef.current.captain.remove();
        markersRef.current.captain = null;
        markersRef.current.captainType = null;
      }
    } else {
      const capLngLat = [Number(captainLocation.lng), Number(captainLocation.lat)];
      if (markersRef.current.captain && markersRef.current.captainType === vehicleType) {
        markersRef.current.captain.setLngLat(capLngLat);
      } else {
        if (markersRef.current.captain) markersRef.current.captain.remove();
        markersRef.current.captain = new maplibregl.Marker({
          element: createCaptainVehicleElement(vehicleType),
          anchor: 'center',
        })
          .setLngLat(capLngLat)
          .addTo(map);
        markersRef.current.captainType = vehicleType;
      }
    }

    // Fit map bounds once per route/address pair without jarring subsequent live location ticks
    const points = [userLocation, captainLocation, pickupCoords, destinationCoords]
      .filter(isValidCoord)
      .map((p) => [Number(p.lng), Number(p.lat)]);
    const routeKey = `${routePhase || 'idle'}:${pickupCoords?.lat || ''},${destinationCoords?.lat || ''}`;

    if (points.length === 1 && !hasFittedInitialRef.current) {
      map.flyTo({ center: points[0], zoom: 15, speed: 1.3 });
      hasFittedInitialRef.current = true;
    } else if (
      points.length >= 2 &&
      (!hasFittedInitialRef.current ||
        (pickupCoords && destinationCoords && fittedRouteKeyRef.current !== routeKey))
    ) {
      const bounds = new maplibregl.LngLatBounds(points[0], points[0]);
      points.slice(1).forEach((p) => bounds.extend(p));
      const containerHeight = mapContainerRef.current?.clientHeight || 600;
      const bottomPad = routePhase ? Math.min(380, Math.round(containerHeight * 0.56)) : 72;
      const sheetPadding = routePhase
        ? { top: 64, right: 64, bottom: bottomPad, left: 64 }
        : 72;
      map.fitBounds(bounds, { padding: sheetPadding, maxZoom: 15, duration: 700 });
      hasFittedInitialRef.current = true;
      fittedRouteKeyRef.current = routeKey;
    }
  }, [
    styleReady,
    userLocation,
    captainLocation,
    pickupCoords,
    destinationCoords,
    vehicleType,
    routePhase,
  ]);

  // Refit map when routePhase changes (e.g., TO_PICKUP -> TO_DESTINATION)
  useEffect(() => {
    hasFittedInitialRef.current = false;
  }, [routePhase, pickupAddress, destinationAddress]);

  // Render privacy-safe coarse availability markers (non-exact cells)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReady) return;

    markersRef.current.cells.forEach((m) => m.remove());
    markersRef.current.cells = [];

    if (!Array.isArray(availabilityCells) || availabilityCells.length === 0) return;

    availabilityCells.slice(0, 20).forEach((cell) => {
      if (!Number.isFinite(cell?.lat) || !Number.isFinite(cell?.lng) || !cell?.count) return;
      const el = document.createElement('div');
      el.style.cssText =
        'display:flex;align-items:center;justify-content:center;min-width:26px;height:26px;padding:0 6px;border-radius:9999px;background:#17243A;color:#FFC928;font-size:11px;font-weight:800;border:2px solid #FFC928;box-shadow:0 2px 6px rgba(0,0,0,0.25);';
      el.textContent = String(cell.count);
      el.title = `${cell.count} online captain${cell.count === 1 ? '' : 's'} nearby`;

      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([cell.lng, cell.lat])
        .addTo(map);
      markersRef.current.cells.push(marker);
    });
  }, [availabilityCells, styleReady]);

  const handleRecenter = () => {
    const map = mapRef.current;
    if (!map) return;
    const points = [captainLocation, userLocation, pickupCoords, destinationCoords]
      .filter(isValidCoord)
      .map((p) => [Number(p.lng), Number(p.lat)]);
    if (points.length >= 2) {
      const bounds = new maplibregl.LngLatBounds(points[0], points[0]);
      points.slice(1).forEach((p) => bounds.extend(p));
      const containerHeight = mapContainerRef.current?.clientHeight || 600;
      const bottomPad = routePhase ? Math.min(380, Math.round(containerHeight * 0.56)) : 72;
      const sheetPadding = routePhase
        ? { top: 64, right: 64, bottom: bottomPad, left: 64 }
        : 72;
      map.fitBounds(bounds, { padding: sheetPadding, maxZoom: 15, duration: 500 });
    } else if (points.length === 1) {
      map.flyTo({ center: points[0], zoom: 15, speed: 1.3 });
    }
  };

  return (
    <div
      className={`relative w-full min-h-[260px] ${heightClass} ${roundedClass} overflow-hidden bg-[#E2E6ED]`}
    >
      <div ref={mapContainerRef} className="w-full h-full min-h-[260px]" />

      {routeMeta && (routeMeta.etaMinutes != null || routeMeta.distanceKm != null) && (
        <div className="pointer-events-none absolute left-3 top-3 z-10 inline-flex items-center gap-2 rounded-2xl border border-[#E2E6ED] bg-white/95 px-3 py-1.5 text-xs font-bold text-[#17243A] shadow-rm-sm backdrop-blur">
          <Navigation className="h-3.5 w-3.5 text-[#16A36A]" aria-hidden="true" />
          <span>
            {routePhase === 'TO_PICKUP'
              ? 'To Pickup'
              : routePhase === 'TO_DESTINATION'
                ? 'To Drop'
                : 'Route'}
            {routeMeta.distanceKm != null ? ` • ${routeMeta.distanceKm} km` : ''}
            {routeMeta.etaMinutes != null ? ` • ${routeMeta.etaMinutes} min` : ''}
          </span>
        </div>
      )}

      {!mapLoadError && (
        <button
          type="button"
          onClick={handleRecenter}
          aria-label="Center map on route"
          className="absolute right-3 bottom-4 z-10 flex h-10 w-10 items-center justify-center rounded-full border border-[#E2E6ED] bg-white text-[#17243A] shadow-rm-md hover:bg-[#F5F6F8] transition"
        >
          <LocateFixed className="h-4 w-4" />
        </button>
      )}

      {locationError && (
        <div className="pointer-events-none absolute left-3 bottom-4 z-10 flex max-w-xs items-center gap-2 rounded-xl border border-[#E7A522]/40 bg-white/95 px-3 py-1.5 text-[11px] font-medium text-[#17243A] shadow-rm-sm backdrop-blur">
          <WifiOff className="h-3.5 w-3.5 text-[#E7A522] shrink-0" />
          <span className="truncate">{locationError}</span>
        </div>
      )}

      {mapLoadError && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#F5F6F8] p-6 text-center">
          <p className="text-sm font-bold text-[#17243A]">Map preview unavailable</p>
          <p className="mt-1 text-xs text-[#687386]">
            Continue using location search and ride controls below.
          </p>
        </div>
      )}
    </div>
  );
};
