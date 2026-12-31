'use strict';

const os = require('os');
const path = require('path');
const { checkDatabaseHealth } = require('../database/initialize');
const { checkDiskSpace } = require('./diskMonitor');

const DEFAULT_CHECK_INTERVAL_MS = 30000;
const DEFAULT_MAX_WORKER_RESTARTS = 5;
const DEFAULT_RESTART_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

/**
 * Enumerate non-internal IPv4 local network addresses for client LAN configuration.
 */
function getLocalIpAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (entry && entry.family === 'IPv4' && !entry.internal) {
        addresses.push({ interface: name, address: entry.address });
      }
    }
  }
  return addresses;
}

/**
 * Service health monitor & bounded worker watchdog.
 *
 * Monitors:
 * - HTTP server state
 * - SQLite availability
 * - Event processing worker & Ping delivery worker
 * - Device connectivity summary
 * - Memory usage, CPU load, and disk space
 * - Pending / failed attendance event counts & last successful Ping sync
 *
 * Automatically restarts recoverable stopped internal workers up to a bounded
 * budget per sliding window so uncontrolled restart loops cannot occur.
 */
class HealthMonitor {
  constructor(options = {}) {
    this.databaseConnection = options.databaseConnection || null;
    this.eventWorker = options.eventWorker || null;
    this.pingDeliveryWorker = options.pingDeliveryWorker || null;
    this.deviceRegistrationService = options.deviceRegistrationService || null;
    this.eventRepository = options.eventRepository || null;
    this.logger = options.logger || null;
    this.config = options.config || {};
    this.dataDir = options.dataDir || null;
    this.checkIntervalMs =
      Number.isInteger(options.checkIntervalMs) && options.checkIntervalMs >= 100
        ? options.checkIntervalMs
        : DEFAULT_CHECK_INTERVAL_MS;
    this.maxWorkerRestarts =
      Number.isInteger(options.maxWorkerRestarts) && options.maxWorkerRestarts >= 0
        ? options.maxWorkerRestarts
        : DEFAULT_MAX_WORKER_RESTARTS;
    this.restartWindowMs =
      Number.isInteger(options.restartWindowMs) && options.restartWindowMs >= 1000
        ? options.restartWindowMs
        : DEFAULT_RESTART_WINDOW_MS;
    this.minFreeDiskBytes = options.minFreeDiskBytes;
    this.now = typeof options.now === 'function' ? options.now : () => new Date();

    this.startedAt = this.now().toISOString();
    this.httpListening = false;
    this.timer = null;
    this.running = false;
    this.lastSnapshot = null;
    this.lastCheckAt = null;
    this.workerRestarts = {
      eventWorker: [],
      deliveryWorker: [],
    };
    this.prevCpuUsage = process.cpuUsage();
    this.prevCpuTimeMs = Date.now();
  }

  setHttpListening(listening) {
    this.httpListening = Boolean(listening);
  }

  log(level, message, meta) {
    if (this.logger && typeof this.logger[level] === 'function') {
      this.logger[level]('health', message, meta);
    }
  }

  recordWorkerRestart(key) {
    const nowMs = this.now().getTime();
    const list = this.workerRestarts[key].filter((ts) => nowMs - ts < this.restartWindowMs);
    if (list.length >= this.maxWorkerRestarts) {
      this.workerRestarts[key] = list;
      return false;
    }
    list.push(nowMs);
    this.workerRestarts[key] = list;
    return true;
  }

  tryRecoverWorker(key, worker, shouldBeRunning) {
    if (!worker || !shouldBeRunning || typeof worker.getStatus !== 'function') {
      return false;
    }
    const status = worker.getStatus();
    if (!status.enabled || status.running) {
      return false;
    }

    if (!this.recordWorkerRestart(key)) {
      this.log('error', `Watchdog restart limit reached for ${key}; leaving stopped to avoid restart loop.`, {
        maxWorkerRestarts: this.maxWorkerRestarts,
        windowMs: this.restartWindowMs,
      });
      return false;
    }

    try {
      worker.start();
      this.log('warn', `Watchdog restarted stopped worker: ${key}.`);
      return true;
    } catch (error) {
      this.log('error', `Watchdog failed to restart ${key}: ${error.message}`);
      return false;
    }
  }

