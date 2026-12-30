'use strict';

const DELIVERY_ERROR_CATEGORIES = Object.freeze({
  AUTH_FAILED: 'AUTH_FAILED',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  RATE_LIMITED: 'RATE_LIMITED',
  SERVER_ERROR: 'SERVER_ERROR',
  TIMEOUT: 'TIMEOUT',
  NETWORK_ERROR: 'NETWORK_ERROR',
  MALFORMED_RESPONSE: 'MALFORMED_RESPONSE',
  CONTRACT_MISMATCH: 'CONTRACT_MISMATCH',
  CONFIG_ERROR: 'CONFIG_ERROR',
  UNKNOWN_ERROR: 'UNKNOWN_ERROR',
});

const DEFAULT_INGEST_PATH = '/api/v1/attendance/events';
const DEFAULT_TIMEOUT_MS = 5000;
const MAX_RETRY_AFTER_MS = 300000;

/**
 * Parse HTTP Retry-After header (supports integer seconds or HTTP-date format).
 * Returns delay in milliseconds, or null when missing/invalid.
 */
function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
  if (headerValue === undefined || headerValue === null) {
    return null;
  }
  const trimmed = String(headerValue).trim();
  if (trimmed === '') {
    return null;
  }

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, seconds * 1000));
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, parsedDate - nowMs));
  }

  return null;
}

function defaultContractValidator(httpStatus, body) {
  if (httpStatus < 200 || httpStatus >= 300) {
    return { valid: false, error: `Unexpected HTTP status ${httpStatus}.` };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { valid: false, error: 'Ping response body must be a JSON object.' };
  }

  // Documented mock/default contract requires explicit persistence confirmation.
  // Never assume an arbitrary HTTP 2xx body means the event was durably persisted.
  const accepted =
    body.accepted === true || body.status === 'accepted' || body.status === 'duplicate';
  if (!accepted) {
    return {
      valid: false,
      error: 'Ping response did not confirm event acceptance (missing accepted=true or status=accepted|duplicate).',
    };
  }

  const reference =
    typeof body.reference === 'string' && body.reference.trim() !== ''
      ? body.reference.trim()
      : null;

  return {
    valid: true,
    duplicate: Boolean(body.duplicate) || body.status === 'duplicate',
    reference,
  };
}

function sanitizeErrorText(text, token) {
  let clean = String(text || 'Request failed').split(/\r?\n/)[0].slice(0, 512);
  if (token && token.length >= 4) {
    clean = clean.split(token).join('[REDACTED]');
  }
  return clean;
}

/**
 * Configurable outbound Ping API client abstraction using Node's built-in fetch.
 *
 * NOTE: The production Ping API contract has not yet been verified. This client uses
 * a pluggable contract validator and documented mock/default contract until Ping's
 * real API documentation is confirmed.
 */
class PingApiClient {
  constructor(options = {}) {
    this.baseUrl = options.baseUrl ? String(options.baseUrl).trim().replace(/\/+$/, '') : '';
    this.ingestPath = options.ingestPath ? String(options.ingestPath).trim() : DEFAULT_INGEST_PATH;
    this.mode = options.mode ? String(options.mode).trim().toLowerCase() : 'mock';
    this.isProduction = Boolean(options.isProduction);
    this.token = options.token ? String(options.token).trim() : '';
    this.timeoutMs =
      Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : DEFAULT_TIMEOUT_MS;
    this.fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : global.fetch;
    this.validateResponseContract =
      typeof options.validateResponseContract === 'function'
        ? options.validateResponseContract
        : defaultContractValidator;

    if (typeof this.fetchImpl !== 'function') {
      throw new Error('PingApiClient requires global fetch or a custom fetchImpl.');
    }

    if (this.baseUrl) {
      let parsed;
      try {
        parsed = new URL(this.baseUrl);
      } catch {
        throw new Error(`Invalid Ping API baseUrl "${this.baseUrl}".`);
      }

      if (!['http:', 'https:'].includes(parsed.protocol)) {
        throw new Error(`Unsupported Ping API protocol "${parsed.protocol}".`);
      }

      if ((this.isProduction || this.mode === 'https') && parsed.protocol !== 'https:') {
        throw new Error('Ping API baseUrl must use https:// in production or https mode.');
      }
    }

    if (this.isProduction && this.mode === 'mock') {
      throw new Error('PingApiClient cannot run in mock mode when isProduction is true.');
    }

    if (!this.ingestPath.startsWith('/')) {
      throw new Error(`Ping API ingestPath "${this.ingestPath}" must start with "/".`);
    }
  }

  getEndpointUrl() {
    if (!this.baseUrl) {
      throw new Error('Ping API baseUrl is not configured.');
    }
    return `${this.baseUrl}${this.ingestPath}`;
  }

