import 'dotenv/config';
import express from 'express';
import type {NextFunction, Request, Response} from 'express';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

interface AdmsLogEntry {
  id: string;
  timestamp: string;
  method: string;
  url: string;
  path: string;
  endpoint: string;
  clientIp: string;
  deviceSerial: string | null;
  contentType: string;
  headers: Record<string, string | string[]>;
  redactedHeaderKeys: string[];
  query: Record<string, unknown>;
  rawBody: unknown;
  rawBodyByteLength: number;
  parsedBody: unknown;
  body: unknown;
  authFieldLocations: {inHeaders: string[]; inQuery: string[]; inBody: string[]};
  statusCode: number | null;
  responseStatus: number | null;
  responseBody: unknown;
  durationMs: number | null;
}

interface RequestLoggerInstance {
  middleware: (req: Request, res: Response, next: NextFunction) => void;
  getLogs: () => AdmsLogEntry[];
  clearLogs: () => void;
}

// Reuse the exact standalone CommonJS modules so preview and standalone server behave identically.
const {createRequestLogger, sanitizeUrlForLogging} = require('./pushcommkey-research/src/middleware/requestLogger.js') as {
  createRequestLogger: (options?: {
    maxEntries?: number;
    printToConsole?: boolean;
    shouldLog?: (req: Request) => boolean;
  }) => RequestLoggerInstance;
  sanitizeUrlForLogging: (rawUrl: string) => string;
};

