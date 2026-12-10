import mongoose from 'mongoose';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { createCorsOptions } from './src/config/cors.config.js';
import { getStorageClient } from './src/database/health/db-health.service.js';
import {
  ENTITY_ID_REGEX,
  pgCaptainRepository,
  pgPassengerRepository,
  pgRideRepository,
} from './src/database/repositories/pg.repositories.js';
import { verifyTokenAndLoadAccount } from './src/middlewares/auth.middleware.js';
import { CaptainModel } from './src/Models/captain.model.js';
import { RideModel } from './src/Models/Ride.model.js';
import { userModel } from './src/Models/user.model.js';
import { updateCaptainOperationalLocation } from './src/services/captain-location.service.js';
import {
  CAPTAIN_STATES,
  heartbeatPresence,
  removeCaptainFromAllGeo,
  setCaptainPresenceState,
} from './src/services/presence.service.js';
import { createRedisClient, isRedisReady } from './src/services/redis.service.js';
import { logger } from './src/utils/logger.js';

let io = null;
let adapterPubClient = null;
let adapterSubClient = null;

const onlineCaptainSockets = new Map();
const onlineUserSockets = new Map();
const lastUserLocationWriteAt = new Map();

const isValidLocation = (location) => {
  if (!location || typeof location !== 'object') return false;
  const { lat, lng } = location;
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    !(lat === 0 && lng === 0) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
};

const addSocketToPool = (pool, id, socketId) => {
  let set = pool.get(id);
  if (!set) {
    set = new Set();
    pool.set(id, set);
  }
  set.add(socketId);
};

const removeSocketFromPool = (pool, id, socketId) => {
  const set = pool.get(id);
  if (!set) return 0;
  set.delete(socketId);
  if (set.size === 0) {
    pool.delete(id);
    return 0;
  }
  return set.size;
};

const normalizeRequestedRole = (rawRole) => {
  if (!rawRole || typeof rawRole !== 'string') return null;
  const lower = rawRole.trim().toLowerCase();
  if (lower === 'user' || lower === 'passenger') return 'user';
  if (lower === 'captain') return 'captain';
  return null;
};

