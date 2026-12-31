'use strict';

const crypto = require('crypto');
const http = require('http');

/**
 * Development/testing-only mock Ping HTTP server.
 *
 * IMPORTANT:
 * - NOT the real Ping production backend.
 * - Refuses to start when NODE_ENV === 'production'.
 * - Clearly tags all responses with `mock: true` and `X-Mock-Ping: true`.
 * - Supports fault injection for automated reliability testing:
 *   accept, validation_error (400), auth_error (401), rate_limit (429),
 *   server_error (500), timeout, malformed_response, network_error.
 */
class MockPingServer {
  constructor(options = {}) {
    const nodeEnv = options.nodeEnv || process.env.NODE_ENV || 'development';
    if (nodeEnv === 'production') {
      throw new Error('MockPingServer is disabled in production environments.');
    }

    this.host = options.host || '127.0.0.1';
    this.port = Number.isInteger(options.port) ? options.port : 0;
    this.ingestPath = options.ingestPath || '/api/v1/attendance/events';
    this.expectedToken = options.expectedToken ? String(options.expectedToken).trim() : null;

    this.mode = options.mode || 'accept';
    this.modeOptions = options.modeOptions || {};
    this.onDelivery = typeof options.onDelivery === 'function' ? options.onDelivery : null;
    this.receivedEvents = [];
    this.byIdempotencyKey = new Map();
    this.requestCount = 0;
    this.server = null;
    this.baseUrl = null;
  }

  setMode(mode, modeOptions = {}) {
    this.mode = mode;
    this.modeOptions = modeOptions;
  }

  reset() {
    this.receivedEvents = [];
    this.byIdempotencyKey.clear();
    this.requestCount = 0;
    this.mode = 'accept';
    this.modeOptions = {};
  }

  getReceivedEvents() {
    return this.receivedEvents.slice();
  }

  getIdempotencyKeys() {
    return Array.from(this.byIdempotencyKey.keys());
  }

  async start() {
    if (this.server) {
      return this.baseUrl;
    }

    this.server = http.createServer((req, res) => this.handleRequest(req, res));
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, resolve);
    });

    const address = this.server.address();
    this.baseUrl = `http://${this.host}:${address.port}`;
    return this.baseUrl;
  }

  async stop() {
    if (!this.server) {
      return;
    }
    const srv = this.server;
    this.server = null;
    this.baseUrl = null;
    await new Promise((resolve) => srv.close(resolve));
  }

  sendJson(res, statusCode, body, extraHeaders = {}) {
    res.writeHead(statusCode, {
      'Content-Type': 'application/json',
      'X-Mock-Ping': 'true',
      ...extraHeaders,
    });
    res.end(JSON.stringify({ mock: true, ...body }));
  }

  handleRequest(req, res) {
    this.requestCount += 1;

    if (req.method !== 'POST' || req.url.split('?')[0] !== this.ingestPath) {
      this.sendJson(res, 404, { accepted: false, error: 'Mock endpoint not found' });
      return;
    }

    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const idempotencyKey = req.headers['idempotency-key']
        ? String(req.headers['idempotency-key'])
        : null;
      const authHeader = req.headers.authorization ? String(req.headers.authorization) : '';

      // Fault injection modes evaluated before auth/storage when explicitly configured.
      if (this.mode === 'network_error') {
        req.socket.destroy();
        return;
      }

      if (this.mode === 'timeout') {
        const delayMs = this.modeOptions.delayMs || 3000;
        const timer = setTimeout(() => {
          if (!res.writableEnded) {
            this.sendJson(res, 202, {
              accepted: true,
              duplicate: false,
              status: 'accepted',
              reference: `mock-delayed-${crypto.randomUUID().slice(0, 8)}`,
            });
          }
        }, delayMs);
        res.on('close', () => clearTimeout(timer));
        return;
      }

      if (this.mode === 'auth_error') {
        this.sendJson(res, 401, { accepted: false, error: 'Simulated unauthorized error' });
        return;
      }

      if (this.mode === 'validation_error') {
        this.sendJson(res, 400, { accepted: false, error: 'Simulated payload validation error' });
        return;
      }

      if (this.mode === 'rate_limit') {
        const retryAfter =
          this.modeOptions.retryAfter !== undefined ? String(this.modeOptions.retryAfter) : '1';
        this.sendJson(
          res,
          429,
          { accepted: false, error: 'Simulated rate limit' },
          { 'Retry-After': retryAfter }
        );
        return;
      }

      if (this.mode === 'server_error') {
        this.sendJson(res, 500, { accepted: false, error: 'Simulated server error' });
        return;
      }

      if (this.mode === 'malformed_response') {
        res.writeHead(200, { 'Content-Type': 'text/plain', 'X-Mock-Ping': 'true' });
        res.end('{not-valid-json');
        return;
      }

      if (this.mode === 'missing_acceptance') {
        this.sendJson(res, 200, { ok: true });
        return;
      }

      // Check configured Bearer token when enabled.
      if (this.expectedToken && authHeader !== `Bearer ${this.expectedToken}`) {
        this.sendJson(res, 401, { accepted: false, error: 'Invalid Bearer token' });
        return;
      }

      let payload;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        this.sendJson(res, 400, { accepted: false, error: 'Malformed JSON body' });
        return;
      }

      // Enforce idempotency inside mock to simulate duplicate event acceptance.
      if (idempotencyKey && this.byIdempotencyKey.has(idempotencyKey)) {
        const existing = this.byIdempotencyKey.get(idempotencyKey);
        const dupBody = {
          accepted: true,
          duplicate: true,
          status: 'duplicate',
          reference: existing.reference,
          idempotencyKey,
        };
        if (this.onDelivery) {
          try {
            this.onDelivery({
              idempotencyKey,
              payload,
              httpStatus: 200,
              response: dupBody,
              duplicate: true,
            });
          } catch {
            // Never crash mock server on observer error.
          }
        }
        this.sendJson(res, 200, dupBody);
        return;
      }

      const reference = `mock-ping-${crypto.randomUUID().slice(0, 12)}`;
      const record = {
        reference,
        idempotencyKey,
        receivedAt: new Date().toISOString(),
        payload,
      };
      this.receivedEvents.push(record);
      if (idempotencyKey) {
        this.byIdempotencyKey.set(idempotencyKey, record);
      }

      const acceptedBody = {
        accepted: true,
        duplicate: false,
        status: 'accepted',
        reference,
        idempotencyKey,
        receivedAt: record.receivedAt,
      };
      if (this.onDelivery) {
        try {
          this.onDelivery({
            idempotencyKey,
            payload,
            httpStatus: 202,
            response: acceptedBody,
            duplicate: false,
          });
        } catch {
          // Never crash mock server on observer error.
        }
      }
      this.sendJson(res, 202, acceptedBody);
    });
  }
}

module.exports = {
  MockPingServer,
};