  collectQueueMetrics() {
    if (!this.databaseConnection || !this.databaseConnection.isOpen()) {
      return {
        pendingProcessing: null,
        processingFailed: null,
        pendingDelivery: null,
        deliveryFailed: null,
        delivered: null,
        lastSuccessfulSyncAt: null,
      };
    }

    try {
      const db = this.databaseConnection.getInstance();
      const counts = db
        .prepare(
          `SELECT
             SUM(CASE WHEN status IN ('RECEIVED', 'PENDING_PROCESSING', 'PROCESSING') THEN 1 ELSE 0 END) AS pendingProcessing,
             SUM(CASE WHEN status = 'PROCESSING_FAILED' THEN 1 ELSE 0 END) AS processingFailed,
             SUM(CASE WHEN delivery_status IN ('PENDING_DELIVERY', 'DELIVERING') THEN 1 ELSE 0 END) AS pendingDelivery,
             SUM(CASE WHEN delivery_status = 'DELIVERY_FAILED' THEN 1 ELSE 0 END) AS deliveryFailed,
             SUM(CASE WHEN delivery_status = 'DELIVERED' THEN 1 ELSE 0 END) AS delivered,
             MAX(delivered_at) AS lastSuccessfulSyncAt
           FROM adms_events`
        )
        .get();

      return {
        pendingProcessing: Number(counts?.pendingProcessing || 0),
        processingFailed: Number(counts?.processingFailed || 0),
        pendingDelivery: Number(counts?.pendingDelivery || 0),
        deliveryFailed: Number(counts?.deliveryFailed || 0),
        delivered: Number(counts?.delivered || 0),
        lastSuccessfulSyncAt: counts?.lastSuccessfulSyncAt || null,
      };
    } catch {
      return {
        pendingProcessing: null,
        processingFailed: null,
        pendingDelivery: null,
        deliveryFailed: null,
        delivered: null,
        lastSuccessfulSyncAt: null,
      };
    }
  }

  collectDeviceSummary() {
    if (!this.deviceRegistrationService) {
      return { total: 0, enabled: 0, seenPreviously: 0, unknown: 0, lastCommunicationAt: null };
    }
    try {
      const devices = this.deviceRegistrationService.listDevices();
      let enabled = 0;
      let seenPreviously = 0;
      let lastCommunicationAt = null;
      for (const d of devices) {
        if (d.registrationStatus === 'ENABLED') enabled += 1;
        if (d.lastCommunicationAt) {
          seenPreviously += 1;
          if (!lastCommunicationAt || d.lastCommunicationAt > lastCommunicationAt) {
            lastCommunicationAt = d.lastCommunicationAt;
          }
        }
      }
      return {
        total: devices.length,
        enabled,
        seenPreviously,
        unknown: Math.max(0, devices.length - seenPreviously),
        lastCommunicationAt,
      };
    } catch {
      return { total: 0, enabled: 0, seenPreviously: 0, unknown: 0, lastCommunicationAt: null };
    }
  }

  measureCpuPercent() {
    const nowMs = Date.now();
    const elapsedMs = Math.max(1, nowMs - this.prevCpuTimeMs);
    const delta = process.cpuUsage(this.prevCpuUsage);
    this.prevCpuUsage = process.cpuUsage();
    this.prevCpuTimeMs = nowMs;
    const cpuMs = (delta.user + delta.system) / 1000;
    const cores = Math.max(1, os.cpus().length);
    return Math.min(100, Math.round((cpuMs / (elapsedMs * cores)) * 1000) / 10);
  }

