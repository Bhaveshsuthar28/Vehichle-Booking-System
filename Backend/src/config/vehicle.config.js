/**
 * Authoritative RideMesh Vehicle Category & Passenger Capacity Configuration
 * Capacities strictly exclude the Captain/driver and cannot be overridden by client requests.
 */
export const VEHICLE_CONFIG = Object.freeze({
  bike: Object.freeze({
    code: 'bike',
    capacity: 1,
    displayName: 'Bike',
    icon: 'motorcycle',
    supportedBookingCategory: 'Bike',
  }),
  auto: Object.freeze({
    code: 'auto',
    capacity: 3,
    displayName: 'Auto',
    icon: 'auto-rickshaw',
    supportedBookingCategory: 'Auto',
  }),
  car: Object.freeze({
    code: 'car',
    capacity: 4,
    displayName: 'Car',
    icon: 'car',
    supportedBookingCategory: 'Car',
  }),
});

export const SUPPORTED_VEHICLE_TYPES = Object.freeze(Object.keys(VEHICLE_CONFIG));

export const getVehicleSpec = (vehicleType) => {
  if (typeof vehicleType !== 'string') return null;
  const clean = vehicleType.trim().toLowerCase();
  return VEHICLE_CONFIG[clean] || null;
};

export const getCanonicalVehicleCapacity = (vehicleType) => {
  const spec = getVehicleSpec(vehicleType);
  return spec ? spec.capacity : null;
};
