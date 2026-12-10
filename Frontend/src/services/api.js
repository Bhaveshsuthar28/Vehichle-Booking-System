import axios from 'axios';

export const BASE_URL = import.meta.env.VITE_BASE_URL || '';

export const USER_TOKEN_KEY = 'userToken';
export const CAPTAIN_TOKEN_KEY = 'captainToken';
export const USER_ACTIVE_RIDE_KEY = 'userActiveRide';
export const CAPTAIN_ACTIVE_RIDE_KEY = 'captainActiveRide';

export const publicApi = axios.create({
  baseURL: BASE_URL,
  timeout: 15000,
});

export const userApi = axios.create({
  baseURL: BASE_URL,
  timeout: 15000,
});

export const captainApi = axios.create({
  baseURL: BASE_URL,
  timeout: 15000,
});

userApi.interceptors.request.use((config) => {
  const token = localStorage.getItem(USER_TOKEN_KEY);
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

captainApi.interceptors.request.use((config) => {
  const token = localStorage.getItem(CAPTAIN_TOKEN_KEY);
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

export const getApiErrorMessage = (error, fallback = 'Something went wrong. Please try again.') => {
  if (!error) return fallback;
  if (error.code === 'ECONNABORTED') {
    return 'Request timed out. Please check your connection and try again.';
  }
  if (!error.response) {
    return 'Unable to reach server. Please verify your internet connection.';
  }
  const data = error.response.data;
  if (Array.isArray(data?.errors) && data.errors.length > 0) {
    return data.errors.map((e) => e.msg || e.message).filter(Boolean).join(', ');
  }
  if (typeof data?.message === 'string' && data.message.trim()) {
    return data.message;
  }
  if (typeof data?.error === 'string' && data.error.trim()) {
    return data.error;
  }
  return fallback;
};

export const authService = {
  userLogin: (payload) => publicApi.post('/api/users/login', payload),
  userRegister: (payload) => publicApi.post('/api/auth/register/passenger', payload),
  userProfile: () => userApi.get('/api/users/profile'),
  userLogout: () => userApi.get('/api/users/logout'),

  captainLogin: (payload) => publicApi.post('/api/captains/login', payload),
  captainRegister: (payload) => publicApi.post('/api/auth/register/captain', payload),
  captainProfile: () => captainApi.get('/api/captains/profile'),
  updateCaptainStatus: (status, location = null) =>
    captainApi.patch('/api/captains/status', {
      status,
      ...(location ? { location } : {}),
    }),
  captainLogout: () => captainApi.get('/api/captains/logout'),

  verifyEmailOtp: ({ pendingToken, otp }) =>
    publicApi.post('/api/auth/verify-email-otp', { pendingToken, otp }),
  resendEmailOtp: (pendingToken) =>
    publicApi.post('/api/auth/resend-email-otp', { pendingToken }),
  getEmailVerificationStatus: (pendingToken) =>
    publicApi.get('/api/auth/email-verification-status', {
      headers: { 'x-pending-token': pendingToken },
    }),

  forgotPassword: ({ email, accountType = 'user' }) =>
    publicApi.post('/api/auth/forgot-password', { email, accountType }),
  verifyResetOtp: ({ email, accountType = 'user', otp }) =>
    publicApi.post('/api/auth/verify-reset-otp', { email, accountType, otp }),
  resetPassword: ({ resetAuthorizationToken, newPassword, confirmPassword }) =>
    publicApi.post('/api/auth/reset-password', {
      resetAuthorizationToken,
      newPassword,
      confirmPassword,
    }),
  changeUserPassword: (payload) => userApi.post('/api/auth/change-password', payload),
  changeCaptainPassword: (payload) => captainApi.post('/api/auth/change-password', payload),
};

export const availabilityService = {
  getNearby: (lat, lng, radius = 5, signal) =>
    userApi.get('/api/availability/nearby', {
      params: { lat, lng, radius },
      signal,
    }),
};

export const mapService = {
  getSuggestions: (input, signal) =>
    userApi.get('/api/maps/get-suggestions', { params: { input }, signal }),
  getDistanceTime: (origin, destination, signal) =>
    userApi.get('/api/maps/get-distance-time', { params: { origin, destination }, signal }),
  getCoordinate: (address, signal) =>
    userApi.get('/api/maps/get-coordinate', { params: { address }, signal }),
};

export const vehicleService = {
  validateRegistration: (registrationNumber, checkOfficial = false) =>
    publicApi.post('/api/vehicles/validate-registration', { registrationNumber, checkOfficial }),
  registerOrUpdateVehicle: (payload) => captainApi.post('/api/vehicles', payload),
  getVerificationStatus: () => captainApi.get('/api/vehicles/verification-status'),
};

export const fareService = {
  getConfiguration: () => publicApi.get('/api/fare/configuration'),
  estimateFare: (payload, signal) =>
    userApi.post('/api/fare/estimate', payload, { signal }),
};

export const rideService = {
  getFare: (pickup, destination, signalOrOptions = undefined, passengerCount = 1) => {
    const isSignal = signalOrOptions && 'aborted' in signalOrOptions;
    const signal = isSignal ? signalOrOptions : signalOrOptions?.signal;
    const resolvedPassengers = isSignal
      ? passengerCount
      : signalOrOptions?.passengerCount ?? passengerCount;
    return userApi.get('/api/rides/get-fare', {
      params: { pickup, destination, passengerCount: resolvedPassengers },
      signal,
    });
  },
  createRide: (payload, idempotencyKey = null) =>
    userApi.post('/api/rides/create', payload, {
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    }),
  confirmRide: (rideId) => captainApi.post('/api/rides/confirm', { rideId }),
  rejectRide: (rideId) => captainApi.post('/api/rides/reject', { rideId }),
  markArrived: (rideId) => captainApi.post('/api/rides/arrived', { rideId }),
  cancelRide: (rideId, reason = '') =>
    userApi.post('/api/rides/cancel', { rideId, ...(reason ? { reason } : {}) }),
  captainCancelRide: (rideId, reason = '') =>
    captainApi.post('/api/rides/captain-cancel', { rideId, ...(reason ? { reason } : {}) }),
  releaseRide: (rideId, reason = '') =>
    captainApi.post('/api/rides/captain-release', { rideId, ...(reason ? { reason } : {}) }),
  startRide: (rideId, otp) =>
    captainApi.post('/api/rides/start-ride', { rideId, otp }),
  endRide: (rideId) =>
    captainApi.post('/api/rides/end-ride', { rideId }),
  getRideById: (rideId, role = 'user') =>
    (role === 'captain' ? captainApi : userApi).get(`/api/rides/${rideId}`),
  getRideRoute: (rideId, role = 'user', origin = null) =>
    (role === 'captain' ? captainApi : userApi).get(`/api/rides/${rideId}/route`, {
      params:
        origin?.lat != null && origin?.lng != null
          ? { originLat: origin.lat, originLng: origin.lng }
          : undefined,
    }),
  getUserActiveRide: () => userApi.get('/api/rides/user-active'),
  getCaptainActiveRide: () => captainApi.get('/api/rides/captain-active'),
  getUserHistory: (page = 1, limit = 10) =>
    userApi.get('/api/rides/user-history', { params: { page, limit } }),
  getCaptainHistory: (page = 1, limit = 10) =>
    captainApi.get('/api/rides/captain-history', { params: { page, limit } }),
};