  runCheck(options = {}) {
    const autoRecover = options.autoRecover !== false;
    const eventWorkerShouldRun = Boolean(this.config.worker && this.config.worker.enabled);
    const deliveryWorkerShouldRun = Boolean(
      this.config.ping &&
        this.config.ping.enabled &&
        this.config.pingWorker &&
        this.config.pingWorker.enabled
    );

    const dbHealth = this.databaseConnection
      ? checkDatabaseHealth(this.databaseConnection)
      : { ok: false, error: 'Not initialized' };

    const recovered = [];
    if (autoRecover && dbHealth.ok && this.running) {
      if (this.tryRecoverWorker('eventWorker', this.eventWorker, eventWorkerShouldRun)) {
        recovered.push('eventWorker');
      }
      if (this.tryRecoverWorker('deliveryWorker', this.pingDeliveryWorker, deliveryWorkerShouldRun)) {
        recovered.push('deliveryWorker');
      }
    }

    const eventWorkerStatus =
      this.eventWorker && typeof this.eventWorker.getStatus === 'function'
        ? this.eventWorker.getStatus()
        : { enabled: false, running: false, activeCount: 0 };
    const deliveryWorkerStatus =
      this.pingDeliveryWorker && typeof this.pingDeliveryWorker.getStatus === 'function'
        ? this.pingDeliveryWorker.getStatus()
        : { enabled: false, running: false, activeCount: 0 };

    const diskTarget =
      this.dataDir ||
      (this.config.database && this.config.database.path && this.config.database.path !== ':memory:'
        ? path.dirname(this.config.database.path)
        : null);
    const disk = checkDiskSpace(diskTarget, {
      minFreeBytes: this.minFreeDiskBytes,
    });

    const mem = process.memoryUsage();
    const queue = this.collectQueueMetrics();
    const devices = this.collectDeviceSummary();
    const warnings = [];

    if (!dbHealth.ok) warnings.push('SQLite database health check failed.');
    if (eventWorkerShouldRun && !eventWorkerStatus.running) {
      warnings.push('Event processing worker is stopped.');
    }
    if (deliveryWorkerShouldRun && !deliveryWorkerStatus.running) {
      warnings.push('Ping delivery worker is stopped.');
    }
    if (disk.status === 'critical') {
      warnings.push('Available disk space is below the critical threshold.');
    } else if (disk.status === 'warning') {
      warnings.push('Available disk space is running low.');
    }
    if (queue.deliveryFailed && queue.deliveryFailed > 0) {
      warnings.push(`${queue.deliveryFailed} event(s) failed cloud delivery.`);
    }

    const healthy =
      dbHealth.ok &&
      disk.status !== 'critical' &&
      (!eventWorkerShouldRun || eventWorkerStatus.running) &&
      (!deliveryWorkerShouldRun || deliveryWorkerStatus.running);

    const snapshot = {
      checkedAt: this.now().toISOString(),
      status: healthy ? 'healthy' : 'degraded',
      uptimeSeconds: Math.floor(process.uptime()),
      startedAt: this.startedAt,
      httpServer: {
        listening: this.httpListening,
        host: this.config.host || null,
        port: this.config.port || null,
        localIps: getLocalIpAddresses(),
      },
      database: {
        ok: dbHealth.ok,
        status: dbHealth.ok ? 'connected' : 'unavailable',
        driver: 'sqlite',
        walMode: Boolean(dbHealth.pragmas && dbHealth.pragmas.journalMode === 'wal'),
        error: dbHealth.ok ? null : dbHealth.error || 'Database unavailable',
      },
      workers: {
        eventWorker: {
          ...eventWorkerStatus,
          restartsInWindow: this.workerRestarts.eventWorker.length,
        },
        deliveryWorker: {
          ...deliveryWorkerStatus,
          restartsInWindow: this.workerRestarts.deliveryWorker.length,
        },
      },
      devices,
      queue,
      resources: {
        memoryRssBytes: mem.rss,
        memoryHeapUsedBytes: mem.heapUsed,
        cpuPercent: this.measureCpuPercent(),
        disk,
      },
      warnings,
      recovered,
    };

    this.lastSnapshot = snapshot;
    this.lastCheckAt = snapshot.checkedAt;
    return snapshot;
  }

  start() {
    if (this.running) {
      return true;
    }
    this.running = true;
    this.runCheck({ autoRecover: false });
    this.timer = setInterval(() => {
      try {
        this.runCheck({ autoRecover: true });
      } catch (error) {
        this.log('error', `Health check cycle failed: ${error.message}`);
      }
    }, this.checkIntervalMs);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
    this.log('info', 'Health monitor started.', { checkIntervalMs: this.checkIntervalMs });
    return true;
  }

  stop() {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.log('info', 'Health monitor stopped.');
  }

  getStatus() {
    if (!this.lastSnapshot) {
      return this.runCheck({ autoRecover: false });
    }
    return this.lastSnapshot;
  }
}

module.exports = {
  HealthMonitor,
  getLocalIpAddresses,
};
