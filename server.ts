import 'dotenv/config';
import express from 'express';
import type {NextFunction, Request, Response} from 'express';
import {createRequire} from 'node:module';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

interface RequestLoggerInstance {
  middleware: (req: Request, res: Response, next: NextFunction) => void;
}

// Reuse the standalone CommonJS gateway modules directly so preview and production share identical behavior.
const {createRequestLogger, sanitizeUrlForLogging} = require('./pushcommkey-research/src/middleware/requestLogger.js') as {
  createRequestLogger: (options?: {
    maxEntries?: number;
    printToConsole?: boolean;
    shouldLog?: (req: Request) => boolean;
    onFinalize?: (entry: Record<string, unknown>) => void;
  }) => RequestLoggerInstance;
  sanitizeUrlForLogging: (rawUrl: string) => string;
};

const {createAdmsRouter} = require('./pushcommkey-research/src/routes/admsRoutes.js') as {
  createAdmsRouter: (options?: {
    authMiddleware?: express.RequestHandler;
    eventService?: unknown;
    deviceManager?: unknown;
  }) => express.Router;
};

const {createDashboardRouter} = require('./pushcommkey-research/src/routes/dashboardRoutes.js') as {
  createDashboardRouter: (options: {
    operationsService: unknown;
    deviceRegistrationService: unknown;
    eventService: unknown;
    eventRepository: unknown;
    liveEventBus: unknown;
    config: Record<string, unknown>;
    databaseConnection?: unknown;
    healthMonitor?: unknown;
    logger?: unknown;
    serviceManager?: unknown;
  }) => express.Router;
};

const {RotatingLogger} = require('./pushcommkey-research/src/service/rotatingLogger.js') as {
  RotatingLogger: new (options: Record<string, unknown>) => {
    info: (component: string, message: string, meta?: Record<string, unknown>) => void;
    warn: (component: string, message: string, meta?: Record<string, unknown>) => void;
    error: (component: string, message: string, meta?: Record<string, unknown>) => void;
  };
};

const {HealthMonitor} = require('./pushcommkey-research/src/service/healthMonitor.js') as {
  HealthMonitor: new (options: Record<string, unknown>) => {
    start: () => boolean;
    stop: () => void;
    setHttpListening: (listening: boolean) => void;
    getStatus: () => Record<string, unknown>;
  };
};

const {WindowsServiceManager} = require('./pushcommkey-research/src/service/windowsServiceManager.js') as {
  WindowsServiceManager: new (options: Record<string, unknown>) => unknown;
};

const {createVirtualDeviceRouter} = require('./pushcommkey-research/src/routes/virtualDeviceRoutes.js') as {
  createVirtualDeviceRouter: (options: {
    virtualDeviceService: unknown;
    mockPingServer?: unknown;
    config: Record<string, unknown>;
  }) => express.Router;
};

const {SqliteKeyStorage} = require('./pushcommkey-research/src/storage/sqliteKeyStorage.js') as {
  SqliteKeyStorage: new (connection: unknown) => unknown;
};

const {KeyManagementService} = require('./pushcommkey-research/src/services/keyManagementService.js') as {
  KeyManagementService: new (storage: unknown) => unknown;
};

const {createCredentialExtractor} = require('./pushcommkey-research/src/services/credentialExtractor/credentialExtractor.js') as {
  createCredentialExtractor: (strategy: string, options?: Record<string, unknown>) => unknown;
};
require('./pushcommkey-research/src/services/credentialExtractor/developmentExtractor.js');

const {createAuthenticationMiddleware} = require('./pushcommkey-research/src/middleware/authenticationMiddleware.js') as {
  createAuthenticationMiddleware: (options: Record<string, unknown>) => express.RequestHandler;
};

const {MockPingServer} = require('./pushcommkey-research/src/integrations/ping/mockPingServer.js') as {
  MockPingServer: new (options?: Record<string, unknown>) => {
    start: () => Promise<string>;
    stop: () => Promise<void>;
    baseUrl: string | null;
    mode: string;
    requestCount: number;
  };
};

const {VirtualDeviceService} = require('./pushcommkey-research/src/virtual/virtualDeviceService.js') as {
  VirtualDeviceService: new (options: Record<string, unknown>) => {
    recordMockPingDelivery: (entry: Record<string, unknown>) => void;
  };
};

