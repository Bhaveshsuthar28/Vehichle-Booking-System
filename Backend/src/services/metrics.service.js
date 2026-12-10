import { getRedisClient, isRedisReady, REDIS_KEYS } from './redis.service.js';

const localCounters = {
  offers_sent: 0,
  offers_accepted: 0,
  offers_rejected: 0,
  offers_expired: 0,
  no_captain: 0,
  duplicate_accept_blocked: 0,
  reconciliation_fixes: 0,
  dispatch_errors: 0,
  availability_queries: 0,
  socket_delivery_failures: 0,
  auth_failures: 0,
  otp_deliveries: 0,
  otp_failures: 0,
  password_resets: 0,
  slow_queries: 0,
};

const localLatencies = {
  geo_lookup_ms: [],
  dispatch_ms: [],
  acceptance_ms: [],
  availability_ms: [],
};

const MAX_SAMPLES = 200;

export const incrementMetric = async (name, by = 1) => {
  if (Object.prototype.hasOwnProperty.call(localCounters, name)) {
    localCounters[name] += by;
  } else {
    localCounters[name] = by;
  }

  if (isRedisReady()) {
    try {
      await getRedisClient().hincrby(REDIS_KEYS.metricsDispatch, name, by);
    } catch {
      // Non-critical telemetry failure
    }
  }
};

export const recordLatency = async (metricName, durationMs) => {
  const safeMs = Number(durationMs.toFixed(2));
  if (!localLatencies[metricName]) {
    localLatencies[metricName] = [];
  }
  localLatencies[metricName].push(safeMs);
  if (localLatencies[metricName].length > MAX_SAMPLES) {
    localLatencies[metricName].shift();
  }

  if (isRedisReady()) {
    try {
      const key = REDIS_KEYS.metricsLatencies(metricName);
      const client = getRedisClient();
      await client.lpush(key, String(safeMs));
      await client.ltrim(key, 0, MAX_SAMPLES - 1);
      await client.expire(key, 3600);
    } catch {
      // Non-critical telemetry failure
    }
  }
};

const summarizeSamples = (samples) => {
  if (!samples || samples.length === 0) return { count: 0, avgMs: 0, p95Ms: 0, maxMs: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return {
    count: sorted.length,
    avgMs: Number((sum / sorted.length).toFixed(2)),
    p95Ms: sorted[p95Idx],
    maxMs: sorted[sorted.length - 1],
  };
};

export const getOperationalMetrics = async () => {
  let redisCounters = null;
  if (isRedisReady()) {
    try {
      const raw = await getRedisClient().hgetall(REDIS_KEYS.metricsDispatch);
      redisCounters = Object.fromEntries(
        Object.entries(raw || {}).map(([k, v]) => [k, Number(v) || 0])
      );
    } catch {
      redisCounters = null;
    }
  }

  const latencySummary = {};
  for (const [k, arr] of Object.entries(localLatencies)) {
    latencySummary[k] = summarizeSamples(arr);
  }

  return {
    counters: redisCounters || { ...localCounters },
    latencies: latencySummary,
    redisConnected: isRedisReady(),
    capturedAt: new Date().toISOString(),
  };
};

export const resetMetricsForTests = () => {
  for (const key of Object.keys(localCounters)) {
    localCounters[key] = 0;
  }
  for (const key of Object.keys(localLatencies)) {
    localLatencies[key] = [];
  }
};
