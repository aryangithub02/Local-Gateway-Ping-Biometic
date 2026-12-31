'use strict';

const crypto = require('crypto');
const express = require('express');

/**
 * REST router for Virtual eSSL K30 Pro device management and simulation.
 * Mounted at /api/v1/virtual.
 *
 * Security invariants:
 * - Strictly disabled in production (returns 403 SIMULATOR_DISABLED_IN_PRODUCTION).
 * - Enforces Bearer token auth when DIAGNOSTICS_API_TOKEN is configured.
 * - Never returns plaintext simulation keys, API tokens, or credential hashes.
 */
function createVirtualDeviceRouter(options = {}) {
  const router = express.Router();
  const {
    virtualDeviceService,
    mockPingServer = null,
    config = {},
  } = options;

  if (!virtualDeviceService) {
    throw new Error('createVirtualDeviceRouter requires virtualDeviceService.');
  }

  // Never expose simulator controls in production.
  router.use((_req, res, next) => {
    if (config.isProduction) {
      return res.status(403).json({
        error: 'Forbidden',
        code: 'SIMULATOR_DISABLED_IN_PRODUCTION',
        message: 'Virtual device simulator controls are disabled in production.',
      });
    }
    return next();
  });

  // Match /api/v1 Bearer auth guard.
  router.use((req, res, next) => {
    const configuredToken =
      config.diagnostics && typeof config.diagnostics.token === 'string'
        ? config.diagnostics.token.trim()
        : '';

    if (!configuredToken) {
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
  });

  const handleError = (res, error) => {
    const status = error && error.statusCode ? error.statusCode : 400;
    return res.status(status).json({
      error: status === 404 ? 'Not Found' : status === 409 ? 'Conflict' : 'Bad Request',
      message: error ? error.message : 'Request failed.',
    });
  };

  const getMockPingState = () => {
    if (!mockPingServer) {
      return {
        enabled: false,
        mode: 'unconfigured',
        available: false,
        baseUrl: null,
        requestCount: 0,
      };
    }
    return {
      enabled: true,
      mode: mockPingServer.mode || 'accept',
      available: mockPingServer.mode === 'accept',
      baseUrl: mockPingServer.baseUrl || null,
      requestCount: mockPingServer.requestCount || 0,
    };
  };

  router.get('/meta', (_req, res) => {
    res.status(200).json({
      defaults: virtualDeviceService.getDefaults(),
      employees: virtualDeviceService.getEmployees(),
      mockPing: getMockPingState(),
      authEnforced: Boolean(config.auth && config.auth.enabled),
    });
  });

  router.get('/devices', (_req, res) => {
    try {
      res.status(200).json({
        items: virtualDeviceService.listDevices(),
        mockPing: getMockPingState(),
      });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.post('/devices', async (req, res) => {
    try {
      const device = await virtualDeviceService.createDevice(req.body || {});
      res.status(201).json({ device });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.get('/devices/:id', (req, res) => {
    const device = virtualDeviceService.getDevice(req.params.id);
    if (!device) {
      return res.status(404).json({ error: 'Not Found', message: 'Virtual device not found.' });
    }
    return res.status(200).json({
      device,
      communications: virtualDeviceService.listCommLogs(device.id, 100),
      attendance: virtualDeviceService.listAttendance(device.id, 100),
      commands: virtualDeviceService.listCommands(device.id, 50),
      pipeline: virtualDeviceService.getPipelineEvents(device.serialNumber, 40),
      mockPing: getMockPingState(),
    });
  });

  router.patch('/devices/:id', (req, res) => {
    try {
      const device = virtualDeviceService.updateDevice(req.params.id, req.body || {});
      res.status(200).json({ device });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.delete('/devices/:id', (req, res) => {
    try {
      const result = virtualDeviceService.deleteDevice(req.params.id);
      res.status(200).json(result);
    } catch (error) {
      handleError(res, error);
    }
  });

  router.post('/devices/:id/start', async (req, res) => {
    try {
      const device = await virtualDeviceService.startDevice(req.params.id);
      res.status(200).json({ device });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.post('/devices/:id/stop', (req, res) => {
    try {
      const device = virtualDeviceService.stopDevice(req.params.id);
      res.status(200).json({ device });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.post('/devices/:id/connect', async (req, res) => {
    try {
      const result = await virtualDeviceService.connectDevice(req.params.id);
      res.status(200).json(result);
    } catch (error) {
      handleError(res, error);
    }
  });

  router.post('/devices/:id/disconnect', (req, res) => {
    try {
      const device = virtualDeviceService.disconnectDevice(req.params.id);
      res.status(200).json({ device });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.post('/devices/:id/fault', (req, res) => {
    try {
      const device = virtualDeviceService.setWifiFault(req.params.id, req.body?.fault);
      res.status(200).json({ device });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.post('/devices/:id/gateway-disabled', (req, res) => {
    try {
      const device = virtualDeviceService.setGatewayRegistrationDisabled(
        req.params.id,
        Boolean(req.body?.disabled)
      );
      res.status(200).json({ device });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.post('/devices/:id/rotate-key', async (req, res) => {
    try {
      const device = await virtualDeviceService.rotateSimulationKey(req.params.id);
      res.status(200).json({ device });
    } catch (error) {
      handleError(res, error);
    }
  });

  router.post('/devices/:id/scan', async (req, res) => {
    try {
      const result = await virtualDeviceService.scanAttendance(req.params.id, req.body || {});
      res.status(200).json(result);
    } catch (error) {
      handleError(res, error);
    }
  });

  router.post('/devices/:id/poll-commands', async (req, res) => {
    try {
      const result = await virtualDeviceService.pollCommands(req.params.id, req.body || {});
      res.status(200).json(result);
    } catch (error) {
      handleError(res, error);
    }
  });

  router.post('/devices/:id/command-callback', async (req, res) => {
    try {
      const result = await virtualDeviceService.sendCommandAckCallback(req.params.id, req.body || {});
      res.status(200).json(result);
    } catch (error) {
      handleError(res, error);
    }
  });

  router.get('/devices/:id/communications', (req, res) => {
    res.status(200).json({
      items: virtualDeviceService.listCommLogs(req.params.id, req.query.limit),
    });
  });

  router.get('/devices/:id/attendance', (req, res) => {
    res.status(200).json({
      items: virtualDeviceService.listAttendance(req.params.id, req.query.limit),
    });
  });

  router.get('/devices/:id/commands', (req, res) => {
    res.status(200).json({
      items: virtualDeviceService.listCommands(req.params.id, req.query.limit),
    });
  });

  router.get('/devices/:id/pipeline', (req, res) => {
    const device = virtualDeviceService.getDevice(req.params.id);
    if (!device) {
      return res.status(404).json({ error: 'Not Found', message: 'Virtual device not found.' });
    }
    return res.status(200).json({
      items: virtualDeviceService.getPipelineEvents(device.serialNumber, req.query.limit),
    });
  });

  router.get('/mock-ping/deliveries', (req, res) => {
    res.status(200).json({
      mockPing: getMockPingState(),
      items: virtualDeviceService.listMockPingDeliveries(req.query.limit),
    });
  });

  router.post('/mock-ping/state', (req, res) => {
    if (!mockPingServer) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'Mock Ping server is not active (external Ping API may be configured).',
      });
    }
    const mode = String(req.body?.mode || 'accept').trim().toLowerCase();
    const allowedModes = new Set(['accept', 'server_error', 'rate_limit', 'timeout']);
    if (!allowedModes.has(mode)) {
      return res.status(400).json({
        error: 'Bad Request',
        message: `Unsupported mock Ping mode "${mode}".`,
      });
    }
    mockPingServer.setMode(mode, mode === 'timeout' ? { delayMs: 6500 } : {});
    virtualDeviceService.emit('mock_ping', { action: 'mode_changed', mode });
    return res.status(200).json({
      mockPing: getMockPingState(),
    });
  });

  return router;
}

module.exports = {
  createVirtualDeviceRouter,
};