const {createDatabaseConnection} = require('./pushcommkey-research/src/database/connection.js') as {
  createDatabaseConnection: (options: {
    path: string;
    busyTimeoutMs?: number;
    walMode?: boolean;
    foreignKeys?: boolean;
  }) => {close: () => void};
};

const {initializeDatabase} = require('./pushcommkey-research/src/database/initialize.js') as {
  initializeDatabase: (connection: unknown) => unknown;
};

const {EventRepository} = require('./pushcommkey-research/src/repositories/eventRepository.js') as {
  EventRepository: new (connection: unknown) => unknown;
};

const {EventService} = require('./pushcommkey-research/src/services/eventService.js') as {
  EventService: new (
    repository: unknown,
    options?: {
      maxRetries?: number;
      retryBaseDelayMs?: number;
      retryMaxDelayMs?: number;
      deliveryMaxAttempts?: number;
      deliveryRetryBaseDelayMs?: number;
      deliveryRetryMaxDelayMs?: number;
    },
  ) => unknown;
};

const {LiveEventBus} = require('./pushcommkey-research/src/services/liveEventBus.js') as {
  LiveEventBus: new () => unknown;
};

const {GatewayOperationsService} = require('./pushcommkey-research/src/services/gatewayOperationsService.js') as {
  GatewayOperationsService: new (options: Record<string, unknown>) => {
    recordCommunicationLog: (entry: Record<string, unknown>) => unknown;
  };
};

const {createDefaultEventParserRegistry} = require('./pushcommkey-research/src/devices/parsers/devicePayloadParser.js') as {
  createDefaultEventParserRegistry: () => unknown;
};

const {DeviceAdapterRegistry} = require('./pushcommkey-research/src/devices/deviceRegistry.js') as {
  DeviceAdapterRegistry: new (adapters?: unknown[]) => {
    listAdapters: () => unknown[];
  };
};

const {DeviceManager} = require('./pushcommkey-research/src/devices/deviceManager.js') as {
  DeviceManager: new (options: {
    adapterRegistry: unknown;
    registrationService: unknown;
    parserRegistry?: unknown;
  }) => {
    shutdown: () => Promise<void>;
  };
};

const {AdmsDeviceAdapter} = require('./pushcommkey-research/src/devices/adapters/admsDeviceAdapter.js') as {
  AdmsDeviceAdapter: new (options?: {parserRegistry?: unknown}) => unknown;
};

const {TcpDeviceAdapter} = require('./pushcommkey-research/src/devices/adapters/tcpDeviceAdapter.js') as {
  TcpDeviceAdapter: new (options?: {defaultTimeoutMs?: number}) => unknown;
};

const {DeviceRegistrationService} = require('./pushcommkey-research/src/devices/services/deviceRegistrationService.js') as {
  DeviceRegistrationService: new (connection: unknown) => {
    listDevices: (options?: {origin?: string}) => unknown[];
  };
};

const {EventProcessingWorker} = require('./pushcommkey-research/src/workers/eventProcessingWorker.js') as {
  EventProcessingWorker: new (options: {
    eventService: unknown;
    parserRegistry: unknown;
    enabled?: boolean;
    pollIntervalMs?: number;
    batchSize?: number;
    concurrency?: number;
    processingTimeoutMs?: number;
    retryBaseDelayMs?: number;
    retryMaxDelayMs?: number;
    logEvents?: boolean;
  }) => {
    start: () => boolean;
    stop: () => Promise<void>;
    getStatus: () => {enabled: boolean; running: boolean; activeCount: number};
  };
};

const {PingApiClient} = require('./pushcommkey-research/src/integrations/ping/pingClient.js') as {
  PingApiClient: new (options: {
    baseUrl?: string;
    ingestPath?: string;
    mode?: string;
    isProduction?: boolean;
    token?: string;
    timeoutMs?: number;
  }) => unknown;
};

const {PingDeliveryWorker} = require('./pushcommkey-research/src/workers/pingDeliveryWorker.js') as {
  PingDeliveryWorker: new (options: {
    eventService: unknown;
    pingClient: unknown;
    enabled?: boolean;
    pollIntervalMs?: number;
    batchSize?: number;
    concurrency?: number;
    processingTimeoutMs?: number;
    retryBaseDelayMs?: number;
    retryMaxDelayMs?: number;
    logEvents?: boolean;
  }) => {
    start: () => boolean;
    stop: () => Promise<void>;
    getStatus: () => {enabled: boolean; running: boolean; activeCount: number};
  };
};

