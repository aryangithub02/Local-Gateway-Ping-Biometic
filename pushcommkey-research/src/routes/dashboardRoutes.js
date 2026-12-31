'use strict';

const crypto = require('crypto');
const express = require('express');
const { DEVICE_STATUSES } = require('../devices/schemas/deviceConfiguration');
const { createServiceRouter } = require('./serviceRoutes');

/**
 * Operational dashboard REST & Server-Sent Events (SSE) API router mounted at /api/v1.
 *
 * Security invariants:
 * - Constant-time Bearer token check when DIAGNOSTICS_API_TOKEN is configured.
 * - Fails closed (403) in production if no admin/diagnostics token is configured.
 * - Never returns plaintext PushCommKey, API tokens, credential hashes, or raw authConfigRef.
 */
function createDashboardRouter(options = {}) {
  const router = express.Router();
  const {
    operationsService,
    deviceRegistrationService,
    eventService,
    eventRepository,
    liveEventBus,
    config = {},
    databaseConnection = null,
    healthMonitor = null,
    logger = null,
    serviceManager = null,
    getHealthMonitor = null,
    getLogger = null,
    getServiceManager = null,
  } = options;

  if (!operationsService) {
    throw new Error('createDashboardRouter requires operationsService.');
  }

  const requireAdminAuth = (req, res, next) => {
    const configuredToken =
      config.diagnostics && typeof config.diagnostics.token === 'string'
        ? config.diagnostics.token.trim()
        : '';

    if (!configuredToken) {
      if (config.isProduction) {
        return res.status(403).json({
          error: 'Forbidden',
          code: 'ADMIN_AUTH_UNCONFIGURED',
          message: 'Dashboard API requires DIAGNOSTICS_API_TOKEN in production.',
        });
      }
      return next();
    }

    const authHeader = req.headers.authorization;
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'Unauthorized',
        code: 'ADMIN_AUTH_REQUIRED',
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
        code: 'ADMIN_INVALID_TOKEN',
        message: 'Invalid authorization token.',
      });
    }

    return next();
  };

  router.use(requireAdminAuth);

  // Overview metrics & recent activity from actual SQLite records.
  router.get('/overview', (_req, res) => {
    try {
      return res.status(200).json(operationsService.getOverview());
    } catch (error) {
      return res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
  });

  // Device management routes.
  router.get('/devices', (req, res) => {
    try {
      return res.status(200).json({
        items: operationsService.listDevicesWithDiagnostics({ origin: req.query.origin }),
      });
    } catch (error) {
      return res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
  });

  router.post('/devices', (req, res) => {
    try {
      const created = deviceRegistrationService.registerDevice(req.body || {});
      operationsService.emit('device', { action: 'registered', deviceId: created.deviceId });
      return res.status(201).json({
        device: operationsService
          .listDevicesWithDiagnostics()
          .find((item) => item.deviceId === created.deviceId),
      });
    } catch (error) {
      const msg = String(error.message || '');
      const status = msg.includes('already registered') || msg.includes('conflict') ? 409 : 400;
      return res.status(status).json({ error: status === 409 ? 'Conflict' : 'Bad Request', message: msg });
    }
  });

  router.patch('/devices/:deviceId', (req, res) => {
    try {
      const body = req.body || {};
      let updated;
      if (
        Object.keys(body).length === 1 &&
        body.registrationStatus &&
        Object.values(DEVICE_STATUSES).includes(String(body.registrationStatus).toUpperCase())
      ) {
        updated = deviceRegistrationService.setDeviceStatus(
          req.params.deviceId,
          body.registrationStatus
        );
      } else {
        updated = deviceRegistrationService.updateDevice(req.params.deviceId, body);
      }
      operationsService.emit('device', { action: 'updated', deviceId: updated.deviceId });
      return res.status(200).json({
        device: operationsService
          .listDevicesWithDiagnostics()
          .find((item) => item.deviceId === updated.deviceId),
      });
    } catch (error) {
      const msg = String(error.message || '');
      const status = msg.includes('not found') ? 404 : 400;
      return res.status(status).json({ error: status === 404 ? 'Not Found' : 'Bad Request', message: msg });
    }
  });

  router.get('/devices/:deviceId/status', (req, res) => {
    const status = operationsService.deviceManager.getDeviceStatus(req.params.deviceId);
    if (!status) {
      return res.status(404).json({
        error: 'Not Found',
        code: 'DEVICE_NOT_FOUND',
        message: 'Requested device is not registered.',
      });
    }
    return res.status(200).json(status);
  });

  // Attendance events inspection, retry & export.
  router.get('/events', (req, res) => {
    try {
      return res.status(200).json(operationsService.listEvents(req.query));
    } catch (error) {
      return res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
  });

  router.get('/events/export', (req, res) => {
    try {
      const csv = operationsService.exportEventsCsv(req.query);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="attendance-events.csv"');
      return res.status(200).send(csv);
    } catch (error) {
      return res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
  });

  router.get('/events/:eventId', (req, res) => {
    try {
      const detail = operationsService.getEventDetails(req.params.eventId);
      if (!detail) {
        return res.status(404).json({ error: 'Not Found', message: 'Event not found.' });
      }
      return res.status(200).json({ event: detail });
    } catch (error) {
      return res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
  });

  router.post('/events/:eventId/retry-processing', (req, res) => {
    try {
      const updated = eventService.retryFailedEvent(req.params.eventId, { nextRetryAt: null });
      operationsService.emit('event', {
        action: 'retry-processing',
        eventId: updated.id,
        status: updated.status,
      });
      return res.status(200).json({ event: updated });
    } catch (error) {
      const msg = String(error.message || '');
      const status = msg.includes('not found') ? 404 : 409;
      return res.status(status).json({ error: status === 404 ? 'Not Found' : 'Conflict', message: msg });
    }
  });

  router.post('/events/:eventId/retry-delivery', (req, res) => {
    try {
      const updated = eventRepository.requeueDelivery(req.params.eventId, null);
      operationsService.emit('event', {
        action: 'retry-delivery',
        eventId: updated.id,
        deliveryStatus: updated.deliveryStatus,
      });
      return res.status(200).json({ event: updated });
    } catch (error) {
      const msg = String(error.message || '');
      const status = msg.includes('not found') ? 404 : 409;
      return res.status(status).json({ error: status === 404 ? 'Not Found' : 'Conflict', message: msg });
    }
  });

  // Live communication logs & export.
  router.get('/communications', (req, res) => {
    try {
      return res.status(200).json(operationsService.listCommunicationLogs(req.query));
    } catch (error) {
      return res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
  });

  router.get('/communications/export', (req, res) => {
    try {
      const csv = operationsService.exportLogsCsv(req.query);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="communication-logs.csv"');
      return res.status(200).send(csv);
    } catch (error) {
      return res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
  });

  // Device command capabilities & controlled submission.
  router.get('/devices/:deviceId/commands/capabilities', (req, res) => {
    const caps = operationsService.getCommandCapabilitiesForDevice(req.params.deviceId);
    if (!caps) {
      return res.status(404).json({ error: 'Not Found', message: 'Device not found.' });
    }
    return res.status(200).json(caps);
  });

  router.get('/commands', (req, res) => {
    try {
      return res.status(200).json({
        items: operationsService.listCommands(req.query),
      });
    } catch (error) {
      return res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
  });

  router.post('/commands', (req, res) => {
    try {
      const result = operationsService.submitCommand(req.body || {});
      const statusCode = result.executed ? 202 : 422;
      return res.status(statusCode).json(result);
    } catch (error) {
      const status = error.statusCode || 400;
      return res.status(status).json({
        error: error.code || 'Bad Request',
        message: error.message,
      });
    }
  });

  // Gateway settings (non-secret operational settings only).
  router.get('/settings', (_req, res) => {
    try {
      return res.status(200).json(operationsService.getGatewaySettings());
    } catch (error) {
      return res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
  });

  router.patch('/settings', (req, res) => {
    try {
      const updated = operationsService.updateGatewaySettings(req.body || {});
      return res.status(200).json(updated);
    } catch (error) {
      return res.status(400).json({ error: 'Bad Request', message: error.message });
    }
  });

  // Database integrity & WAL-safe backups.
  router.get('/backups', (_req, res) => {
    try {
      return res.status(200).json(operationsService.getBackupsStatus());
    } catch (error) {
      return res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
  });

  router.post('/backups', (_req, res) => {
    try {
      const backup = operationsService.runBackup();
      return res.status(201).json({ backup });
    } catch (error) {
      return res.status(500).json({ error: 'Backup Failed', message: error.message });
    }
  });

  // Safe Data Explorer routes (allowlisted tables & non-secret columns only).
  router.get('/data/tables', (_req, res) => {
    try {
      return res.status(200).json({ items: operationsService.listDataTables() });
    } catch (error) {
      return res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
  });

  router.get('/data/tables/:tableName', (req, res) => {
    try {
      return res.status(200).json(operationsService.getDataTableRows(req.params.tableName, req.query));
    } catch (error) {
      const status = error.statusCode || 500;
      return res.status(status).json({ error: error.code || 'Error', message: error.message });
    }
  });

  router.get('/data/tables/:tableName/export', (req, res) => {
    try {
      const data = operationsService.exportDataTableJson(req.params.tableName);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${data.table}.json"`);
      return res.status(200).send(JSON.stringify(data, null, 2));
    } catch (error) {
      const status = error.statusCode || 500;
      return res.status(status).json({ error: error.code || 'Error', message: error.message });
    }
  });

  router.patch('/data/tables/:tableName/:id', (req, res) => {
    try {
      const row = operationsService.updateDataTableRow(
        req.params.tableName,
        req.params.id,
        req.body || {}
      );
      return res.status(200).json({ row });
    } catch (error) {
      const status = error.statusCode || 400;
      return res.status(status).json({ error: error.code || 'Bad Request', message: error.message });
    }
  });

  router.delete('/data/tables/:tableName/:id', (req, res) => {
    try {
      const result = operationsService.deleteDataTableRow(req.params.tableName, req.params.id);
      return res.status(200).json(result);
    } catch (error) {
      const status = error.statusCode || 400;
      return res.status(status).json({ error: error.code || 'Bad Request', message: error.message });
    }
  });

  // Service status, logs, diagnostics, and Windows SCM control routes.
  router.use(
    '/service',
    createServiceRouter({
      healthMonitor,
      logger,
      serviceManager,
      databaseConnection,
      config,
      getHealthMonitor,
      getLogger,
      getServiceManager,
    })
  );

  // Real-time Server-Sent Events (SSE) stream for live dashboard updates.
  router.get('/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    const sendEvent = (event) => {
      try {
        res.write(`event: ${event.type}\n`);
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      } catch {
        // Connection closed while flushing.
      }
    };

    sendEvent({
      type: 'connected',
      timestamp: new Date().toISOString(),
      data: {
        clients: liveEventBus ? liveEventBus.getClientCount() + 1 : 1,
      },
    });

    const heartbeat = setInterval(() => {
      try {
        res.write(': heartbeat\n\n');
      } catch {
        clearInterval(heartbeat);
      }
    }, 25000);
    if (typeof heartbeat.unref === 'function') {
      heartbeat.unref();
    }

    const unsubscribe = liveEventBus ? liveEventBus.subscribe(sendEvent) : () => {};

    const cleanup = () => {
      clearInterval(heartbeat);
      unsubscribe();
    };
    req.on('close', cleanup);
    req.on('aborted', cleanup);
  });

  return router;
}

module.exports = {
  createDashboardRouter,
};
