import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { createCorsOptions } from './src/config/cors.config.js';
import { getDatabaseHealthReport, getStorageClient } from './src/database/health/db-health.service.js';
import { getCitusWorkerHealth, getPgPoolStats, pingPostgres } from './src/config/database.pg.js';
import { requestIdMiddleware } from './src/middlewares/requestId.middleware.js';
import { securityHeadersMiddleware } from './src/middlewares/securityHeaders.middleware.js';
import { errorHandler, notFoundHandler } from './src/middlewares/error.middleware.js';
import { UserRouter } from './src/Routes/user.route.js';
import { CaptainRouter } from './src/Routes/captain.route.js';
import { MapRouter } from './src/Routes/maps.routes.js';
import { RideRouter } from './src/Routes/rides.routes.js';
import { AvailabilityRouter } from './src/Routes/availability.routes.js';
import { AuthOtpRouter } from './src/Routes/auth.routes.js';
import { FareRouter } from './src/Routes/fare.routes.js';
import { VehicleRouter } from './src/Routes/vehicle.routes.js';
import { getEmailConfigSummary } from './src/services/emailService.js';
import { isRedisReady, pingRedis } from './src/services/redis.service.js';

const app = express();
app.disable('x-powered-by');

app.use(requestIdMiddleware);
app.use(securityHeadersMiddleware);
app.use(cors(createCorsOptions()));
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use(cookieParser());
app.use(express.static('public'));

app.get('/health/live', (req, res) => {
  res.status(200).json({
    status: 'alive',
    service: 'ridemesh-backend',
    uptimeSeconds: Math.floor(process.uptime()),
  });
});

app.get('/health/ready', async (req, res) => {
  const activeClient = getStorageClient();
  const [pgOk, redisOk, citus] = await Promise.all([
    activeClient === 'postgres' ? pingPostgres() : Promise.resolve(true),
    pingRedis().catch(() => false),
    activeClient === 'postgres' ? getCitusWorkerHealth() : Promise.resolve({ citusAvailable: false }),
  ]);

  const dbOk = activeClient === 'postgres' ? pgOk : Boolean((await getDatabaseHealthReport().catch(() => null))?.mongo?.connected);
  const ready = dbOk && redisOk;

  res.status(ready ? 200 : 503).json({
    status: ready ? 'ready' : 'degraded',
    storage: activeClient,
    databaseReady: dbOk,
    redisReady: redisOk,
    ...(activeClient === 'postgres'
      ? {
          citusActiveWorkers: citus.activeWorkers,
          citusTotalWorkers: citus.totalWorkers,
          pool: getPgPoolStats().app,
        }
      : {}),
  });
});

app.get('/health', async (req, res) => {
  const dbHealth = await getDatabaseHealthReport().catch(() => null);
  const emailSummary = getEmailConfigSummary();
  res.status(200).json({
    status: 'ok',
    service: 'ridemesh-backend',
    redis: isRedisReady() ? 'connected' : 'disconnected',
    storage: dbHealth?.activeClient || 'postgres',
    postgres: dbHealth?.postgres || { connected: false },
    mongo: dbHealth?.mongo || { connected: false },
    email: {
      configured: emailSummary.configured,
    },
  });
});

app.use('/api/auth', AuthOtpRouter);
app.use('/api/users', UserRouter);
app.use('/api/captains', CaptainRouter);
app.use('/api/maps', MapRouter);
app.use('/api/rides', RideRouter);
app.use('/api/availability', AvailabilityRouter);
app.use('/api/vehicles', VehicleRouter);
app.use('/api/fare', FareRouter);

app.use(notFoundHandler);
app.use(errorHandler);

export { app };
