'use strict';

const express = require('express');
const {
  extractDeviceSerial,
  sanitizeUrlForLogging,
} = require('../middleware/requestLogger');

function getDeviceSerial(req) {
  if (req.authContext && req.authContext.deviceId) {
    return req.authContext.deviceId;
  }
  if (req.diagnosticContext && req.diagnosticContext.deviceSerial !== undefined) {
    return req.diagnosticContext.deviceSerial;
  }
  return extractDeviceSerial(req.query);
}

function getRequestMetadata(req) {
  const rawBody = req.body;
  let bodyType = 'empty';
  let bodyBytes = 0;

  if (typeof rawBody === 'string' && rawBody.length > 0) {
    bodyType = 'text';
    bodyBytes = Buffer.byteLength(rawBody, 'utf8');
  } else if (Buffer.isBuffer(rawBody) && rawBody.length > 0) {
    bodyType = 'buffer';
    bodyBytes = rawBody.length;
  } else if (rawBody && typeof rawBody === 'object' && Object.keys(rawBody).length > 0) {
    bodyType = 'object';
    bodyBytes = Buffer.byteLength(JSON.stringify(rawBody), 'utf8');
  }

  return {
    requestId: req.diagnosticContext ? req.diagnosticContext.requestId : null,
    method: req.method,
    url: sanitizeUrlForLogging(req.originalUrl || req.url),
    deviceSerial: getDeviceSerial(req),
    table: req.query && req.query.table ? String(req.query.table) : null,
    stamp: req.query && req.query.Stamp ? String(req.query.Stamp) : null,
    bodyType,
    bodyBytes,
  };
}

function safeRecordCommunication(deviceManager, deviceSerial, details) {
  if (!deviceManager || typeof deviceManager.recordAdmsCommunication !== 'function') {
    return;
  }
  try {
    deviceManager.recordAdmsCommunication(deviceSerial, details);
  } catch (error) {
    console.error(`[DEVICE_COMM_LOG_ERROR] ${error.message}`);
  }
}

function checkDeviceAdapter(deviceManager, req, res) {
  if (!deviceManager || typeof deviceManager.validateAdmsRequest !== 'function') {
    return { allowed: true, metadata: getRequestMetadata(req) };
  }

  let check;
  try {
    check = deviceManager.validateAdmsRequest(req);
  } catch (error) {
    console.error(`[DEVICE_ADAPTER_ERROR] ${req.method} ${sanitizeUrlForLogging(req.originalUrl || req.url)} -> ${error.message}`);
    res.status(503).json({
      error: 'Service Unavailable',
      code: 'DEVICE_REGISTRY_UNAVAILABLE',
      message: 'Unable to validate device state against local storage.',
    });
    return { allowed: false, metadata: getRequestMetadata(req) };
  }

  if (!check.allowed) {
    if (req.diagnosticContext) {
      req.diagnosticContext.persistenceOutcome = 'rejected';
      req.diagnosticContext.errorCategory = check.code || 'DEVICE_DISABLED';
    }
    safeRecordCommunication(deviceManager, check.deviceSerial, {
      error: check.code || 'DEVICE_REJECTED',
    });
    res.status(check.statusCode || 403).json({
      error: 'Forbidden',
      code: check.code || 'DEVICE_DISABLED',
      message: check.message || 'Device request rejected.',
    });
    return { allowed: false, metadata: check.metadata || getRequestMetadata(req) };
  }

  const baseMeta = getRequestMetadata(req);
  return {
    allowed: true,
    metadata: {
      ...baseMeta,
      ...(check.metadata ? { deviceSerial: check.metadata.deviceSerial ?? baseMeta.deviceSerial } : {}),
    },
  };
}