const PROJECT_ROOT = path.resolve(__dirname, 'pushcommkey-research');
const PORT = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_PRODUCTION = NODE_ENV === 'production';
const BODY_LIMIT = '1mb';

function hasNoContentType(req: http.IncomingMessage): boolean {
  const header = req.headers['content-type'];
  return header === undefined || String(header).trim() === '';
}

function captureRawBody(
  req: http.IncomingMessage & {rawBodyBuffer?: Buffer},
  _res: http.ServerResponse,
  buf: Buffer,
): void {
  if (Buffer.isBuffer(buf) && buf.length > 0) {
    req.rawBodyBuffer = Buffer.from(buf);
  }
}

function isAdmsRoute(req: Request): boolean {
  const pathname = (req.originalUrl || req.url).split('?')[0];
  return pathname.startsWith('/iclock');
}

async function startServer(): Promise<void> {
  const app = express();
  const dbPath = path.join(PROJECT_ROOT, 'data', 'gateway.sqlite');
  const backupDir = path.join(PROJECT_ROOT, 'data', 'backups');

  const dbConnection = createDatabaseConnection({
    path: dbPath,
    busyTimeoutMs: 5000,
    walMode: true,
    foreignKeys: true,
  });
  initializeDatabase(dbConnection);

  const eventRepository = new EventRepository(dbConnection);
  const eventService = new EventService(eventRepository, {
    maxRetries: 5,
    retryBaseDelayMs: 1000,
    retryMaxDelayMs: 60000,
    deliveryMaxAttempts: Number.parseInt(process.env.PING_WORKER_MAX_RETRIES || '5', 10) || 5,
    deliveryRetryBaseDelayMs:
      Number.parseInt(process.env.PING_WORKER_RETRY_BASE_DELAY_MS || '1000', 10) || 1000,
    deliveryRetryMaxDelayMs:
      Number.parseInt(process.env.PING_WORKER_RETRY_MAX_DELAY_MS || '60000', 10) || 60000,
  });
  const parserRegistry = createDefaultEventParserRegistry();
  const deviceRegistrationService = new DeviceRegistrationService(dbConnection);
  const deviceAdapterRegistry = new DeviceAdapterRegistry([
    new AdmsDeviceAdapter({parserRegistry}),
    new TcpDeviceAdapter({
      defaultTimeoutMs: Number.parseInt(process.env.DEVICE_CONNECTION_TIMEOUT_MS || '5000', 10) || 5000,
    }),
  ]);
  const deviceManager = new DeviceManager({
    adapterRegistry: deviceAdapterRegistry,
    registrationService: deviceRegistrationService,
    parserRegistry,
  });

  const eventWorker = new EventProcessingWorker({
    eventService,
    parserRegistry,
    enabled: process.env.EVENT_WORKER_ENABLED !== 'false',
    pollIntervalMs: Number.parseInt(process.env.EVENT_WORKER_POLL_INTERVAL_MS || '1000', 10) || 1000,
    batchSize: Number.parseInt(process.env.EVENT_WORKER_BATCH_SIZE || '10', 10) || 10,
    concurrency: Number.parseInt(process.env.EVENT_WORKER_CONCURRENCY || '2', 10) || 2,
    processingTimeoutMs:
      Number.parseInt(process.env.EVENT_WORKER_PROCESSING_TIMEOUT_MS || '30000', 10) || 30000,
    retryBaseDelayMs: 1000,
    retryMaxDelayMs: 60000,
    logEvents: true,
  });

  const keyStorage = new SqliteKeyStorage(dbConnection);
  const keyManagementService = new KeyManagementService(keyStorage);
  const authEnabled = IS_PRODUCTION || process.env.AUTH_ENABLED !== 'false';
  const authHeaderName = (process.env.AUTH_DEV_HEADER_NAME || 'x-dev-pushcommkey').trim().toLowerCase();
  const credentialExtractor = createCredentialExtractor('development', {
    source: (process.env.AUTH_DEV_EXTRACTOR_SOURCE || 'header').trim().toLowerCase(),
    headerName: authHeaderName,
    queryParam: (process.env.AUTH_DEV_QUERY_PARAM || 'dev_pushcommkey').trim(),
    bodyField: (process.env.AUTH_DEV_BODY_FIELD || 'dev_pushcommkey').trim(),
  });
  const authMiddleware = createAuthenticationMiddleware({
    enabled: authEnabled,
    isProduction: IS_PRODUCTION,
    extractor: credentialExtractor,
    keyManagementService,
    exposeFailureReasons: !IS_PRODUCTION,
    logEvents: process.env.LOG_AUTH_EVENTS !== 'false',
  });

  const liveEventBus = new LiveEventBus();
  const virtualDeviceService = new VirtualDeviceService({
    databaseConnection: dbConnection,
    deviceRegistrationService,
    keyManagementService,
    eventRepository,
    liveEventBus,
    defaultGatewayHost: '127.0.0.1',
    defaultGatewayPort: PORT,
    authHeaderName,
  });

  // Start the development-only MockPingServer when no external Ping API URL is configured.
  const externalPingUrl = (process.env.PING_API_BASE_URL || '').trim();
  const useEmbeddedMockPing = !IS_PRODUCTION && !externalPingUrl;
  let mockPingServer: {
    start: () => Promise<string>;
    stop: () => Promise<void>;
    baseUrl: string | null;
    mode: string;
    requestCount: number;
  } | null = null;
  let resolvedPingBaseUrl = externalPingUrl;

  if (useEmbeddedMockPing) {
    mockPingServer = new MockPingServer({
      nodeEnv: NODE_ENV,
      host: '127.0.0.1',
      port: 0,
      ingestPath: process.env.PING_API_INGEST_PATH || '/api/v1/attendance/events',
      onDelivery: (entry: Record<string, unknown>) => {
        virtualDeviceService.recordMockPingDelivery(entry);
      },
    });
    resolvedPingBaseUrl = await mockPingServer.start();
  }

  const pingApiEnabled = useEmbeddedMockPing || process.env.PING_API_ENABLED === 'true';
  const pingMode = useEmbeddedMockPing
    ? 'mock'
    : (process.env.PING_API_MODE || (IS_PRODUCTION ? 'https' : 'mock')).toLowerCase();
  const pingBaseUrl = resolvedPingBaseUrl;
  const pingToken = (process.env.PING_API_TOKEN || '').trim();
  const pingWorkerEnabled =
    useEmbeddedMockPing || (pingApiEnabled && process.env.PING_WORKER_ENABLED === 'true');
  const diagnosticsToken = (process.env.DIAGNOSTICS_API_TOKEN || '').trim();

  const pingClient = new PingApiClient({
    baseUrl: pingBaseUrl,
    ingestPath: process.env.PING_API_INGEST_PATH || '/api/v1/attendance/events',
    mode: pingMode,
    isProduction: IS_PRODUCTION,
    token: pingToken,
    timeoutMs: Number.parseInt(process.env.PING_API_TIMEOUT_MS || '5000', 10) || 5000,
  });
  const pingDeliveryWorker = new PingDeliveryWorker({
    eventService,
    pingClient,
    enabled: pingWorkerEnabled,
    pollIntervalMs: Number.parseInt(process.env.PING_WORKER_POLL_INTERVAL_MS || '2000', 10) || 2000,
    batchSize: Number.parseInt(process.env.PING_WORKER_BATCH_SIZE || '10', 10) || 10,
    concurrency: Number.parseInt(process.env.PING_WORKER_CONCURRENCY || '2', 10) || 2,
    processingTimeoutMs:
      Number.parseInt(process.env.PING_WORKER_PROCESSING_TIMEOUT_MS || '30000', 10) || 30000,
    retryBaseDelayMs:
      Number.parseInt(process.env.PING_WORKER_RETRY_BASE_DELAY_MS || '1000', 10) || 1000,
    retryMaxDelayMs:
      Number.parseInt(process.env.PING_WORKER_RETRY_MAX_DELAY_MS || '60000', 10) || 60000,
    logEvents: true,
  });

  const gatewayConfig = {
    nodeEnv: NODE_ENV,
    isProduction: IS_PRODUCTION,
    host: HOST,
    port: PORT,
    bodyLimit: BODY_LIMIT,
    database: {
      path: dbPath,
      busyTimeoutMs: 5000,
      walMode: true,
      foreignKeys: true,
    },
    auth: {
      enabled: authEnabled,
    },
    diagnostics: {
      token: diagnosticsToken,
    },
    logging: {
      printRequests: process.env.LOG_REQUESTS !== 'false',
    },
    worker: {
      enabled: process.env.EVENT_WORKER_ENABLED !== 'false',
      pollIntervalMs: Number.parseInt(process.env.EVENT_WORKER_POLL_INTERVAL_MS || '1000', 10) || 1000,
      batchSize: Number.parseInt(process.env.EVENT_WORKER_BATCH_SIZE || '10', 10) || 10,
      concurrency: Number.parseInt(process.env.EVENT_WORKER_CONCURRENCY || '2', 10) || 2,
    },
    ping: {
      enabled: pingApiEnabled,
      mode: pingMode,
      baseUrl: pingBaseUrl,
      ingestPath: process.env.PING_API_INGEST_PATH || '/api/v1/attendance/events',
      token: pingToken,
      timeoutMs: Number.parseInt(process.env.PING_API_TIMEOUT_MS || '5000', 10) || 5000,
    },
    pingWorker: {
      enabled: pingWorkerEnabled,
      pollIntervalMs: Number.parseInt(process.env.PING_WORKER_POLL_INTERVAL_MS || '2000', 10) || 2000,
      maxRetries: Number.parseInt(process.env.PING_WORKER_MAX_RETRIES || '5', 10) || 5,
    },
  };

  const operationsService = new GatewayOperationsService({
    databaseConnection: dbConnection,
    eventRepository,
    eventService,
    deviceRegistrationService,
    deviceAdapterRegistry,
    deviceManager,
    eventWorker,
    pingDeliveryWorker,
    config: gatewayConfig,
    liveEventBus,
    backupDir,
  });

  const requestLogger = createRequestLogger({
    maxEntries: 200,
    printToConsole: process.env.LOG_REQUESTS !== 'false',
    shouldLog: isAdmsRoute,
    onFinalize: (entry) => {
      try {
        operationsService.recordCommunicationLog(entry);
      } catch {
        // Never crash server if logging encounters a closed connection during shutdown.
      }
    },
  });

  const serviceLogger = new RotatingLogger({
    logDir: path.join(PROJECT_ROOT, 'logs'),
    fileName: 'gateway.log',
    maxFileSizeBytes: 10 * 1024 * 1024,
    maxFiles: 14,
    retentionDays: 30,
    mirrorToConsole: false,
  });
  const serviceManager = new WindowsServiceManager({
    serviceName: process.env.SERVICE_NAME || 'BiometricGateway',
    displayName: process.env.SERVICE_DISPLAY_NAME || 'Biometric Gateway Service',
    allowControl: process.env.ALLOW_DASHBOARD_SERVICE_CONTROL === 'true',
  });
  const healthMonitor = new HealthMonitor({
    databaseConnection: dbConnection,
    eventWorker,
    pingDeliveryWorker,
    deviceRegistrationService,
    eventRepository,
    logger: serviceLogger,
    config: gatewayConfig,
    dataDir: path.join(PROJECT_ROOT, 'data'),
    checkIntervalMs: 30000,
  });

  try {
    eventWorker.start();
    if (pingWorkerEnabled) {
      pingDeliveryWorker.start();
    }
    healthMonitor.start();
    serviceLogger.info('service', 'Biometric Gateway preview server started.', {
      environment: NODE_ENV,
      port: PORT,
    });
  } catch (error) {
    healthMonitor.stop();
    await eventWorker.stop();
    if (mockPingServer) {
      await mockPingServer.stop();
    }
    dbConnection.close();
    throw error;
  }

  app.disable('x-powered-by');
  app.set('trust proxy', true);

  app.use(requestLogger.middleware);

  app.use(express.json({limit: BODY_LIMIT, verify: captureRawBody}));
  app.use(express.urlencoded({extended: true, limit: BODY_LIMIT, verify: captureRawBody}));
  app.use(express.text({type: 'text/*', limit: BODY_LIMIT, verify: captureRawBody}));
  app.use(express.raw({type: 'application/octet-stream', limit: BODY_LIMIT, verify: captureRawBody}));
  app.use('/iclock', express.text({type: hasNoContentType, limit: BODY_LIMIT, verify: captureRawBody}));

  // Public health endpoint (non-secret status only).
  app.get('/health', (_req: Request, res: Response) => {
    const workerStatus = eventWorker.getStatus();
    const deliveryStatus = pingDeliveryWorker.getStatus();
    res.status(200).json({
      status: 'ok',
      service: 'biometric-gateway',
      environment: NODE_ENV,
      database: {
        status: 'connected',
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
        enabled: pingApiEnabled,
        mode: pingMode,
        configured: Boolean(pingBaseUrl),
        tokenConfigured: Boolean(pingToken),
      },
      devices: {
        adapters: deviceAdapterRegistry.listAdapters(),
        registeredCount: deviceRegistrationService.listDevices({origin: 'physical'}).length,
      },
      timestamp: new Date().toISOString(),
    });
  });

  // Virtual eSSL K30 Pro simulator routes (strictly disabled in production).
  app.use(
    '/api/v1/virtual',
    createVirtualDeviceRouter({
      virtualDeviceService,
      mockPingServer,
      config: gatewayConfig,
    }),
  );

  // Operational dashboard REST + SSE API.
  app.use(
    '/api/v1',
    createDashboardRouter({
      operationsService,
      deviceRegistrationService,
      eventService,
      eventRepository,
      liveEventBus,
      config: gatewayConfig,
      databaseConnection: dbConnection,
      healthMonitor,
      logger: serviceLogger,
      serviceManager,
    }),
  );

  // Unknown /api/* routes return JSON 404.
  app.use('/api', (req: Request, res: Response) => {
    res.status(404).json({
      error: 'Not Found',
      message: `No API route matches ${req.method} ${sanitizeUrlForLogging(req.originalUrl || req.url)}`,
    });
  });

  // ADMS device ingestion endpoints (protected by shared authentication middleware).
  app.use('/iclock', createAdmsRouter({authMiddleware, eventService, deviceManager}));
  app.use('/iclock', (req: Request, res: Response) => {
    res.status(404).json({
      error: 'Not Found',
      message: `No ADMS route matches ${req.method} ${sanitizeUrlForLogging(req.originalUrl || req.url)}`,
    });
  });

  // Global error handler.
  app.use(
    (
      err: Error & {status?: number; statusCode?: number; type?: string; body?: unknown},
      req: Request,
      res: Response,
      next: NextFunction,
    ) => {
      if (res.headersSent) {
        next(err);
        return;
      }

      const isMalformedJson =
        err instanceof SyntaxError && err.status === 400 && Object.prototype.hasOwnProperty.call(err, 'body');
      const isPayloadTooLarge = err.type === 'entity.too.large' || err.status === 413;
      const rawStatus =
        typeof err.status === 'number'
          ? err.status
          : typeof err.statusCode === 'number'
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
        `[ERROR] ${req.method} ${sanitizeUrlForLogging(req.originalUrl || req.url)} -> ${statusCode}: ${err.message}`,
      );

      let clientMessage = 'An unexpected server error occurred.';
      if (isMalformedJson) {
        clientMessage = 'Malformed JSON request body.';
      } else if (isPayloadTooLarge) {
        clientMessage = `Request body exceeds the ${BODY_LIMIT} limit.`;
      } else if (statusCode < 500) {
        clientMessage = errorLabel;
      }

      res.status(statusCode).json({
        error: errorLabel,
        message: clientMessage,
      });
    },
  );

  // Mount Vite middleware in development, or serve built static files in production.
  if (!IS_PRODUCTION) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, HOST, () => {
    healthMonitor.setHttpListening(true);
    console.log(`Local Biometric Gateway listening on http://${HOST}:${PORT} [${NODE_ENV}]`);
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down gateway gracefully...`);
    healthMonitor.setHttpListening(false);
    healthMonitor.stop();
    serviceLogger.info('service', `Received ${signal}; shutting down gracefully.`);
    server.close(async () => {
      try {
        await Promise.allSettled([
          eventWorker.stop(),
          pingDeliveryWorker.stop(),
          deviceManager.shutdown(),
          mockPingServer ? mockPingServer.stop() : Promise.resolve(),
        ]);
      } finally {
        dbConnection.close();
        process.exit(0);
      }
    });
    setTimeout(() => process.exit(1), 5000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Failed to start gateway server: ${message}`);
  process.exit(1);
});
