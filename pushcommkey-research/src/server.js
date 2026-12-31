'use strict';

const http = require('http');
const crypto = require('crypto');
const express = require('express');
const baseConfig = require('./config/config');
const { createDatabaseConnection } = require('./database/connection');
const { initializeDatabase, checkDatabaseHealth } = require('./database/initialize');
const { createRequestLogger, sanitizeUrlForLogging } = require('./middleware/requestLogger');
const { createAuthenticationMiddleware } = require('./middleware/authenticationMiddleware');
const { createAdmsRouter } = require('./routes/admsRoutes');
const { createDashboardRouter } = require('./routes/dashboardRoutes');
const { createKeyStorage } = require('./storage/keyStorage');
const { EventRepository } = require('./repositories/eventRepository');
const { KeyManagementService } = require('./services/keyManagementService');
const { EventService } = require('./services/eventService');
const { LiveEventBus } = require('./services/liveEventBus');
const { GatewayOperationsService } = require('./services/gatewayOperationsService');
const { EventProcessingWorker } = require('./workers/eventProcessingWorker');
const { PingApiClient } = require('./integrations/ping/pingClient');
const { PingDeliveryWorker } = require('./workers/pingDeliveryWorker');
const { DeviceAdapterRegistry } = require('./devices/deviceRegistry');
const { DeviceManager } = require('./devices/deviceManager');
const { AdmsDeviceAdapter } = require('./devices/adapters/admsDeviceAdapter');
const { TcpDeviceAdapter } = require('./devices/adapters/tcpDeviceAdapter');
const { DeviceRegistrationService } = require('./devices/services/deviceRegistrationService');
const { createDefaultEventParserRegistry } = require('./devices/parsers/devicePayloadParser');
const { createCredentialExtractor } = require('./services/credentialExtractor/credentialExtractor');
// Register the built-in development-only extractor strategy.
require('./services/credentialExtractor/developmentExtractor');

function hasNoContentType(req) {
  const header = req.headers['content-type'];
  return header === undefined || String(header).trim() === '';
}

// Store a bounded raw Buffer copy before parsing so raw payloads are preserved verbatim.
function captureRawBody(req, _res, buf) {
  if (Buffer.isBuffer(buf) && buf.length > 0) {
    req.rawBodyBuffer = Buffer.from(buf);
  }
}

