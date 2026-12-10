import {
  apiRequest,
  connectAuthenticatedSocket,
  registerCaptain,
  registerPassenger,
  resetTestDatabase,
  startTestServer,
  stopTestServer,
  waitForSocketEvent,
} from './testHelper.js';
import { createRedisClient } from '../src/services/redis.service.js';

export const createRedisClientForMultiTest = (label) => createRedisClient(label);

export {
  apiRequest,
  connectAuthenticatedSocket,
  registerCaptain,
  registerPassenger,
  resetTestDatabase,
  startTestServer,
  stopTestServer,
  waitForSocketEvent,
};
