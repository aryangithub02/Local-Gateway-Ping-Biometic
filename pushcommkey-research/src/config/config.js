'use strict';

const dotenv = require('dotenv');
const path = require('path');
const { parseDeviceEnvConfig } = require('../devices/schemas/deviceConfiguration');

const PROJECT_ROOT = path.resolve(__dirname, '../..');

// Load environment variables from the project root .env file without overriding preset env vars.
dotenv.config({ path: path.join(PROJECT_ROOT, '.env') });

const DEFAULT_HOST = '0.0.0.0';
const DEFAULT_PORT = 8080;
const DEFAULT_DB_PATH = path.join(PROJECT_ROOT, 'data', 'pushcommkey.sqlite');

function parsePort(rawPort) {
  if (rawPort === undefined || rawPort === '') {
    return DEFAULT_PORT;
  }

  const normalized = String(rawPort).trim();
  if (!/^\d+$/.test(normalized)) {
    throw new Error(`Invalid PORT value "${rawPort}". Expected an integer between 1 and 65535.`);
  }

  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid PORT value "${rawPort}". Expected an integer between 1 and 65535.`);
  }

  return parsed;
}

function parseBoolean(rawValue, defaultValue, varName) {
  if (rawValue === undefined || rawValue === '') {
    return defaultValue;
  }

  const normalized = String(rawValue).trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
    return true;
  }
  if (normalized === 'false' || normalized === '0' || normalized === 'no') {
    return false;
  }

  throw new Error(`Invalid ${varName} value "${rawValue}". Expected true or false.`);
}

function parsePositiveInteger(rawValue, defaultValue, varName) {
  if (rawValue === undefined || rawValue === '') {
    return defaultValue;
  }

  const normalized = String(rawValue).trim();
  if (!/^\d+$/.test(normalized)) {
    throw new Error(`Invalid ${varName} value "${rawValue}". Expected a positive integer.`);
  }

  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`Invalid ${varName} value "${rawValue}". Expected a positive integer.`);
  }

  return parsed;
}

function parseNonNegativeInteger(rawValue, defaultValue, varName) {
  if (rawValue === undefined || rawValue === '') {
    return defaultValue;
  }

  const normalized = String(rawValue).trim();
  if (!/^\d+$/.test(normalized)) {
    throw new Error(`Invalid ${varName} value "${rawValue}". Expected a non-negative integer.`);
  }

  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid ${varName} value "${rawValue}". Expected a non-negative integer.`);
  }

  return parsed;
}

function resolveDatabasePath(rawPath) {
  if (!rawPath || String(rawPath).trim() === '') {
    return DEFAULT_DB_PATH;
  }
  const trimmed = String(rawPath).trim();
  if (trimmed === ':memory:') {
    return ':memory:';
  }
  return path.isAbsolute(trimmed) ? trimmed : path.resolve(PROJECT_ROOT, trimmed);
}

function buildWorkerConfig(env) {
  const enabled = parseBoolean(env.EVENT_WORKER_ENABLED, true, 'EVENT_WORKER_ENABLED');
  const pollIntervalMs = parsePositiveInteger(
    env.EVENT_WORKER_POLL_INTERVAL_MS,
    1000,
    'EVENT_WORKER_POLL_INTERVAL_MS'
  );
  const batchSize = parsePositiveInteger(env.EVENT_WORKER_BATCH_SIZE, 10, 'EVENT_WORKER_BATCH_SIZE');
  const concurrency = parsePositiveInteger(
    env.EVENT_WORKER_CONCURRENCY,
    2,
    'EVENT_WORKER_CONCURRENCY'
  );
  const processingTimeoutMs = parsePositiveInteger(
    env.EVENT_WORKER_PROCESSING_TIMEOUT_MS,
    30000,
    'EVENT_WORKER_PROCESSING_TIMEOUT_MS'
  );
  const retryBaseDelayMs = parseNonNegativeInteger(
    env.EVENT_WORKER_RETRY_BASE_DELAY_MS,
    1000,
    'EVENT_WORKER_RETRY_BASE_DELAY_MS'
  );
  const retryMaxDelayMs = parsePositiveInteger(
    env.EVENT_WORKER_RETRY_MAX_DELAY_MS,
    60000,
    'EVENT_WORKER_RETRY_MAX_DELAY_MS'
  );
  const logEvents = parseBoolean(env.EVENT_WORKER_LOG_EVENTS, true, 'EVENT_WORKER_LOG_EVENTS');

  if (batchSize > 500) {
    throw new Error(`Invalid EVENT_WORKER_BATCH_SIZE value "${batchSize}". Must be <= 500.`);
  }
  if (concurrency > 64) {
    throw new Error(`Invalid EVENT_WORKER_CONCURRENCY value "${concurrency}". Must be <= 64.`);
  }
  if (retryMaxDelayMs < retryBaseDelayMs) {
    throw new Error(
      `Invalid retry backoff configuration: EVENT_WORKER_RETRY_MAX_DELAY_MS (${retryMaxDelayMs}) must be >= EVENT_WORKER_RETRY_BASE_DELAY_MS (${retryBaseDelayMs}).`
    );
  }

  return {
    enabled,
    pollIntervalMs,
    batchSize,
    concurrency,
    processingTimeoutMs,
    retryBaseDelayMs,
    retryMaxDelayMs,
    logEvents,
  };
}

