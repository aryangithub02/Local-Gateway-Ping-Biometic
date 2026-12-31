'use strict';

const fs = require('fs');
const path = require('path');
const baseConfig = require('../config/config');
const { createApp } = require('../server');
const { verifyDatabaseIntegrity, startBackupScheduler } = require('../database/backup');
const { InstanceLock } = require('./instanceLock');
const { RotatingLogger } = require('./rotatingLogger');
const { HealthMonitor } = require('./healthMonitor');
const { WindowsServiceManager } = require('./windowsServiceManager');

function resolveDefaultDataDir(appConfig) {
  if (appConfig.service && appConfig.service.dataDir) {
    return path.resolve(appConfig.service.dataDir);
  }
  if (appConfig.database && appConfig.database.path && appConfig.database.path !== ':memory:') {
    return path.dirname(path.resolve(appConfig.database.path));
  }
  return path.resolve(__dirname, '../../data');
}

function resolveDefaultLogDir(appConfig) {
  if (appConfig.service && appConfig.service.logDir) {
    return path.resolve(appConfig.service.logDir);
  }
  return path.resolve(__dirname, '../../logs');
}

/**
 * Autonomous production Windows Background Service runner.
 *
 * Startup sequence:
 * 1. Load & validate production configuration
 * 2. Acquire exclusive instance lock (prevents duplicate processes & workers)
 * 3. Initialize persistent rotating redacted logger
 * 4. Initialize SQLite & run pending migrations
 * 5. Verify SQLite database integrity
 * 6. Initialize authentication, device registry, protocol adapters & HTTP app
 * 7. Start HTTP server
 * 8. Start event processing worker
 * 9. Start cloud delivery worker (when configured)
 * 10. Start health monitor & scheduled backup runner
 * 11. Report readiness
 *
 * Graceful shutdown drains in-flight work within shutdownTimeoutMs, preserves pending
 * events, closes HTTP and SQLite cleanly, releases the lock, and exits 0.
 */
