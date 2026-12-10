export const splitAddress = (address) => {
  const parts = (address ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const heading = parts.shift() ?? '';
  const details = parts.join(', ');
  return { heading, details };
};

export const formatCurrency = (amount) => {
  if (amount === null || amount === undefined || amount === '' || Number.isNaN(Number(amount))) {
    return '--';
  }
  return `₹${Number(amount).toLocaleString('en-IN')}`;
};

export const formatDuration = (minutes) => {
  if (!Number.isFinite(Number(minutes))) return null;
  const mins = Math.round(Number(minutes));
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${hrs}h ${rem}m` : `${hrs}h`;
};

export const normalizeLocation = (point) => {
  if (!point) return null;
  const latCandidate = point.lat ?? point.latitude ?? point[1];
  const lngCandidate = point.lng ?? point.lon ?? point.longitude ?? point[0];
  const lat = Number(latCandidate);
  const lng = Number(lngCandidate);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
};

export const haversineKm = (a, b) => {
  const origin = normalizeLocation(a);
  const target = normalizeLocation(b);
  if (!origin || !target) return null;

  const R = 6371;
  const dLat = ((target.lat - origin.lat) * Math.PI) / 180;
  const dLng = ((target.lng - origin.lng) * Math.PI) / 180;
  const lat1 = (origin.lat * Math.PI) / 180;
  const lat2 = (target.lat * Math.PI) / 180;

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;

  return +(2 * R * Math.asin(Math.sqrt(h))).toFixed(2);
};

export const isValidEmail = (email) => /^\S+@\S+\.\S+$/.test((email ?? '').trim());

export const VEHICLE_CATALOG = [
  {
    id: 'bike',
    name: 'Bike',
    tagline: 'Quick solo rides through traffic',
    capacity: 1,
  },
  {
    id: 'auto',
    name: 'Auto',
    tagline: 'Everyday doorstep auto rides',
    capacity: 3,
  },
  {
    id: 'car',
    name: 'Cab',
    tagline: 'Comfortable AC hatchback & sedan',
    capacity: 4,
  },
];

export const getFullName = (person, fallback = 'User') => {
  if (!person?.fullname) return fallback;
  const name = `${person.fullname.firstname ?? ''} ${person.fullname.lastname ?? ''}`.trim();
  return name || fallback;
};
