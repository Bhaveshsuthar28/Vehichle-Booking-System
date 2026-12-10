import mongoose from 'mongoose';
import dns from 'node:dns';
import { logger } from '../utils/logger.js';

// Use Google DNS servers so MongoDB Atlas SRV records resolve properly on all networks
dns.setServers(['8.8.8.8', '8.8.4.4']);

const ConnectDB = async (uri = process.env.MONGO_URI) => {
  try {
    await mongoose.connect(uri, {
      maxPoolSize: 20,
      minPoolSize: 2,
      serverSelectionTimeoutMS: 10_000,
    });
    logger.info('MongoDB connected');
  } catch (error) {
    logger.error('MongoDB connection failed', { error });
    throw error;
  }
};

export { ConnectDB };