const {createAdmsRouter} = require('./pushcommkey-research/src/routes/admsRoutes.js') as {
  createAdmsRouter: (options?: {eventService?: unknown}) => express.Router;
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

const {EventParserRegistry} = require('./pushcommkey-research/src/parsers/eventParser.js') as {
  EventParserRegistry: new (parsers: unknown[]) => unknown;
};

const {SyntheticDevEventParser} = require('./pushcommkey-research/src/parsers/syntheticDevParser.js') as {
  SyntheticDevEventParser: new () => unknown;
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
const ALLOWED_PROJECT_FILES = [
  'package.json',
  '.env',
  '.env.example',
  '.gitignore',
  'src/config/config.js',
  'src/database/connection.js',
  'src/database/initialize.js',
  'src/database/migrations/001_initial_schema.js',
  'src/database/migrations/002_event_processing_columns.js',
  'src/database/migrations/003_cloud_delivery_columns.js',
  'src/integrations/ping/deliverySerializer.js',
  'src/integrations/ping/pingClient.js',
  'src/integrations/ping/mockPingServer.js',
  'src/middleware/requestLogger.js',
  'src/middleware/authenticationMiddleware.js',
  'src/parsers/eventParser.js',
  'src/parsers/syntheticDevParser.js',
  'src/routes/admsRoutes.js',
  'src/repositories/eventRepository.js',
  'src/services/keyManagementService.js',
  'src/services/eventService.js',
  'src/services/credentialExtractor/credentialExtractor.js',
  'src/services/credentialExtractor/developmentExtractor.js',
  'src/storage/keyStorage.js',
  'src/storage/sqliteKeyStorage.js',
  'src/utils/authenticationErrors.js',
  'src/workers/eventProcessingWorker.js',
  'src/workers/pingDeliveryWorker.js',
  'src/server.js',
  'tests/keyManagement.test.js',
  'tests/authentication.test.js',
  'tests/eventStorage.test.js',
  'tests/eventLifecycle.test.js',
  'tests/eventParser.test.js',
  'tests/eventWorker.test.js',
  'tests/pingClient.test.js',
  'tests/pingDeliveryWorker.test.js',
  'README.md',
  'docs/phase2-protocol-research.md',
  'docs/phase5-ping-integration.md',
] as const;

const PORT = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const NODE_ENV = process.env.NODE_ENV || 'development';
const BODY_LIMIT = '1mb';

function hasNoContentType(req: http.IncomingMessage): boolean {
  const header = req.headers['content-type'];
  return header === undefined || String(header).trim() === '';
}

function captureRawBody(req: http.IncomingMessage & {rawBodyBuffer?: Buffer}, _res: http.ServerResponse, buf: Buffer): void {
  if (Buffer.isBuffer(buf) && buf.length > 0) {
    req.rawBodyBuffer = Buffer.from(buf);
  }
}

function isDiagnosticRoute(req: Request): boolean {
  const pathname = (req.originalUrl || req.url).split('?')[0];
  return pathname === '/health' || pathname.startsWith('/iclock');
}

function readStandaloneProjectFiles(): Array<{path: string; content: string; sizeBytes: number}> {
  const files: Array<{path: string; content: string; sizeBytes: number}> = [];

  for (const relativePath of ALLOWED_PROJECT_FILES) {
    const resolvedPath = path.resolve(PROJECT_ROOT, relativePath);
    if (!resolvedPath.startsWith(PROJECT_ROOT + path.sep)) {
      continue;
    }

    if (!fs.existsSync(resolvedPath)) {
      continue;
    }

    const content = fs.readFileSync(resolvedPath, 'utf8');
    files.push({
      path: `pushcommkey-research/${relativePath}`,
      content,
      sizeBytes: Buffer.byteLength(content, 'utf8'),
    });
  }

  return files;
}

async function startServer(): Promise<void> {
  const app = express();
  const requestLogger = createRequestLogger({
    maxEntries: 100,
    printToConsole: true,
    shouldLog: isDiagnosticRoute,
  });

  app.disable('x-powered-by');
  app.set('trust proxy', true);

  // Register logger BEFORE body parsers so malformed (400) and oversized (413) requests are still logged.
  app.use(requestLogger.middleware);

  // Body parsers matching standalone PushCommKey Research configuration.
  app.use(express.json({limit: BODY_LIMIT, verify: captureRawBody}));
  app.use(express.urlencoded({extended: true, limit: BODY_LIMIT, verify: captureRawBody}));
  app.use(express.text({type: 'text/*', limit: BODY_LIMIT, verify: captureRawBody}));
  app.use(express.raw({type: 'application/octet-stream', limit: BODY_LIMIT, verify: captureRawBody}));
  app.use('/iclock', express.text({type: hasNoContentType, limit: BODY_LIMIT, verify: captureRawBody}));

  const dbConnection = createDatabaseConnection({
    path: path.join(PROJECT_ROOT, 'data', 'workbench.sqlite'),
    busyTimeoutMs: 5000,
    walMode: true,
    foreignKeys: true,
  });
  initializeDatabase(dbConnection);
  const eventService = new EventService(new EventRepository(dbConnection), {
    maxRetries: 5,
    retryBaseDelayMs: 1000,
    retryMaxDelayMs: 60000,
    deliveryMaxAttempts: Number.parseInt(process.env.PING_WORKER_MAX_RETRIES || '5', 10) || 5,
    deliveryRetryBaseDelayMs:
      Number.parseInt(process.env.PING_WORKER_RETRY_BASE_DELAY_MS || '1000', 10) || 1000,
    deliveryRetryMaxDelayMs:
      Number.parseInt(process.env.PING_WORKER_RETRY_MAX_DELAY_MS || '60000', 10) || 60000,
  });
  const parserRegistry = new EventParserRegistry([new SyntheticDevEventParser()]);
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

  const pingApiEnabled = process.env.PING_API_ENABLED === 'true';
  const pingMode = (process.env.PING_API_MODE || (NODE_ENV === 'production' ? 'https' : 'mock')).toLowerCase();
  const pingBaseUrl = (process.env.PING_API_BASE_URL || '').trim();
  const pingToken = (process.env.PING_API_TOKEN || '').trim();
  const pingWorkerEnabled = pingApiEnabled && process.env.PING_WORKER_ENABLED === 'true';

  const pingClient = new PingApiClient({
    baseUrl: pingBaseUrl,
    ingestPath: process.env.PING_API_INGEST_PATH || '/api/v1/attendance/events',
    mode: pingMode,
    isProduction: NODE_ENV === 'production',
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

  try {
    eventWorker.start();
    if (pingWorkerEnabled) {
      pingDeliveryWorker.start();
    }
  } catch (error) {
    await eventWorker.stop();
    dbConnection.close();
    throw error;
  }

  // Health endpoint (reports SQLite, workers, and non-secret Ping config status).
  app.get('/health', (_req: Request, res: Response) => {
    const workerStatus = eventWorker.getStatus();
    const deliveryStatus = pingDeliveryWorker.getStatus();
    res.status(200).json({
      status: 'ok',
      service: 'pushcommkey-research',
      phase: 5,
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
      timestamp: new Date().toISOString(),
    });
  });

  // ADMS-compatible endpoints backed by durable SQLite event reception.
  app.use('/iclock', createAdmsRouter({eventService}));

  // Unknown /iclock/* probes return structured JSON 404 for protocol testing.
  app.use('/iclock', (req: Request, res: Response) => {
    res.status(404).json({
      error: 'Not Found',
      message: `No ADMS route matches ${req.method} ${req.originalUrl || req.url}`,
    });
  });

  // Workbench API: fetch in-memory captured request logs.
  app.get('/api/logs', (_req: Request, res: Response) => {
    const logs = requestLogger.getLogs();
    res.status(200).json({
      logs,
      total: logs.length,
      server: {
        standaloneHost: '0.0.0.0',
        standalonePort: 8080,
        previewPort: PORT,
        nodeVersion: process.version,
        bodyLimit: BODY_LIMIT,
      },
    });
  });

  // Workbench API: clear in-memory captured request logs.
  app.delete('/api/logs', (_req: Request, res: Response) => {
    requestLogger.clearLogs();
    res.status(200).json({cleared: true});
  });

  // Workbench API: read allowlisted standalone project files (read-only).
  app.get('/api/project-files', (_req: Request, res: Response) => {
    res.status(200).json({
      files: readStandaloneProjectFiles(),
    });
  });

  // Unknown /api/* routes return JSON 404.
  app.use('/api', (req: Request, res: Response) => {
    res.status(404).json({
      error: 'Not Found',
      message: `No API route matches ${req.method} ${req.originalUrl || req.url}`,
    });
  });

  // Global error handler for malformed JSON, oversized payloads, and unexpected errors.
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
  if (NODE_ENV !== 'production') {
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
    console.log(`PushCommKey Research workbench listening on http://${HOST}:${PORT} [${NODE_ENV}]`);
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down workbench gracefully...`);
    server.close(async () => {
      try {
        await Promise.allSettled([eventWorker.stop(), pingDeliveryWorker.stop()]);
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
  console.error(`Failed to start server: ${message}`);
  process.exit(1);
});