function createApp(overrides = {}) {
  const appConfig = overrides.config || baseConfig;
  const app = express();

  // Initialize centralized SQLite connection and run idempotent migrations once per app instance.
  const ownsDatabase = !overrides.databaseConnection;
  const databaseConnection =
    overrides.databaseConnection || createDatabaseConnection(appConfig.database);
  if (ownsDatabase) {
    initializeDatabase(databaseConnection);
  }

  // Wire storage abstraction, key service, event repository/service, extractor, and auth middleware.
  const keyStorage =
    overrides.keyStorage ||
    createKeyStorage(appConfig.auth.keyStorage, { connection: databaseConnection });
  const keyManagementService =
    overrides.keyManagementService ||
    new KeyManagementService(keyStorage, {
      keyByteLength: appConfig.auth.keyByteLength,
      maxCredentialLength: appConfig.auth.maxCredentialLength,
    });
  const eventRepository = overrides.eventRepository || new EventRepository(databaseConnection);
  const workerConfig = appConfig.worker || {
    enabled: false,
    pollIntervalMs: 1000,
    batchSize: 10,
    concurrency: 2,
    processingTimeoutMs: 30000,
    retryBaseDelayMs: 1000,
    retryMaxDelayMs: 60000,
    logEvents: true,
  };
  const pingConfig = appConfig.ping || {
    enabled: false,
    mode: appConfig.isProduction ? 'https' : 'mock',
    baseUrl: '',
    ingestPath: '/api/v1/attendance/events',
    token: '',
    timeoutMs: 5000,
  };
  const pingWorkerConfig = appConfig.pingWorker || {
    enabled: false,
    pollIntervalMs: 2000,
    batchSize: 10,
    concurrency: 2,
    processingTimeoutMs: 30000,
    maxRetries: 5,
    retryBaseDelayMs: 1000,
    retryMaxDelayMs: 60000,
    logEvents: true,
  };
  const eventService =
    overrides.eventService !== undefined
      ? overrides.eventService
      : new EventService(eventRepository, {
          maxRetries: appConfig.events ? appConfig.events.maxRetries : 5,
          retryBaseDelayMs: workerConfig.retryBaseDelayMs,
          retryMaxDelayMs: workerConfig.retryMaxDelayMs,
          deliveryMaxAttempts: pingWorkerConfig.maxRetries,
          deliveryRetryBaseDelayMs: pingWorkerConfig.retryBaseDelayMs,
          deliveryRetryMaxDelayMs: pingWorkerConfig.retryMaxDelayMs,
        });
  const eventParserRegistry =
    overrides.eventParserRegistry || createDefaultEventParserRegistry();

  // Initialize Phase 6 device registration service, protocol adapters, and device manager.
  const deviceRegistrationService =
    overrides.deviceRegistrationService || new DeviceRegistrationService(databaseConnection);
  const deviceAdapterRegistry =
    overrides.deviceAdapterRegistry ||
    new DeviceAdapterRegistry([
      new AdmsDeviceAdapter({ parserRegistry: eventParserRegistry }),
      new TcpDeviceAdapter({
        defaultTimeoutMs:
          appConfig.defaultDevice && appConfig.defaultDevice.networkConfig
            ? appConfig.defaultDevice.networkConfig.connectionTimeoutMs || 5000
            : 5000,
        connector: overrides.tcpConnector || null,
        logEvents: overrides.logTcpEvents !== undefined ? overrides.logTcpEvents : true,
        onLog: overrides.onTcpLog,
      }),
    ]);
  const deviceManager =
    overrides.deviceManager ||
    new DeviceManager({
      adapterRegistry: deviceAdapterRegistry,
      registrationService: deviceRegistrationService,
      parserRegistry: eventParserRegistry,
    });

  if (appConfig.defaultDevice && overrides.registerDefaultDevice !== false) {
    const existingById = deviceRegistrationService.getDeviceById(appConfig.defaultDevice.deviceId);
    const existingBySerial = deviceRegistrationService.getDeviceBySerial(
      appConfig.defaultDevice.serialNumber
    );
    if (!existingById && !existingBySerial) {
      try {
        deviceRegistrationService.registerDevice(appConfig.defaultDevice);
      } catch (error) {
        if (!String(error.message || '').includes('already registered')) {
          throw error;
        }
      }
    }
  }
  const eventWorker =
    overrides.eventWorker !== undefined
      ? overrides.eventWorker
      : new EventProcessingWorker({
          eventService,
          parserRegistry: eventParserRegistry,
          enabled: workerConfig.enabled,
          pollIntervalMs: workerConfig.pollIntervalMs,
          batchSize: workerConfig.batchSize,
          concurrency: workerConfig.concurrency,
          processingTimeoutMs: workerConfig.processingTimeoutMs,
          retryBaseDelayMs: workerConfig.retryBaseDelayMs,
          retryMaxDelayMs: workerConfig.retryMaxDelayMs,
          logEvents:
            overrides.logWorkerEvents !== undefined
              ? overrides.logWorkerEvents
              : workerConfig.logEvents,
          onLog: overrides.onWorkerLog,
        });

  const pingClient =
    overrides.pingClient !== undefined
      ? overrides.pingClient
      : new PingApiClient({
          baseUrl: pingConfig.baseUrl,
          ingestPath: pingConfig.ingestPath,
          mode: pingConfig.mode,
          isProduction: appConfig.isProduction,
          token: pingConfig.token,
          timeoutMs: pingConfig.timeoutMs,
        });

  const pingDeliveryWorker =
    overrides.pingDeliveryWorker !== undefined
      ? overrides.pingDeliveryWorker
      : new PingDeliveryWorker({
          eventService,
          pingClient,
          enabled: pingWorkerConfig.enabled,
          pollIntervalMs: pingWorkerConfig.pollIntervalMs,
          batchSize: pingWorkerConfig.batchSize,
          concurrency: pingWorkerConfig.concurrency,
          processingTimeoutMs: pingWorkerConfig.processingTimeoutMs,
          retryBaseDelayMs: pingWorkerConfig.retryBaseDelayMs,
          retryMaxDelayMs: pingWorkerConfig.retryMaxDelayMs,
          logEvents:
            overrides.logDeliveryEvents !== undefined
              ? overrides.logDeliveryEvents
              : pingWorkerConfig.logEvents,
          onLog: overrides.onDeliveryLog,
        });

  if (overrides.startWorker === true && eventWorker && workerConfig.enabled) {
    try {
      eventWorker.start();
    } catch (error) {
      if (ownsDatabase) {
        databaseConnection.close();
      }
      throw new Error(`Failed to start event processing worker: ${error.message}`);
    }
  }

  if (
    overrides.startDeliveryWorker === true &&
    pingDeliveryWorker &&
    pingWorkerConfig.enabled
  ) {
    try {
      pingDeliveryWorker.start();
    } catch (error) {
      if (eventWorker && typeof eventWorker.stop === 'function') {
        eventWorker.stop();
      }
      if (ownsDatabase) {
        databaseConnection.close();
      }
      throw new Error(`Failed to start Ping delivery worker: ${error.message}`);
    }
  }

  const credentialExtractor =
    overrides.credentialExtractor ||
    createCredentialExtractor(appConfig.auth.extractorStrategy, {
      ...appConfig.auth.developmentExtractor,
      maxCredentialLength: appConfig.auth.maxCredentialLength,
    });

  const authMiddleware = createAuthenticationMiddleware({
    enabled: appConfig.auth.enabled,
    isProduction: appConfig.isProduction,
    extractor: credentialExtractor,
    keyManagementService,
    exposeFailureReasons: appConfig.auth.exposeFailureReasons,
    logEvents: appConfig.logging.printAuthEvents,
    onAuthEvent: overrides.onAuthEvent,
  });

  const liveEventBus = overrides.liveEventBus || new LiveEventBus();
  const operationsService =
    overrides.operationsService ||
    new GatewayOperationsService({
      databaseConnection,
      eventRepository,
      eventService,
      deviceRegistrationService,
      deviceAdapterRegistry,
      deviceManager,
      eventWorker,
      pingDeliveryWorker,
      config: appConfig,
      liveEventBus,
      backupDir: overrides.backupDir,
    });

  const requestLogger = createRequestLogger({
    maxEntries: appConfig.maxInMemoryLogs,
    printToConsole:
      overrides.printToConsole !== undefined
        ? overrides.printToConsole
        : appConfig.logging.printRequests,
    onFinalize: (entry) => {
      // Persist ADMS / diagnostic traffic into SQLite communication_logs (skip noisy /api/v1 & /health polling).
      if (entry && entry.endpoint && entry.endpoint.startsWith('/iclock')) {
        try {
          operationsService.recordCommunicationLog(entry);
        } catch {
          // Never crash server if SQLite closes mid-request.
        }
      }
    },
  });

  app.disable('x-powered-by');

  // Register logger BEFORE body parsers so malformed (400) and oversized (413) requests are still logged.
  app.use(requestLogger.middleware);

  // Parse JSON, URL-encoded, plain-text, binary octet-stream, and headerless ADMS payloads safely.
  app.use(express.json({ limit: appConfig.bodyLimit, verify: captureRawBody }));
  app.use(express.urlencoded({ extended: true, limit: appConfig.bodyLimit, verify: captureRawBody }));
  app.use(express.text({ type: 'text/*', limit: appConfig.bodyLimit, verify: captureRawBody }));
  app.use(
    express.raw({
      type: 'application/octet-stream',
      limit: appConfig.bodyLimit,
      verify: captureRawBody,
    })
  );
  app.use(
    '/iclock',
    express.text({ type: hasNoContentType, limit: appConfig.bodyLimit, verify: captureRawBody })
  );

  // Root status route so opening the standalone gateway URL in a browser shows clear non-secret status instead of 404.
  app.get('/', (req, res) => {
    const dbHealth = checkDatabaseHealth(databaseConnection);
    const payload = {
      service: 'Biometric Gateway Service',
      status: dbHealth.ok ? 'ok' : 'degraded',
      environment: appConfig.nodeEnv,
      database: dbHealth.ok ? 'connected' : 'unavailable',
      endpoints: {
        health: '/health',
        api: '/api/v1',
        adms: '/iclock',
      },
      message: 'Background gateway service is running. The web dashboard is an optional separate interface.',
    };

    if (req.accepts(['html', 'json']) === 'html') {
      const statusText = dbHealth.ok ? 'Running' : 'Degraded';
      const statusColor = dbHealth.ok ? '#34d399' : '#fbbf24';
      const dbText = dbHealth.ok ? 'Connected (SQLite)' : 'Unavailable';
      return res
        .status(dbHealth.ok ? 200 : 503)
        .type('html')
        .send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Biometric Gateway Service</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #09090b; color: #f4f4f5; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 24px; box-sizing: border-box; }
    .card { max-width: 480px; width: 100%; background: #111113; border: 1px solid #27272a; border-radius: 10px; padding: 24px; }
    h1 { margin: 0 0 8px; font-size: 18px; }
    .status { font-size: 13px; font-weight: 600; color: ${statusColor}; margin-bottom: 16px; }
    p { margin: 0 0 16px; font-size: 13px; color: #a1a1aa; line-height: 1.5; }
    dl { margin: 0; border-top: 1px solid #27272a; padding-top: 12px; font-size: 13px; }
    .row { display: flex; justify-content: space-between; padding: 6px 0; }
    dt { color: #71717a; }
    dd { margin: 0; font-family: ui-monospace, monospace; color: #e4e4e7; }
    a { color: #60a5fa; text-decoration: none; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Biometric Gateway Service</h1>
    <div class="status">${statusText}</div>
    <p>The background gateway service is active. Closing this tab does not stop event ingestion, SQLite persistence, or cloud synchronization.</p>
    <dl>
      <div class="row"><dt>Database</dt><dd>${dbText}</dd></div>
      <div class="row"><dt>Health Check</dt><dd><a href="/health">/health</a></dd></div>
      <div class="row"><dt>API Base</dt><dd>/api/v1</dd></div>
      <div class="row"><dt>Device Endpoint</dt><dd>/iclock</dd></div>
    </dl>
  </main>
</body>
</html>`);
    }

    return res.status(dbHealth.ok ? 200 : 503).json(payload);
  });

  // Health endpoint remains unauthenticated and reports SQLite readiness without exposing file paths or secrets.
  app.get('/health', (req, res) => {
    const dbHealth = checkDatabaseHealth(databaseConnection);
    const statusCode = dbHealth.ok ? 200 : 503;

    const workerStatus =
      eventWorker && typeof eventWorker.getStatus === 'function'
        ? eventWorker.getStatus()
        : { enabled: false, running: false, activeCount: 0 };
    const deliveryStatus =
      pingDeliveryWorker && typeof pingDeliveryWorker.getStatus === 'function'
        ? pingDeliveryWorker.getStatus()
        : { enabled: false, running: false, activeCount: 0 };

    res.status(statusCode).json({
      status: dbHealth.ok ? 'ok' : 'degraded',
      service: 'pushcommkey-research',
      phase: 6,
      environment: appConfig.nodeEnv,
      authEnabled: appConfig.auth.enabled,
      database: {
        status: dbHealth.ok ? 'connected' : 'unavailable',
        driver: 'sqlite',
      },
      worker: {
        enabled: workerStatus.enabled,
        running: workerStatus.running,
        activeCount: workerStatus.activeCount,
      },
      deliveryWorker: {
        enabled: deliveryStatus.enabled,
        running: deliveryStatus.running,
        activeCount: deliveryStatus.activeCount,
      },
      ping: {
        enabled: Boolean(pingConfig.enabled),
        mode: pingConfig.mode,
        configured: Boolean(pingConfig.baseUrl),
        tokenConfigured: Boolean(pingConfig.token),
      },
      devices: {
        adapters: deviceAdapterRegistry.listAdapters(),
        registeredCount: dbHealth.ok ? deviceRegistrationService.listDevices().length : null,
      },
      timestamp: new Date().toISOString(),
    });
  });

  // Protected device diagnostics endpoint (fails closed in production if token is unset).
  app.get('/devices/:deviceId/status', (req, res) => {
    const configuredToken =
      appConfig.diagnostics && typeof appConfig.diagnostics.token === 'string'
        ? appConfig.diagnostics.token.trim()
        : '';

    if (!configuredToken) {
      if (appConfig.isProduction) {
        return res.status(403).json({
          error: 'Forbidden',
          code: 'DIAGNOSTICS_DISABLED',
          message: 'Diagnostics endpoint requires DIAGNOSTICS_API_TOKEN in production.',
        });
      }
    } else {
      const authHeader = req.headers.authorization;
      if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({
          error: 'Unauthorized',
          code: 'DIAGNOSTICS_AUTH_REQUIRED',
          message: 'Valid Bearer token is required.',
        });
      }
      const providedToken = authHeader.slice('Bearer '.length).trim();
      const expectedBuf = Buffer.from(configuredToken, 'utf8');
      const providedBuf = Buffer.from(providedToken, 'utf8');
      if (
        expectedBuf.length !== providedBuf.length ||
        !crypto.timingSafeEqual(expectedBuf, providedBuf)
      ) {
        return res.status(401).json({
          error: 'Unauthorized',
          code: 'DIAGNOSTICS_INVALID_TOKEN',
          message: 'Invalid diagnostics token.',
        });
      }
    }

    const status = deviceManager.getDeviceStatus(req.params.deviceId);
    if (!status) {
      return res.status(404).json({
        error: 'Not Found',
        code: 'DEVICE_NOT_FOUND',
        message: 'Requested device is not registered.',
      });
    }

    return res.status(200).json(status);
  });

  // Operational dashboard REST + SSE API routes (protected by Bearer token; fails closed in production).
  app.use(
    '/api/v1',
    createDashboardRouter({
      operationsService,
      deviceRegistrationService,
      eventService,
      eventRepository,
      liveEventBus,
      config: appConfig,
      databaseConnection,
      healthMonitor: overrides.healthMonitor || null,
      logger: overrides.logger || null,
      serviceManager: overrides.serviceManager || null,
      getHealthMonitor: () => app.locals.healthMonitor || null,
      getLogger: () => app.locals.logger || null,
      getServiceManager: () => app.locals.serviceManager || null,
    })
  );

  // ADMS-compatible routes protected by shared PushCommKey auth middleware & durable event ingestion.
  app.use(
    '/iclock',
    overrides.admsRouter || createAdmsRouter({ authMiddleware, eventService, deviceManager })
  );

  // 404 handler for unknown routes — always sanitize URLs to prevent reflecting query credentials.
  app.use((req, res) => {
    res.status(404).json({
      error: 'Not Found',
      message: `No route matches ${req.method} ${sanitizeUrlForLogging(req.originalUrl || req.url)}`,
    });
  });

  // Global error handler — prevents malformed payloads or unexpected errors from crashing the server.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    const isMalformedJson =
      err instanceof SyntaxError &&
      err.status === 400 &&
      Object.prototype.hasOwnProperty.call(err, 'body');
    const isPayloadTooLarge = err.type === 'entity.too.large' || err.status === 413;

    const rawStatus = Number.isInteger(err.status)
      ? err.status
      : Number.isInteger(err.statusCode)
        ? err.statusCode
        : 500;
    const statusCode = isMalformedJson
      ? 400
      : isPayloadTooLarge
        ? 413
        : rawStatus >= 400 && rawStatus < 600
          ? rawStatus
          : 500;
    const errorLabel = http.STATUS_CODES[statusCode] || 'Internal Server Error';

    console.error(
      `[ERROR] ${req.method} ${sanitizeUrlForLogging(req.originalUrl || req.url)} -> ${statusCode}: ${err.message}`
    );

    let clientMessage = 'An unexpected server error occurred.';
    if (isMalformedJson) {
      clientMessage = 'Malformed JSON request body.';
    } else if (isPayloadTooLarge) {
      clientMessage = `Request body exceeds the ${appConfig.bodyLimit} limit.`;
    } else if (statusCode < 500) {
      clientMessage = errorLabel;
    }

    res.status(statusCode).json({
      error: errorLabel,
      message: clientMessage,
    });
  });

  // Attach internal references for controlled testing & graceful shutdown without exposing over HTTP.
  app.locals.databaseConnection = databaseConnection;
  app.locals.ownsDatabase = ownsDatabase;
  app.locals.keyStorage = keyStorage;
  app.locals.keyManagementService = keyManagementService;
  app.locals.eventRepository = eventRepository;
  app.locals.eventService = eventService;
  app.locals.eventParserRegistry = eventParserRegistry;
  app.locals.eventWorker = eventWorker;
  app.locals.pingClient = pingClient;
  app.locals.pingDeliveryWorker = pingDeliveryWorker;
  app.locals.deviceAdapterRegistry = deviceAdapterRegistry;
  app.locals.deviceRegistrationService = deviceRegistrationService;
  app.locals.deviceManager = deviceManager;
  app.locals.liveEventBus = liveEventBus;
  app.locals.operationsService = operationsService;
  app.locals.credentialExtractor = credentialExtractor;

  return app;
}

if (require.main === module) {
  const app = createApp();
  const worker = app.locals.eventWorker;
  const deliveryWorker = app.locals.pingDeliveryWorker;

  if (baseConfig.worker.enabled && worker) {
    try {
      worker.start();
    } catch (error) {
      console.error(`Failed to start event processing worker: ${error.message}`);
      if (app.locals.databaseConnection) {
        app.locals.databaseConnection.close();
      }
      process.exit(1);
    }
  }

  if (baseConfig.pingWorker.enabled && baseConfig.ping.enabled && deliveryWorker) {
    try {
      deliveryWorker.start();
    } catch (error) {
      console.error(`Failed to start Ping delivery worker: ${error.message}`);
      Promise.resolve(worker && worker.stop ? worker.stop() : null).finally(() => {
        if (app.locals.databaseConnection) {
          app.locals.databaseConnection.close();
        }
        process.exit(1);
      });
      return;
    }
  }

  const server = app.listen(baseConfig.port, baseConfig.host, () => {
    console.log(
      `PushCommKey Research (Phase 6) listening on http://${baseConfig.host}:${baseConfig.port} [${baseConfig.nodeEnv}, auth=${
        baseConfig.auth.enabled ? 'enabled' : 'disabled'
      }, storage=${baseConfig.auth.keyStorage.driver}, worker=${
        baseConfig.worker.enabled ? 'enabled' : 'disabled'
      }, pingWorker=${baseConfig.pingWorker.enabled ? 'enabled' : 'disabled'}]`
    );
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down gracefully...`);

    const forceTimer = setTimeout(() => {
      console.error('Forced shutdown after timeout.');
      process.exit(1);
    }, 5000);
    forceTimer.unref();

    server.close(async () => {
      try {
        // Stop background workers and tear down device sessions BEFORE closing SQLite.
        const deviceManager = app.locals.deviceManager;
        await Promise.allSettled([
          worker && typeof worker.stop === 'function' ? worker.stop() : null,
          deliveryWorker && typeof deliveryWorker.stop === 'function' ? deliveryWorker.stop() : null,
          deviceManager && typeof deviceManager.shutdown === 'function'
            ? deviceManager.shutdown()
            : null,
        ]);
        if (app.locals.databaseConnection) {
          app.locals.databaseConnection.close();
        }
        clearTimeout(forceTimer);
        process.exit(0);
      } catch (error) {
        console.error(`Error during graceful shutdown: ${error.message}`);
        clearTimeout(forceTimer);
        process.exit(1);
      }
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  server.on('error', async (error) => {
    console.error(`Failed to start server: ${error.message}`);
    try {
      const deviceManager = app.locals.deviceManager;
      await Promise.allSettled([
        worker && typeof worker.stop === 'function' ? worker.stop() : null,
        deliveryWorker && typeof deliveryWorker.stop === 'function' ? deliveryWorker.stop() : null,
        deviceManager && typeof deviceManager.shutdown === 'function'
          ? deviceManager.shutdown()
          : null,
      ]);
    } finally {
      if (app.locals.databaseConnection) {
        app.locals.databaseConnection.close();
      }
      process.exit(1);
    }
  });
}

module.exports = {
  createApp,
};
