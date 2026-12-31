'use strict';

const express = require('express');
const { verifyDatabaseIntegrity } = require('../database/backup');
const { getLocalIpAddresses } = require('../service/healthMonitor');
const { WindowsServiceManager } = require('../service/windowsServiceManager');

/**
 * Authenticated service management & diagnostics router mounted at /api/v1/service.
 * Inherits requireAdminAuth from dashboardRoutes.
 */
function createServiceRouter(options = {}) {
  const router = express.Router();
  const {
    healthMonitor = null,
    logger = null,
    serviceManager = null,
    databaseConnection = null,
    config = {},
    getHealthMonitor = null,
    getLogger = null,
    getServiceManager = null,
  } = options;

  const fallbackManager = new WindowsServiceManager({
    serviceName: (config.service && config.service.name) || 'BiometricGateway',
    displayName: (config.service && config.service.displayName) || 'Biometric Gateway Service',
    allowControl: Boolean(config.service && config.service.allowDashboardControl),
  });

  const resolveHealthMonitor = () =>
    (typeof getHealthMonitor === 'function' ? getHealthMonitor() : null) || healthMonitor;
  const resolveLogger = () =>
    (typeof getLogger === 'function' ? getLogger() : null) || logger;
  const resolveManager = () =>
    (typeof getServiceManager === 'function' ? getServiceManager() : null) ||
    serviceManager ||
    fallbackManager;

  router.get('/status', async (_req, res) => {
    try {
      const hm = resolveHealthMonitor();
      const lg = resolveLogger();
      const mgr = resolveManager();
      const [serviceInfo, health] = await Promise.all([
        mgr.getServiceInfo(),
        Promise.resolve(
          hm && typeof hm.getStatus === 'function'
            ? hm.getStatus()
            : {
                checkedAt: new Date().toISOString(),
                status: 'healthy',
                uptimeSeconds: Math.floor(process.uptime()),
                httpServer: {
                  listening: true,
                  host: config.host || null,
                  port: config.port || null,
                  localIps: getLocalIpAddresses(),
                },
                database: { ok: true, status: 'connected', driver: 'sqlite', walMode: true, error: null },
                workers: {
                  eventWorker: { enabled: Boolean(config.worker && config.worker.enabled), running: false, activeCount: 0 },
                  deliveryWorker: { enabled: Boolean(config.pingWorker && config.pingWorker.enabled), running: false, activeCount: 0 },
                },
                devices: { total: 0, enabled: 0, seenPreviously: 0, unknown: 0, lastCommunicationAt: null },
                queue: {
                  pendingProcessing: 0,
                  processingFailed: 0,
                  pendingDelivery: 0,
                  deliveryFailed: 0,
                  delivered: 0,
                  lastSuccessfulSyncAt: null,
                },
                resources: {
                  memoryRssBytes: process.memoryUsage().rss,
                  memoryHeapUsedBytes: process.memoryUsage().heapUsed,
                  cpuPercent: null,
                  disk: { supported: false, status: 'unknown', totalBytes: null, freeBytes: null, availableBytes: null, usedPercent: null, minFreeBytes: null },
                },
                warnings: [],
                recovered: [],
              }
        ),
      ]);

      return res.status(200).json({
        service: serviceInfo,
        health,
        ping: {
          enabled: Boolean(config.ping && config.ping.enabled),
          mode: config.ping ? config.ping.mode : 'mock',
          configured: Boolean(config.ping && config.ping.baseUrl),
          httpsRequired: Boolean(config.isProduction),
        },
        logging: {
          persistentFileLogging: Boolean(lg && lg.activeFilePath),
          retentionDays: lg ? lg.retentionDays : (config.logging && config.logging.retentionDays) || 30,
          maxFiles: lg ? lg.maxFiles : (config.logging && config.logging.maxFiles) || 14,
          logFiles: lg && typeof lg.listLogFiles === 'function' ? lg.listLogFiles() : [],
        },
      });
    } catch (error) {
      return res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
  });

  router.get('/logs', (req, res) => {
    try {
      const lg = resolveLogger();
      const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit || 100), 10) || 100, 1), 500);
      const level = typeof req.query.level === 'string' ? req.query.level.trim().toLowerCase() : undefined;
      const component =
        typeof req.query.component === 'string' ? req.query.component.trim().toLowerCase() : undefined;

      const items =
        lg && typeof lg.readRecentLogs === 'function'
          ? lg.readRecentLogs({ limit, level, component })
          : [];

      return res.status(200).json({
        persistent: Boolean(lg && lg.activeFilePath),
        items,
        files: lg && typeof lg.listLogFiles === 'function' ? lg.listLogFiles() : [],
      });
    } catch (error) {
      return res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
  });

  router.post('/diagnostics', async (_req, res) => {
    try {
      const hm = resolveHealthMonitor();
      const lg = resolveLogger();
      const checks = [];
      const dbIntegrity = databaseConnection
        ? verifyDatabaseIntegrity(databaseConnection)
        : { ok: false, message: 'Database connection unavailable.' };

      checks.push({
        name: 'SQLite Integrity',
        status: dbIntegrity.ok ? 'PASS' : 'FAIL',
        detail: dbIntegrity.ok ? 'PRAGMA integrity_check returned ok.' : dbIntegrity.message,
      });

      const health =
        hm && typeof hm.runCheck === 'function'
          ? hm.runCheck({ autoRecover: false })
          : null;

      if (health) {
        checks.push({
          name: 'Disk Space',
          status:
            health.resources.disk.status === 'critical'
              ? 'FAIL'
              : health.resources.disk.status === 'warning'
                ? 'WARN'
                : 'PASS',
          detail: health.resources.disk.supported
            ? `${Math.round((health.resources.disk.availableBytes || 0) / (1024 * 1024))} MB free (${health.resources.disk.usedPercent}% used)`
            : 'Disk stats unavailable on this filesystem.',
        });

        checks.push({
          name: 'Event Processing Worker',
          status:
            !health.workers.eventWorker.enabled || health.workers.eventWorker.running ? 'PASS' : 'FAIL',
          detail: health.workers.eventWorker.enabled
            ? health.workers.eventWorker.running
              ? 'Running normally.'
              : 'Worker is enabled but stopped.'
            : 'Disabled by configuration.',
        });

        checks.push({
          name: 'Ping Delivery Worker',
          status:
            !health.workers.deliveryWorker.enabled || health.workers.deliveryWorker.running
              ? 'PASS'
              : 'WARN',
          detail: health.workers.deliveryWorker.enabled
            ? health.workers.deliveryWorker.running
              ? 'Running normally.'
              : 'Worker is enabled but stopped.'
            : 'Disabled or Ping not configured.',
        });

        const ips = health.httpServer.localIps.map((i) => `${i.interface}: ${i.address}`);
        checks.push({
          name: 'Local Network Addresses',
          status: ips.length > 0 ? 'PASS' : 'WARN',
          detail: ips.length > 0 ? ips.join(', ') : 'No non-loopback IPv4 interfaces detected.',
        });
      }

      const pingConfigured = Boolean(config.ping && config.ping.baseUrl);
      const pingIsHttps = pingConfigured && String(config.ping.baseUrl).startsWith('https://');
      checks.push({
        name: 'Ping Outbound Transport',
        status: !pingConfigured
          ? 'WARN'
          : config.isProduction && !pingIsHttps
            ? 'FAIL'
            : 'PASS',
        detail: !pingConfigured
          ? 'No external Ping API URL configured (events queue safely in SQLite).'
          : pingIsHttps
            ? 'Configured for outbound HTTPS.'
            : `Configured in ${config.ping.mode || 'mock'} mode (non-HTTPS).`,
      });

      checks.push({
        name: 'eSSL K30 Pro Hardware Protocol',
        status: 'WARN',
        detail:
          'Physical eSSL K30 Pro protocol and port compatibility must be verified on-site before enabling live hardware ingestion.',
      });

      const overall = checks.some((c) => c.status === 'FAIL')
        ? 'FAIL'
        : checks.some((c) => c.status === 'WARN')
          ? 'WARN'
          : 'PASS';

      if (lg && typeof lg.info === 'function') {
        lg.info('diagnostics', 'On-demand service diagnostics completed.', { overall });
      }

      return res.status(200).json({
        checkedAt: new Date().toISOString(),
        overall,
        checks,
      });
    } catch (error) {
      return res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
  });

  router.post('/control', async (req, res) => {
    try {
      const lg = resolveLogger();
      const mgr = resolveManager();
      const action = req.body && req.body.action;
      if (lg && typeof lg.info === 'function') {
        lg.info('service-control', 'Service control action requested.', { action });
      }
      const updated = await mgr.controlService(action);
      return res.status(200).json({ service: updated });
    } catch (error) {
      const status = error.statusCode || 500;
      return res.status(status).json({
        error: error.code || 'SERVICE_CONTROL_ERROR',
        message: error.message,
      });
    }
  });

  return router;
}

module.exports = {
  createServiceRouter,
};