  /**
   * Send a validated outbound attendance event payload to Ping.
   * Never throws for HTTP/network/timeout failures — returns a structured outcome object
   * with retryability classification and redacted diagnostics.
   */
  async sendEvent({ payload, idempotencyKey }) {
    const startedAtMs = Date.now();

    let url;
    try {
      url = this.getEndpointUrl();
    } catch (error) {
      return {
        ok: false,
        httpStatus: null,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        retryable: false,
        category: DELIVERY_ERROR_CATEGORIES.CONFIG_ERROR,
        error: sanitizeErrorText(error.message, this.token),
        retryAfterMs: null,
        reference: null,
        duplicate: false,
      };
    }

    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Idempotency-Key': String(idempotencyKey || ''),
      'X-Gateway-Event-Id': String((payload && payload.eventId) || ''),
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const httpStatus = response.status;
      const retryAfterMs = parseRetryAfterMs(
        response.headers && typeof response.headers.get === 'function'
          ? response.headers.get('retry-after')
          : null
      );

      let rawText = '';
      try {
        rawText = await response.text();
      } catch (readError) {
        return {
          ok: false,
          httpStatus,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          retryable: httpStatus >= 500 || httpStatus === 408 || httpStatus === 429,
          category: DELIVERY_ERROR_CATEGORIES.MALFORMED_RESPONSE,
          error: sanitizeErrorText(`Failed to read Ping response body: ${readError.message}`, this.token),
          retryAfterMs,
          reference: null,
          duplicate: false,
        };
      }

      let parsedBody = null;
      if (rawText.trim() !== '') {
        try {
          parsedBody = JSON.parse(rawText);
        } catch {
          if (httpStatus >= 200 && httpStatus < 300) {
            return {
              ok: false,
              httpStatus,
              durationMs: Math.max(0, Date.now() - startedAtMs),
              retryable: true,
              category: DELIVERY_ERROR_CATEGORIES.MALFORMED_RESPONSE,
              error: 'Ping returned malformed non-JSON body on HTTP 2xx.',
              retryAfterMs,
              reference: null,
              duplicate: false,
            };
          }
        }
      }

      if (httpStatus >= 200 && httpStatus < 300) {
        const contractCheck = this.validateResponseContract(httpStatus, parsedBody);
        if (!contractCheck.valid) {
          return {
            ok: false,
            httpStatus,
            durationMs: Math.max(0, Date.now() - startedAtMs),
            retryable: false,
            category: DELIVERY_ERROR_CATEGORIES.CONTRACT_MISMATCH,
            error: sanitizeErrorText(contractCheck.error, this.token),
            retryAfterMs: null,
            reference: null,
            duplicate: false,
          };
        }

        return {
          ok: true,
          httpStatus,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          retryable: false,
          category: null,
          error: null,
          retryAfterMs: null,
          reference: contractCheck.reference,
          duplicate: Boolean(contractCheck.duplicate),
        };
      }

      // Classify non-2xx HTTP status codes into permanent vs retryable categories.
      if (httpStatus === 401 || httpStatus === 403) {
        return {
          ok: false,
          httpStatus,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          retryable: false,
          category: DELIVERY_ERROR_CATEGORIES.AUTH_FAILED,
          error: `Ping authentication rejected (HTTP ${httpStatus}).`,
          retryAfterMs: null,
          reference: null,
          duplicate: false,
        };
      }

      if (httpStatus === 400 || httpStatus === 422) {
        const serverMsg =
          parsedBody && typeof parsedBody.error === 'string'
            ? `: ${parsedBody.error}`
            : '';
        return {
          ok: false,
          httpStatus,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          retryable: false,
          category: DELIVERY_ERROR_CATEGORIES.VALIDATION_FAILED,
          error: sanitizeErrorText(`Ping rejected payload (HTTP ${httpStatus})${serverMsg}`, this.token),
          retryAfterMs: null,
          reference: null,
          duplicate: false,
        };
      }

      if (httpStatus === 429) {
        return {
          ok: false,
          httpStatus,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          retryable: true,
          category: DELIVERY_ERROR_CATEGORIES.RATE_LIMITED,
          error: 'Ping rate limit reached (HTTP 429).',
          retryAfterMs,
          reference: null,
          duplicate: false,
        };
      }

      if (httpStatus === 408 || (httpStatus >= 500 && httpStatus <= 599)) {
        return {
          ok: false,
          httpStatus,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          retryable: true,
          category: DELIVERY_ERROR_CATEGORIES.SERVER_ERROR,
          error: `Ping transient error (HTTP ${httpStatus}).`,
          retryAfterMs,
          reference: null,
          duplicate: false,
        };
      }

      return {
        ok: false,
        httpStatus,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        retryable: false,
        category: DELIVERY_ERROR_CATEGORIES.CONFIG_ERROR,
        error: `Ping returned unhandled HTTP ${httpStatus}.`,
        retryAfterMs: null,
        reference: null,
        duplicate: false,
      };
    } catch (error) {
      const durationMs = Math.max(0, Date.now() - startedAtMs);
      const isTimeout = error && (error.name === 'AbortError' || error.code === 'ABORT_ERR');

      return {
        ok: false,
        httpStatus: null,
        durationMs,
        retryable: true,
        category: isTimeout
          ? DELIVERY_ERROR_CATEGORIES.TIMEOUT
          : DELIVERY_ERROR_CATEGORIES.NETWORK_ERROR,
        error: sanitizeErrorText(
          isTimeout
            ? `Ping request timed out after ${this.timeoutMs}ms.`
            : `Ping network failure: ${error ? error.message : 'unknown error'}`,
          this.token
        ),
        retryAfterMs: null,
        reference: null,
        duplicate: false,
      };
    } finally {
      clearTimeout(timeoutHandle);
    }
  }
}

module.exports = {
  DELIVERY_ERROR_CATEGORIES,
  PingApiClient,
  parseRetryAfterMs,
  defaultContractValidator,
};