function createAdmsRouter(options = {}) {
  const router = express.Router();
  const { authMiddleware, eventService, deviceManager } = options;

  // Apply shared authentication middleware before all three ADMS endpoints when supplied.
  const routeGuards = typeof authMiddleware === 'function' ? [authMiddleware] : [];

  /**
   * POST /iclock/cdata
   * Receives attendance logs (ATTLOG), operation logs (OPERLOG), or device uploads.
   * Integrates with the ADMS device adapter while preserving commit-before-ACK semantics.
   */
  router.post('/cdata', ...routeGuards, (req, res) => {
    const adapterCheck = checkDeviceAdapter(deviceManager, req, res);
    if (!adapterCheck.allowed) {
      return undefined;
    }

    const metadata = adapterCheck.metadata;
    let persistence = null;

    if (eventService && typeof eventService.ingestEvent === 'function') {
      try {
        const result = eventService.ingestEvent({
          deviceSerial: metadata.deviceSerial,
          endpoint: '/iclock/cdata',
          method: req.method,
          query: req.query,
          contentType: req.headers['content-type'] || null,
          rawBodyBuffer: req.rawBodyBuffer || null,
          parsedBody: req.body,
        });

        persistence = {
          persisted: true,
          eventId: result.event.id,
          status: result.event.status,
          duplicate: result.duplicate,
        };

        if (req.diagnosticContext) {
          req.diagnosticContext.persistenceOutcome = result.duplicate ? 'duplicate' : 'persisted';
          req.diagnosticContext.eventId = result.event.id;
          req.diagnosticContext.errorCategory = null;
        }

        safeRecordCommunication(deviceManager, metadata.deviceSerial, {
          successfulUpload: true,
          eventId: result.event.id,
          error: null,
        });
      } catch (error) {
        if (req.diagnosticContext) {
          req.diagnosticContext.persistenceOutcome = 'failed';
          req.diagnosticContext.errorCategory = 'EVENT_PERSISTENCE_FAILED';
        }
        safeRecordCommunication(deviceManager, metadata.deviceSerial, {
          error: 'EVENT_PERSISTENCE_FAILED',
        });
        console.error(
          `[EVENT_PERSIST_ERROR] POST ${metadata.url} -> ${error.message}`
        );
        return res.status(503).json({
          error: 'Service Unavailable',
          code: 'EVENT_PERSISTENCE_FAILED',
          message: 'Unable to durably store incoming event.',
        });
      }
    } else {
      safeRecordCommunication(deviceManager, metadata.deviceSerial, { error: null });
    }

    return res.status(200).json({
      diagnostic: true,
      note: 'Temporary diagnostic response. Not the final eSSL ADMS protocol response.',
      endpoint: '/iclock/cdata',
      received: metadata,
      ...(persistence ? { persistence } : {}),
    });
  });

  /**
   * GET /iclock/getrequest
   * Handles periodic device command polling requests.
   * Diagnostic response only — no commands are queued yet.
   */
  router.get('/getrequest', ...routeGuards, (req, res) => {
    const adapterCheck = checkDeviceAdapter(deviceManager, req, res);
    if (!adapterCheck.allowed) {
      return undefined;
    }

    const metadata = adapterCheck.metadata;
    safeRecordCommunication(deviceManager, metadata.deviceSerial, { error: null });

    return res.status(200).json({
      diagnostic: true,
      note: 'Temporary diagnostic response. Not the final eSSL ADMS protocol response.',
      endpoint: '/iclock/getrequest',
      received: metadata,
      commandsQueued: 0,
    });
  });

  /**
   * POST /iclock/devicecmd
   * Receives acknowledgements from the device after it executes a command.
   * Diagnostic response only — final eSSL protocol acknowledgement will be confirmed with hardware.
   */
  router.post('/devicecmd', ...routeGuards, (req, res) => {
    const adapterCheck = checkDeviceAdapter(deviceManager, req, res);
    if (!adapterCheck.allowed) {
      return undefined;
    }

    const metadata = adapterCheck.metadata;
    safeRecordCommunication(deviceManager, metadata.deviceSerial, { error: null });

    return res.status(200).json({
      diagnostic: true,
      note: 'Temporary diagnostic response. Not the final eSSL ADMS protocol response.',
      endpoint: '/iclock/devicecmd',
      received: metadata,
    });
  });

  return router;
}

module.exports = {
  createAdmsRouter,
};