async function startGatewayService(options = {}) {
  const appConfig = options.config || baseConfig;
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : resolveDefaultDataDir(appConfig);
  const logDir = options.logDir ? path.resolve(options.logDir) : resolveDefaultLogDir(appConfig);
  const backupDir = options.backupDir ? path.resolve(options.backupDir) : path.join(dataDir, 'backups');
  const lockFilePath =
    options.lockFilePath || path.join(dataDir, `${(appConfig.service && appConfig.service.name) || 'BiometricGateway'}.lock`);
  const shutdownTimeoutMs =
    Number.isInteger(options.shutdownTimeoutMs) && options.shutdownTimeoutMs >= 1000
      ? options.shutdownTimeoutMs
      : (appConfig.service && appConfig.service.shutdownTimeoutMs) || 15000;

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });

  const logger =
    options.logger ||
    new RotatingLogger({
      logDir,
      fileName: 'gateway.log',
      maxFileSizeBytes: (appConfig.logging && appConfig.logging.maxFileSizeBytes) || 10 * 1024 * 1024,
      maxFiles: (appConfig.logging && appConfig.logging.maxFiles) || 14,
      retentionDays: (appConfig.logging && appConfig.logging.retentionDays) || 30,
      mirrorToConsole: options.mirrorToConsole !== false,
    });

  // Step 1: Prevent duplicate service instances before opening SQLite or binding ports.
  const instanceLock = new InstanceLock(lockFilePath, {
    serviceName: (appConfig.service && appConfig.service.name) || 'BiometricGateway',
  });
  instanceLock.acquire();

  let app = null;
  let server = null;
  let healthMonitor = null;
  let backupScheduler = null;
  let shuttingDown = false;

  const releaseAllOnFailure = async () => {
    try {
      if (backupScheduler) backupScheduler.stop();
      if (healthMonitor) healthMonitor.stop();
      if (app && app.locals) {
        await Promise.allSettled([
          app.locals.eventWorker && app.locals.eventWorker.stop ? app.locals.eventWorker.stop() : null,
          app.locals.pingDeliveryWorker && app.locals.pingDeliveryWorker.stop
            ? app.locals.pingDeliveryWorker.stop()
            : null,
          app.locals.deviceManager && app.locals.deviceManager.shutdown
            ? app.locals.deviceManager.shutdown()
            : null,
        ]);
        if (app.locals.databaseConnection) {
          app.locals.databaseConnection.close();
        }
      }
    } finally {
      instanceLock.release();
    }
  };

  try {
    logger.info('service', 'Starting Biometric Gateway service...', {
      environment: appConfig.nodeEnv,
      host: appConfig.host,
      port: appConfig.port,
      pid: process.pid,
    });

    // Step 2: Build app (initializes SQLite, migrations, auth, device registry, adapters).
    const serviceManager =
      options.serviceManager ||
      new WindowsServiceManager({
        serviceName: (appConfig.service && appConfig.service.name) || 'BiometricGateway',
        displayName: (appConfig.service && appConfig.service.displayName) || 'Biometric Gateway Service',
        allowControl: Boolean(appConfig.service && appConfig.service.allowDashboardControl),
      });

    app = createApp({
      config: appConfig,
      backupDir,
      logger,
      serviceManager,
      onWorkerLog: (entry) => logger.info('event-worker', entry.result || entry.stage, entry),
      onDeliveryLog: (entry) => logger.info('ping-worker', entry.outcome || entry.stage, entry),
      onAuthEvent: (entry) => logger.info('auth', entry.outcome || 'auth-event', entry),
    });

    // Step 3: Verify SQLite integrity before accepting requests or starting workers.
    const integrity = verifyDatabaseIntegrity(app.locals.databaseConnection);
    if (!integrity.ok) {
      throw new Error(`SQLite integrity check failed on startup: ${integrity.message}`);
    }
    logger.info('database', 'SQLite database initialized and integrity verified.', {
      integrity: integrity.message,
    });

    // Step 4: Initialize health monitor before server listens.
    healthMonitor = new HealthMonitor({
      databaseConnection: app.locals.databaseConnection,
      eventWorker: app.locals.eventWorker,
      pingDeliveryWorker: app.locals.pingDeliveryWorker,
      deviceRegistrationService: app.locals.deviceRegistrationService,
      eventRepository: app.locals.eventRepository,
      logger,
      config: appConfig,
      dataDir,
      checkIntervalMs: (appConfig.service && appConfig.service.healthCheckIntervalMs) || 30000,
    });
    app.locals.healthMonitor = healthMonitor;
    app.locals.logger = logger;
    app.locals.serviceManager = serviceManager;

    // Step 5: Start HTTP server and handle port conflicts explicitly.
    await new Promise((resolve, reject) => {
      server = app.listen(appConfig.port, appConfig.host, () => {
        healthMonitor.setHttpListening(true);
        resolve();
      });
      server.once('error', (err) => {
        if (err && err.code === 'EADDRINUSE') {
          reject(new Error(`Port ${appConfig.port} on ${appConfig.host} is already in use.`));
          return;
        }
        reject(err);
      });
    });

    logger.info('http', 'Gateway HTTP server listening.', {
      host: appConfig.host,
      port: appConfig.port,
    });

    // Step 6: Start background workers.
    const worker = app.locals.eventWorker;
    const deliveryWorker = app.locals.pingDeliveryWorker;
    if (appConfig.worker && appConfig.worker.enabled && worker) {
      worker.start();
    }
    if (
      appConfig.ping &&
      appConfig.ping.enabled &&
      appConfig.pingWorker &&
      appConfig.pingWorker.enabled &&
      deliveryWorker
    ) {
      deliveryWorker.start();
    }

    // Step 7: Start health monitor & daily backup scheduler (when enabled).
    healthMonitor.start();
    if (options.enableBackupScheduler !== false && appConfig.backup && appConfig.backup.enabled !== false) {
      backupScheduler = startBackupScheduler(app.locals.databaseConnection, backupDir, {
        intervalMs: (appConfig.backup && appConfig.backup.intervalMs) || 24 * 60 * 60 * 1000,
        retentionDays: (appConfig.backup && appConfig.backup.retentionDays) || 30,
        maxBackups: (appConfig.backup && appConfig.backup.maxBackups) || 30,
        logger,
      });
    }

    logger.info('service', 'Biometric Gateway service is ready.', {
      authEnabled: Boolean(appConfig.auth && appConfig.auth.enabled),
      workerEnabled: Boolean(appConfig.worker && appConfig.worker.enabled),
      pingEnabled: Boolean(appConfig.ping && appConfig.ping.enabled),
      pingWorkerEnabled: Boolean(appConfig.pingWorker && appConfig.pingWorker.enabled),
    });

    const shutdown = async (signal = 'SIGTERM') => {
      if (shuttingDown) {
        return;
      }
      shuttingDown = true;
      logger.info('service', `Received ${signal}; initiating graceful shutdown...`);

      const forceTimer = setTimeout(() => {
        logger.error('service', `Graceful shutdown exceeded ${shutdownTimeoutMs}ms timeout.`);
        instanceLock.release();
        if (options.exitOnShutdown !== false) {
          process.exit(1);
        }
      }, shutdownTimeoutMs);
      if (typeof forceTimer.unref === 'function') {
        forceTimer.unref();
      }

      try {
        healthMonitor.setHttpListening(false);
        if (backupScheduler) backupScheduler.stop();
        healthMonitor.stop();

        if (server) {
          await new Promise((resolve) => server.close(() => resolve()));
        }

        await Promise.allSettled([
          worker && typeof worker.stop === 'function' ? worker.stop() : null,
          deliveryWorker && typeof deliveryWorker.stop === 'function' ? deliveryWorker.stop() : null,
          app.locals.deviceManager && typeof app.locals.deviceManager.shutdown === 'function'
            ? app.locals.deviceManager.shutdown()
            : null,
        ]);

        if (app.locals.databaseConnection) {
          app.locals.databaseConnection.close();
        }
        clearTimeout(forceTimer);
        logger.info('service', 'Graceful shutdown complete.');
        instanceLock.release();
        if (options.exitOnShutdown !== false) {
          process.exit(0);
        }
      } catch (error) {
        clearTimeout(forceTimer);
        logger.error('service', `Error during graceful shutdown: ${error.message}`);
        instanceLock.release();
        if (options.exitOnShutdown !== false) {
          process.exit(1);
        }
        throw error;
      }
    };

    if (options.registerSignalHandlers !== false) {
      process.on('SIGINT', () => void shutdown('SIGINT'));
      process.on('SIGTERM', () => void shutdown('SIGTERM'));
      process.on('SIGBREAK', () => void shutdown('SIGBREAK'));
    }

    return {
      app,
      server,
      logger,
      healthMonitor,
      backupScheduler,
      instanceLock,
      shutdown,
    };
  } catch (error) {
    logger.error('service', `Service startup failed: ${error.message}`);
    await releaseAllOnFailure();
    throw error;
  }
}

if (require.main === module) {
  startGatewayService().catch((error) => {
    console.error(`[SERVICE] Fatal startup error: ${error.message}`);
    process.exit(1);
  });
}

module.exports = {
  startGatewayService,
};