function buildPingConfig(env, isProduction) {
  const enabled = parseBoolean(env.PING_API_ENABLED, false, 'PING_API_ENABLED');
  const rawMode = (env.PING_API_MODE || (isProduction ? 'https' : 'mock')).trim().toLowerCase();
  if (!['mock', 'https'].includes(rawMode)) {
    throw new Error(`Invalid PING_API_MODE value "${rawMode}". Expected "mock" or "https".`);
  }
  if (isProduction && rawMode === 'mock') {
    throw new Error(
      'Invalid configuration: PING_API_MODE cannot be "mock" when NODE_ENV is "production".'
    );
  }

  const baseUrl = env.PING_API_BASE_URL ? String(env.PING_API_BASE_URL).trim() : '';
  const ingestPath = env.PING_API_INGEST_PATH
    ? String(env.PING_API_INGEST_PATH).trim()
    : '/api/v1/attendance/events';
  if (!ingestPath.startsWith('/')) {
    throw new Error(`Invalid PING_API_INGEST_PATH value "${ingestPath}". Must start with "/".`);
  }

  const token = env.PING_API_TOKEN ? String(env.PING_API_TOKEN).trim() : '';
  const timeoutMs = parsePositiveInteger(env.PING_API_TIMEOUT_MS, 5000, 'PING_API_TIMEOUT_MS');

  if (baseUrl !== '') {
    let parsedUrl;
    try {
      parsedUrl = new URL(baseUrl);
    } catch {
      throw new Error(`Invalid PING_API_BASE_URL value "${baseUrl}". Expected a valid URL.`);
    }

    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      throw new Error(
        `Invalid PING_API_BASE_URL protocol "${parsedUrl.protocol}". Expected http: or https:.`
      );
    }

    if ((isProduction || rawMode === 'https') && parsedUrl.protocol !== 'https:') {
      throw new Error(
        'Invalid configuration: PING_API_BASE_URL must use https:// in production or https mode.'
      );
    }
  } else if (enabled) {
    throw new Error('Invalid configuration: PING_API_BASE_URL is required when PING_API_ENABLED=true.');
  }

  return {
    enabled,
    mode: rawMode,
    baseUrl,
    ingestPath,
    token,
    timeoutMs,
  };
}