export const initializeSocket = async (server, { enableRedisAdapter = true } = {}) => {
  const serverInstance = new Server(server, {
    cors: createCorsOptions(),
  });
  io = serverInstance;

  if (enableRedisAdapter && isRedisReady()) {
    try {
      const pubClient = createRedisClient('socket-pub');
      const subClient = createRedisClient('socket-sub');
      await Promise.all([pubClient.connect(), subClient.connect()]);
      serverInstance.adapter(createAdapter(pubClient, subClient));
      adapterPubClient = pubClient;
      adapterSubClient = subClient;
      logger.info('Socket.IO Redis adapter attached');
    } catch (error) {
      logger.warn('Failed to attach Socket.IO Redis adapter; continuing in single-instance mode', {
        error,
      });
    }
  }

  serverInstance.use(async (socket, next) => {
    try {
      const authHeader = socket.handshake.headers?.authorization;
      const bearerToken =
        typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
          ? authHeader.slice(7).trim()
          : null;
      const token = socket.handshake.auth?.token || bearerToken;
      const requestedRole = normalizeRequestedRole(socket.handshake.auth?.role);

      const { account, role } = await verifyTokenAndLoadAccount(token, requestedRole);

      socket.data.userId = account._id.toString();
      socket.data.role = role;
      return next();
    } catch (error) {
      logger.warn('Socket handshake rejected', {
        socketId: socket.id,
        reason: error?.message,
      });
      return next(new Error('Unauthorized'));
    }
  });

  serverInstance.on('connection', (socket) => {
    const { userId, role } = socket.data;
    const personalRoom = `${role}:${userId}`;
    const usePg = () => getStorageClient() === 'postgres';
    socket.join(personalRoom);

    if (role === 'user') {
      addSocketToPool(onlineUserSockets, userId, socket.id);
    } else if (role === 'captain') {
      addSocketToPool(onlineCaptainSockets, userId, socket.id);
    }

    socket.on('join', async (data = {}) => {
      const claimedRole = normalizeRequestedRole(data?.userType);
      const claimedUserId = data?.userId ? String(data.userId) : null;

      if (
        (claimedUserId && claimedUserId !== userId) ||
        (claimedRole && claimedRole !== role)
      ) {
        logger.warn('Socket impersonation attempt blocked', {
          authenticatedUserId: userId,
          authenticatedRole: role,
          claimedUserId,
          claimedRole,
        });
        return socket.emit('error', {
          code: 'FORBIDDEN_IDENTITY',
          message: 'Unauthorized identity claim',
        });
      }

      socket.join(personalRoom);
      return socket.emit('join-success', {
        message: 'Successfully joined',
        socketId: socket.id,
        role,
      });
    });

    socket.on('join-ride', async (data = {}) => {
      const rideId = data?.rideId;
      const validId = usePg()
        ? Boolean(rideId && ENTITY_ID_REGEX.test(String(rideId)))
        : Boolean(rideId && mongoose.Types.ObjectId.isValid(rideId));

      if (!validId) {
        return socket.emit('error', { code: 'INVALID_RIDE_ID', message: 'Invalid ride ID' });
      }

      try {
        const ride = usePg()
          ? await pgRideRepository.findById(rideId)
          : await RideModel.findById(rideId).select('user captain status').lean();
        if (!ride) {
          return socket.emit('error', { code: 'RIDE_NOT_FOUND', message: 'Ride not found' });
        }

        const rideUserId = ride.user?._id ? String(ride.user._id) : ride.user?.toString();
        const rideCapId = ride.captain?._id ? String(ride.captain._id) : ride.captain?.toString();

        const isPassenger = role === 'user' && rideUserId === userId;
        const isCaptain = role === 'captain' && rideCapId === userId;

        if (!isPassenger && !isCaptain) {
          return socket.emit('error', {
            code: 'FORBIDDEN_RIDE_ROOM',
            message: 'You are not a participant of this ride',
          });
        }

        socket.join(`ride:${rideId}`);
        return socket.emit('join-ride-success', { rideId });
      } catch (error) {
        logger.error('Error in join-ride', { userId, role, error });
        return socket.emit('error', { code: 'JOIN_RIDE_FAILED', message: 'Failed to join ride room' });
      }
    });

    socket.on('captain-heartbeat', async () => {
      if (role !== 'captain') {
        return socket.emit('error', {
          code: 'FORBIDDEN_ROLE',
          message: 'Only captains can send presence heartbeats',
        });
      }
      try {
        const res = await heartbeatPresence({ captainId: userId });
        return socket.emit('heartbeat-ack', res);
      } catch (error) {
        logger.warn('Captain heartbeat error', { userId, error });
        return socket.emit('error', { code: 'HEARTBEAT_FAILED', message: 'Heartbeat failed' });
      }
    });

    const handleCaptainLocationUpdate = async (data = {}) => {
      if (role !== 'captain') {
        return socket.emit('error', {
          code: 'FORBIDDEN_ROLE',
          message: 'Only captains can update captain location',
        });
      }

      if (data?.userId && String(data.userId) !== userId) {
        return socket.emit('error', {
          code: 'FORBIDDEN_IDENTITY',
          message: 'Cannot update location for another captain',
        });
      }

      const location = data?.location || (data?.lat != null ? data : null);
      if (!isValidLocation(location)) {
        return socket.emit('error', {
          code: 'INVALID_LOCATION',
          message: 'Invalid location coordinates',
        });
      }

      try {
        const result = await updateCaptainOperationalLocation({
          captainId: userId,
          lat: location.lat,
          lng: location.lng,
          accuracy: location.accuracy,
          heading: location.heading ?? data?.heading,
          speed: location.speed ?? data?.speed,
          seq: data?.seq ?? location.seq,
          ts: data?.ts ?? location.ts,
        });

        if (result.reason === 'throttled' || result.reason === 'stale_sequence' || result.reason === 'stale_timestamp') {
          return undefined;
        }

        socket.emit('location-updated', { role: 'captain', location });

        if (result.activeRide?.userId) {
          const payload = {
            rideId: result.activeRide.rideId,
            status: result.activeRide.status,
            vehicleType: result.activeRide.vehicleType,
            location: {
              lat: Number(location.lat),
              lng: Number(location.lng),
              ...(location.heading != null ? { heading: Number(location.heading) } : {}),
              ...(location.speed != null ? { speed: Number(location.speed) } : {}),
            },
            seq: data?.seq ?? Date.now(),
            ts: Date.now(),
          };
          serverInstance.to(`user:${result.activeRide.userId}`).emit('captain-location', payload);
          serverInstance.to(`user:${result.activeRide.userId}`).emit('ride:captain:location', payload);
        }
      } catch (error) {
        logger.error('Error updating captain location', { userId, error });
        socket.emit('error', { code: 'LOCATION_UPDATE_FAILED', message: 'Failed to update location' });
      }
      return undefined;
    };

    socket.on('update-location-captain', handleCaptainLocationUpdate);
    socket.on('captain:location:update', handleCaptainLocationUpdate);

    socket.on('update-location-user', async (data = {}) => {
      if (role !== 'user') {
        return socket.emit('error', {
          code: 'FORBIDDEN_ROLE',
          message: 'Only passengers can update passenger location',
        });
      }

      if (data?.userId && String(data.userId) !== userId) {
        return socket.emit('error', {
          code: 'FORBIDDEN_IDENTITY',
          message: 'Cannot update location for another passenger',
        });
      }

      const { location } = data;
      if (!isValidLocation(location)) {
        return socket.emit('error', {
          code: 'INVALID_LOCATION',
          message: 'Invalid location coordinates',
        });
      }

      const throttleKey = `user:${userId}`;
      const now = Date.now();
      const last = lastUserLocationWriteAt.get(throttleKey) || 0;
      if (now - last < 500 && process.env.NODE_ENV !== 'test') {
        return undefined;
      }
      lastUserLocationWriteAt.set(throttleKey, now);

      try {
        let activeRide = null;
        if (usePg()) {
          await pgPassengerRepository.updateLocationAndSocket({
            id: userId,
            lat: location.lat,
            lng: location.lng,
          });
          activeRide = await pgRideRepository.getActiveRideForActor({ actorId: userId, role: 'user' });
        } else {
          await userModel.findByIdAndUpdate(userId, {
            $set: {
              location: {
                type: 'Point',
                coordinates: [location.lng, location.lat],
              },
              locationUpdatedAt: new Date(now),
            },
          });
          activeRide = await RideModel.findOne({
            user: userId,
            status: { $in: ['accepted', 'ongoing'] },
          })
            .select('_id captain status')
            .lean();
        }

        socket.emit('location-updated', { role: 'user', location });

        const capId = activeRide?.captain?._id
          ? String(activeRide.captain._id)
          : activeRide?.captain?.toString();
        if (capId && ['accepted', 'ongoing'].includes(activeRide?.status)) {
          serverInstance.to(`captain:${capId}`).emit('user-location', {
            rideId: String(activeRide._id),
            location: { lat: location.lat, lng: location.lng },
          });
        }
      } catch (error) {
        logger.error('Error updating passenger location', { userId, error });
        socket.emit('error', { code: 'LOCATION_UPDATE_FAILED', message: 'Failed to update location' });
      }
      return undefined;
    });

    socket.on('disconnect', async () => {
      try {
        if (role === 'captain') {
          const remaining = removeSocketFromPool(onlineCaptainSockets, userId, socket.id);
          if (remaining === 0) {
            if (usePg()) {
              await pgCaptainRepository.updateSocketId(userId, null);
            } else {
              await CaptainModel.findByIdAndUpdate(userId, { $set: { socketId: null } });
            }
            await removeCaptainFromAllGeo(userId);
            await setCaptainPresenceState(userId, { state: CAPTAIN_STATES.DISCONNECTED });

            const activeRide = usePg()
              ? await pgRideRepository.getActiveRideForActor({ actorId: userId, role: 'captain' })
              : await RideModel.findOne({
                  captain: userId,
                  status: { $in: ['accepted', 'ongoing'] },
                })
                  .select('_id user status')
                  .lean();
            const paxId = activeRide?.user?._id
              ? String(activeRide.user._id)
              : activeRide?.user?.toString();
            if (paxId) {
              try {
                Promise.resolve(
                  serverInstance?.to(`user:${paxId}`).emit('captain-disconnected', {
                    rideId: String(activeRide._id),
                    status: activeRide.status,
                  })
                ).catch(() => {});
              } catch {
                // Ignore adapter disconnect during shutdown
              }
            }
          }
        } else if (role === 'user') {
          const remaining = removeSocketFromPool(onlineUserSockets, userId, socket.id);
          if (remaining === 0) {
            if (usePg()) {
              await pgPassengerRepository.updateLocationAndSocket({ id: userId, socketId: null });
            } else {
              await userModel.findByIdAndUpdate(userId, { $set: { socketId: null } });
            }
          }
        }
      } catch (error) {
        logger.error('Socket disconnect cleanup error', { userId, role, error });
      }
    });

    (async () => {
      try {
        if (role === 'user') {
          if (usePg()) {
            await pgPassengerRepository.updateLocationAndSocket({ id: userId, socketId: socket.id });
          } else {
            await userModel.findByIdAndUpdate(userId, { $set: { socketId: socket.id } });
          }
          const activeRide = usePg()
            ? await pgRideRepository.getActiveRideForActor({ actorId: userId, role: 'user' })
            : await RideModel.findOne({
                user: userId,
                status: { $in: ['pending', 'accepted', 'ongoing'] },
              })
                .select('_id')
                .lean();
          if (activeRide) {
            socket.join(`ride:${activeRide._id}`);
          }
        } else if (role === 'captain') {
          if (usePg()) {
            await pgCaptainRepository.updateSocketId(userId, socket.id);
          } else {
            await CaptainModel.findByIdAndUpdate(userId, { $set: { socketId: socket.id } });
          }
          const activeRide = usePg()
            ? await pgRideRepository.getActiveRideForActor({ actorId: userId, role: 'captain' })
            : await RideModel.findOne({
                captain: userId,
                status: { $in: ['accepted', 'ongoing'] },
              })
                .select('_id')
                .lean();
          if (activeRide) {
            socket.join(`ride:${activeRide._id}`);
          }
        }
      } catch (error) {
        logger.error('Socket post-connect registration error', { userId, role, error });
      }
    })();
  });

  return serverInstance;
};

