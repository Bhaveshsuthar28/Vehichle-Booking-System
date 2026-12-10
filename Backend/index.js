import http from 'node:http';
import dotenv from 'dotenv';
import { ConnectDB } from './src/database/database.connect.js';
import { connectPostgres, disconnectPostgres } from './src/config/database.pg.js';
import { getStorageClient } from './src/database/health/db-health.service.js';
import { app } from './app.js';
import { initializeSocket } from './socket.js';
import { connectRedis, disconnectRedis } from './src/services/redis.service.js';
import {
  reconcileRedisWithMongo,
  startReconciliationScheduler,
  stopReconciliationScheduler,
} from './src/services/reconciliation.service.js';
import { cleanupExpiredPendingRegistrations } from './src/services/otpService.js';
import { validateSmtpConfiguration } from './src/services/emailService.js';
import { logger } from './src/utils/logger.js';

dotenv.config();

const port = process.env.PORT || 8000;

async function bootstrap() {
  const activeClient = getStorageClient();

  if (activeClient === 'postgres') {
    await connectPostgres({ admin: false });
    if (process.env.MONGO_URI) {
      ConnectDB().catch((err) => {
        logger.warn('Optional MongoDB rollback connection failed', { message: err?.message });
      });
    }
  } else {
    await ConnectDB();
  }

  try {
    await connectRedis();
    await reconcileRedisWithMongo();
    startReconciliationScheduler(30_000);
  } catch (redisErr) {
    logger.warn('Redis unavailable on startup; dispatch & availability endpoints will report unavailable until Redis connects', {
      error: redisErr,
    });
  }

  const smtpHealth = await validateSmtpConfiguration({ verifyRemote: false });
  logger.info('SMTP email verification configuration checked', {
    configured: smtpHealth.configured,
    host: smtpHealth.host,
    port: smtpHealth.port,
  });

  const otpCleanupTimer = setInterval(() => {
    cleanupExpiredPendingRegistrations().catch(() => {});
  }, 15 * 60 * 1000);
  otpCleanupTimer.unref?.();

  const server = http.createServer(app);
  await initializeSocket(server);

  server.on('error', (error) => {
    logger.error('HTTP server error', { error });
    process.exit(1);
  });

  const shutdown = async (signal) => {
    logger.info('Shutting down RideMesh backend cleanly', { signal });
    stopReconciliationScheduler();
    server.close(async () => {
      await disconnectRedis().catch(() => {});
      await disconnectPostgres().catch(() => {});
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  server.listen(port, () => {
    logger.info('RideMesh backend listening', { port, storage: activeClient });
  });
}

bootstrap().catch((err) => {
  logger.error('Failed to start RideMesh backend', { error: err });
  process.exit(1);
});
