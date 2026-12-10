const SENSITIVE_KEYS = new Set([
  'password',
  'token',
  'jwt',
  'otp',
  'secret',
  'authorization',
  'cookie',
  'apikey',
  'api_key',
  'mongo_uri',
  'jwt_secret',
  'geoapify_api_key',
]);

const redactValue = (value, depth = 0) => {
  if (depth > 4 || value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      statusCode: value.statusCode,
      code: value.code,
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1));
  }
  const output = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEYS.has(k.toLowerCase())) {
      output[k] = '[REDACTED]';
    } else {
      output[k] = redactValue(v, depth + 1);
    }
  }
  return output;
};

const emitLog = (level, message, meta = {}) => {
  if (process.env.NODE_ENV === 'test' && process.env.TEST_LOGS !== 'true') {
    return;
  }
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...redactValue(meta),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
};

export const logger = {
  info: (message, meta) => emitLog('info', message, meta),
  warn: (message, meta) => emitLog('warn', message, meta),
  error: (message, meta) => emitLog('error', message, meta),
};