export const closeSocketAdapter = async () => {
  for (const client of [adapterPubClient, adapterSubClient]) {
    if (client) {
      const quitPromise = Promise.resolve(client.quit()).catch(() => {});
      await Promise.race([
        quitPromise,
        new Promise((resolve) => setTimeout(resolve, 600)),
      ]);
      try {
        client.disconnect();
      } catch {
        // Already disconnected
      }
    }
  }
  adapterPubClient = null;
  adapterSubClient = null;
};

export const emitToUser = (userId, event, data) => {
  if (!io || !userId) return false;
  io.to(`user:${String(userId)}`).emit(event, data);
  return true;
};

export const emitToCaptain = (captainId, event, data) => {
  if (!io || !captainId) return false;
  io.to(`captain:${String(captainId)}`).emit(event, data);
  return true;
};

export const emitToRide = (rideId, event, data) => {
  if (!io || !rideId) return false;
  io.to(`ride:${String(rideId)}`).emit(event, data);
  return true;
};

export const addUserToRideRoom = (role, userId, rideId) => {
  if (!io || !userId || !rideId) return;
  io.in(`${role}:${String(userId)}`).socketsJoin(`ride:${String(rideId)}`);
};

export const isCaptainOnline = (captainId) => {
  const sockets = onlineCaptainSockets.get(String(captainId));
  return Boolean(sockets && sockets.size > 0);
};

export const getOnlineCaptainIds = () => Array.from(onlineCaptainSockets.keys());

export const clearSocketStateForTests = () => {
  onlineCaptainSockets.clear();
  onlineUserSockets.clear();
  lastUserLocationWriteAt.clear();
};
