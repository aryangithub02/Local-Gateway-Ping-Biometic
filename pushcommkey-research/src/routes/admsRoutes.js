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

function createAdmsRouter(options = {}) {
  const router = express.Router();
  const { authMiddleware, eventService } = options;

  // Apply shared authentication middleware before all three ADMS endpoints when supplied.
  const routeGuards = typeof authMiddleware === 'function' ? [authMiddleware] : [];

  /**
   * POST /iclock/cdata
   * Receives attendance logs (ATTLOG), operation logs (OPERLOG), or device uploads.
   * When eventService is wired, the payload is durably committed inside a SQLite transaction
   * BEFORE returning HTTP 200. If persistence fails, HTTP 503 is returned so the device can retry.
   */
  router.post('/cdata', ...routeGuards, (req, res) => {
    const metadata = getRequestMetadata(req);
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
      } catch (error) {
        console.error(
          `[EVENT_PERSIST_ERROR] POST ${metadata.url} -> ${error.message}`
        );
        return res.status(503).json({
          error: 'Service Unavailable',
          code: 'EVENT_PERSISTENCE_FAILED',
          message: 'Unable to durably store incoming event.',
        });
      }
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
    const metadata = getRequestMetadata(req);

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
    const metadata = getRequestMetadata(req);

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