function buildPingWorkerConfig(env, pingConfig) {
  const enabled = parseBoolean(env.PING_WORKER_ENABLED, false, 'PING_WORKER_ENABLED');
  const pollIntervalMs = parsePositiveInteger(
    env.PING_WORKER_POLL_INTERVAL_MS,
    2000,
    'PING_WORKER_POLL_INTERVAL_MS'
  );
  const batchSize = parsePositiveInteger(
    env.PING_WORKER_BATCH_SIZE,
    10,
    'PING_WORKER_BATCH_SIZE'
  );
  const concurrency = parsePositiveInteger(
    env.PING_WORKER_CONCURRENCY,
    2,
    'PING_WORKER_CONCURRENCY'
  );
  const processingTimeoutMs = parsePositiveInteger(
    env.PING_WORKER_PROCESSING_TIMEOUT_MS,
    30000,
    'PING_WORKER_PROCESSING_TIMEOUT_MS'
  );
  const maxRetries = parseNonNegativeInteger(
    env.PING_WORKER_MAX_RETRIES,
    5,
    'PING_WORKER_MAX_RETRIES'
  );
  const retryBaseDelayMs = parseNonNegativeInteger(
    env.PING_WORKER_RETRY_BASE_DELAY_MS,
    1000,
    'PING_WORKER_RETRY_BASE_DELAY_MS'
  );
  const retryMaxDelayMs = parsePositiveInteger(
    env.PING_WORKER_RETRY_MAX_DELAY_MS,
    60000,
    'PING_WORKER_RETRY_MAX_DELAY_MS'
  );
  const logEvents = parseBoolean(env.PING_WORKER_LOG_EVENTS, true, 'PING_WORKER_LOG_EVENTS');

  if (batchSize > 500) {
    throw new Error(`Invalid PING_WORKER_BATCH_SIZE value "${batchSize}". Must be <= 500.`);
  }
  if (concurrency > 64) {
    throw new Error(`Invalid PING_WORKER_CONCURRENCY value "${concurrency}". Must be <= 64.`);
  }
  if (retryMaxDelayMs < retryBaseDelayMs) {
    throw new Error(
      `Invalid Ping retry backoff: PING_WORKER_RETRY_MAX_DELAY_MS (${retryMaxDelayMs}) must be >= PING_WORKER_RETRY_BASE_DELAY_MS (${retryBaseDelayMs}).`
    );
  }
  if (enabled && !pingConfig.enabled) {
    throw new Error(
      'Invalid configuration: PING_API_ENABLED must be true when PING_WORKER_ENABLED=true.'
    );
  }

  return {
    enabled,
    pollIntervalMs,
    batchSize,
    concurrency,
    processingTimeoutMs,
    maxRetries,
    retryBaseDelayMs,
    retryMaxDelayMs,
    logEvents,
  };
}

function buildConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV && env.NODE_ENV.trim() !== '' ? env.NODE_ENV.trim() : 'development';
  const isProduction = nodeEnv === 'production';

  // Fail closed in production: authentication cannot be silently disabled when NODE_ENV=production.
  const rawAuthEnabled = env.AUTH_ENABLED;
  const authEnabled = isProduction
    ? parseBoolean(rawAuthEnabled, true, 'AUTH_ENABLED')
    : parseBoolean(rawAuthEnabled, false, 'AUTH_ENABLED');

  if (isProduction && !authEnabled) {
    throw new Error(
      'Invalid configuration: AUTH_ENABLED cannot be false when NODE_ENV is "production".'
    );
  }

  const extractorSource = (env.AUTH_DEV_EXTRACTOR_SOURCE || 'header').trim().toLowerCase();
  if (!['header', 'query', 'body'].includes(extractorSource)) {
    throw new Error(
      `Invalid AUTH_DEV_EXTRACTOR_SOURCE value "${extractorSource}". Expected header, query, or body.`
    );
  }

  const keyStorageDriver = (env.KEY_STORAGE_DRIVER || 'sqlite').trim().toLowerCase();
  if (!['sqlite', 'memory'].includes(keyStorageDriver)) {
    throw new Error(
      `Invalid KEY_STORAGE_DRIVER value "${keyStorageDriver}". Expected "sqlite" or "memory".`
    );
  }

  const pingConfig = buildPingConfig(env, isProduction);
  const pingWorkerConfig = buildPingWorkerConfig(env, pingConfig);
  const diagnosticsToken = env.DIAGNOSTICS_API_TOKEN ? String(env.DIAGNOSTICS_API_TOKEN).trim() : '';
  const defaultDevice = parseDeviceEnvConfig(env);

  return {
    host: env.HOST && env.HOST.trim() !== '' ? env.HOST.trim() : DEFAULT_HOST,
    port: parsePort(env.PORT),
    nodeEnv,
    isProduction,
    bodyLimit: '1mb',
    maxInMemoryLogs: 100,
    database: {
      path: resolveDatabasePath(env.DB_PATH),
      busyTimeoutMs: parsePositiveInteger(env.DB_BUSY_TIMEOUT_MS, 5000, 'DB_BUSY_TIMEOUT_MS'),
      walMode: parseBoolean(env.DB_WAL_MODE, true, 'DB_WAL_MODE'),
      foreignKeys: true,
    },
    events: {
      maxRetries: parsePositiveInteger(env.EVENT_MAX_RETRIES, 5, 'EVENT_MAX_RETRIES'),
    },
    worker: buildWorkerConfig(env),
    ping: pingConfig,
    pingWorker: pingWorkerConfig,
    diagnostics: {
      token: diagnosticsToken,
    },
    defaultDevice,
    logging: {
      printRequests: parseBoolean(env.LOG_REQUESTS, true, 'LOG_REQUESTS'),
      printAuthEvents: parseBoolean(env.LOG_AUTH_EVENTS, true, 'LOG_AUTH_EVENTS'),
      maxFileSizeBytes: parsePositiveInteger(
        env.LOG_MAX_FILE_SIZE_BYTES,
        10 * 1024 * 1024,
        'LOG_MAX_FILE_SIZE_BYTES'
      ),
      maxFiles: parsePositiveInteger(env.LOG_MAX_FILES, 14, 'LOG_MAX_FILES'),
      retentionDays: parsePositiveInteger(env.LOG_RETENTION_DAYS, 30, 'LOG_RETENTION_DAYS'),
    },
    service: {
      name: (env.SERVICE_NAME || 'BiometricGateway').trim(),
      displayName: (env.SERVICE_DISPLAY_NAME || 'Biometric Gateway Service').trim(),
      dataDir: env.DATA_DIR && env.DATA_DIR.trim() !== '' ? env.DATA_DIR.trim() : null,
      logDir: env.LOG_DIR && env.LOG_DIR.trim() !== '' ? env.LOG_DIR.trim() : null,
      shutdownTimeoutMs: parsePositiveInteger(
        env.SERVICE_SHUTDOWN_TIMEOUT_MS,
        15000,
        'SERVICE_SHUTDOWN_TIMEOUT_MS'
      ),
      healthCheckIntervalMs: parsePositiveInteger(
        env.HEALTH_CHECK_INTERVAL_MS,
        30000,
        'HEALTH_CHECK_INTERVAL_MS'
      ),
      allowDashboardControl: parseBoolean(
        env.ALLOW_DASHBOARD_SERVICE_CONTROL,
        false,
        'ALLOW_DASHBOARD_SERVICE_CONTROL'
      ),
    },
    backup: {
      enabled: parseBoolean(env.BACKUP_SCHEDULER_ENABLED, true, 'BACKUP_SCHEDULER_ENABLED'),
      intervalMs: parsePositiveInteger(
        env.BACKUP_INTERVAL_MS,
        24 * 60 * 60 * 1000,
        'BACKUP_INTERVAL_MS'
      ),
      retentionDays: parsePositiveInteger(env.BACKUP_RETENTION_DAYS, 30, 'BACKUP_RETENTION_DAYS'),
      maxBackups: parsePositiveInteger(env.BACKUP_MAX_COUNT, 30, 'BACKUP_MAX_COUNT'),
    },
    auth: {
      enabled: authEnabled,
      extractorStrategy: (env.AUTH_EXTRACTOR_STRATEGY || 'development').trim().toLowerCase(),
      developmentExtractor: {
        source: extractorSource,
        headerName: (env.AUTH_DEV_HEADER_NAME || 'x-dev-pushcommkey').trim().toLowerCase(),
        queryParam: (env.AUTH_DEV_QUERY_PARAM || 'dev_pushcommkey').trim(),
        bodyField: (env.AUTH_DEV_BODY_FIELD || 'dev_pushcommkey').trim(),
      },
      keyStorage: {
        driver: keyStorageDriver,
      },
      keyByteLength: parsePositiveInteger(env.AUTH_KEY_BYTES, 32, 'AUTH_KEY_BYTES'),
      maxCredentialLength: parsePositiveInteger(
        env.AUTH_MAX_CREDENTIAL_LENGTH,
        256,
        'AUTH_MAX_CREDENTIAL_LENGTH'
      ),
      exposeFailureReasons: isProduction
        ? false
        : parseBoolean(env.AUTH_EXPOSE_FAILURE_REASONS, true, 'AUTH_EXPOSE_FAILURE_REASONS'),
    },
  };
}

const config = buildConfig(process.env);
config.buildConfig = buildConfig;

module.exports = config;
