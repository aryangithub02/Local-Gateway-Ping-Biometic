'use strict';

const crypto = require('crypto');

const REDACTED_VALUE = '[REDACTED]';

// Header names or patterns that may carry credentials, tokens, or session state.
const SENSITIVE_HEADER_PATTERN = /(authorization|cookie|token|secret|api[-_]?key|password|credential|session|push[-_]?comm[-_]?key|comm[-_]?key|signature)/i;

// Query keys that could accidentally contain credentials during diagnostic testing.
const SENSITIVE_QUERY_PATTERN = /^(token|auth|authorization|api[-_]?key|secret|password|passwd|credential|push[-_]?comm[-_]?key|dev[-_]?push[-_]?comm[-_]?key|comm[-_]?key|access[-_]?token|session|registrycode)$/i;

const BODY_REDACTION_PATTERN = /(password|passwd|secret|token|api[-_]?key|authorization|push[-_]?comm[-_]?key|comm[-_]?key|registrycode)/i;

// Mask key=value or key:value secret pairs inside plain-text / form-encoded bodies.
const TEXT_SECRET_PAIR_PATTERN = /\b(password|passwd|secret|token|api[-_]?key|authorization|dev[-_]?push[-_]?comm[-_]?key|push[-_]?comm[-_]?key|comm[-_]?key|registrycode)\b(\s*[=:]\s*)([^\s&;,"']+)/gi;

// Mask JSON string/number secret values inside raw UTF-8 request strings.
const JSON_SECRET_PAIR_PATTERN = /("(?:password|passwd|secret|token|api[-_]?key|authorization|dev[-_]?push[-_]?comm[-_]?key|push[-_]?comm[-_]?key|comm[-_]?key|registrycode)"\s*:\s*)(?:"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?)/gi;

// Specifically track where key/auth-like field names appear WITHOUT ever logging their values.
const AUTH_DISCOVERY_PATTERN = /(push[-_]?comm[-_]?key|comm[-_]?key|registrycode|authorization|x-api-key|x-auth-token|token|signature)/i;

const DEFAULT_MAX_LOGS = 100;
const MAX_TEXT_PREVIEW_LENGTH = 16384;
const MAX_BINARY_HEX_PREVIEW_BYTES = 64;

function redactHeaders(headers) {
  const sanitized = {};

  if (!headers || typeof headers !== 'object') {
    return sanitized;
  }

  for (const [key, value] of Object.entries(headers)) {
    if (SENSITIVE_HEADER_PATTERN.test(key)) {
      sanitized[key] = REDACTED_VALUE;
    } else if (Array.isArray(value)) {
      sanitized[key] = value.map((item) => String(item));
    } else if (value !== undefined) {
      sanitized[key] = String(value);
    }
  }

  return sanitized;
}

function redactQuery(query) {
  const sanitized = {};

  if (!query || typeof query !== 'object') {
    return sanitized;
  }

  for (const [key, value] of Object.entries(query)) {
    if (SENSITIVE_QUERY_PATTERN.test(key)) {
      sanitized[key] = REDACTED_VALUE;
    } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      sanitized[key] = redactQuery(value);
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}

function redactRawString(text) {
  const truncated = text.slice(0, MAX_TEXT_PREVIEW_LENGTH);
  return truncated
    .replace(JSON_SECRET_PAIR_PATTERN, `$1"${REDACTED_VALUE}"`)
    .replace(TEXT_SECRET_PAIR_PATTERN, `$1$2${REDACTED_VALUE}`);
}

function redactBody(body) {
  if (body === undefined || body === null || body === '') {
    return null;
  }

  if (Buffer.isBuffer(body)) {
    const previewLength = Math.min(body.length, MAX_BINARY_HEX_PREVIEW_BYTES);
    return {
      type: 'binary',
      byteLength: body.length,
      hexPreview: body.subarray(0, previewLength).toString('hex'),
      truncated: body.length > MAX_BINARY_HEX_PREVIEW_BYTES,
    };
  }

  if (typeof body === 'string') {
    return redactRawString(body);
  }

  if (Array.isArray(body)) {
    return body.map((item) => redactBody(item));
  }

  if (typeof body === 'object') {
    if (Object.keys(body).length === 0) {
      return null;
    }

    const sanitized = {};
    for (const [key, value] of Object.entries(body)) {
      if (BODY_REDACTION_PATTERN.test(key)) {
        sanitized[key] = REDACTED_VALUE;
      } else {
        sanitized[key] = redactBody(value);
      }
    }
    return sanitized;
  }

  return body;
}

function redactRawBodyBuffer(rawBuffer, contentType) {
  if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length === 0) {
    return null;
  }

  const normalizedType = String(contentType || '').toLowerCase();
  if (normalizedType.includes('application/octet-stream')) {
    return redactBody(rawBuffer);
  }

  const asUtf8 = rawBuffer.toString('utf8', 0, Math.min(rawBuffer.length, MAX_TEXT_PREVIEW_LENGTH));
  return redactRawString(asUtf8);
}

function detectAuthFieldLocations(headers, query, parsedBody, rawBuffer) {
  const inHeaders = [];
  const inQuery = [];
  const inBody = new Set();

  for (const key of Object.keys(headers || {})) {
    if (AUTH_DISCOVERY_PATTERN.test(key)) {
      inHeaders.push(key);
    }
  }

  for (const key of Object.keys(query || {})) {
    if (AUTH_DISCOVERY_PATTERN.test(key)) {
      inQuery.push(key);
    }
  }

  const collectBodyKeys = (value) => {
    if (!value || typeof value !== 'object' || Buffer.isBuffer(value)) {
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(collectBodyKeys);
      return;
    }
    for (const [key, nested] of Object.entries(value)) {
      if (AUTH_DISCOVERY_PATTERN.test(key)) {
        inBody.add(key);
      }
      if (nested && typeof nested === 'object') {
        collectBodyKeys(nested);
      }
    }
  };

  if (typeof parsedBody === 'string') {
    const match = parsedBody.match(new RegExp(AUTH_DISCOVERY_PATTERN.source, 'gi'));
    if (match) {
      match.forEach((token) => inBody.add(token));
    }
  } else {
    collectBodyKeys(parsedBody);
  }

  if (Buffer.isBuffer(rawBuffer) && rawBuffer.length > 0 && inBody.size === 0) {
    const sample = rawBuffer.toString('utf8', 0, Math.min(rawBuffer.length, MAX_TEXT_PREVIEW_LENGTH));
    const match = sample.match(new RegExp(AUTH_DISCOVERY_PATTERN.source, 'gi'));
    if (match) {
      match.forEach((token) => inBody.add(token));
    }
  }

  return {
    inHeaders,
    inQuery,
    inBody: Array.from(inBody),
  };
}

function sanitizeUrlForLogging(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.includes('?')) {
    return rawUrl;
  }

  const questionIndex = rawUrl.indexOf('?');
  const pathname = rawUrl.slice(0, questionIndex);
  const queryString = rawUrl.slice(questionIndex + 1);
  const params = new URLSearchParams(queryString);
  let mutated = false;

  for (const key of Array.from(params.keys())) {
    if (SENSITIVE_QUERY_PATTERN.test(key)) {
      params.set(key, REDACTED_VALUE);
      mutated = true;
    }
  }

  return mutated ? `${pathname}?${params.toString()}` : rawUrl;
}

function extractClientIp(req) {
  const trustProxyEnabled = Boolean(req.app && req.app.get('trust proxy'));
  if (trustProxyEnabled) {
    const forwarded = req.headers && req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim() !== '') {
      return forwarded.split(',')[0].trim();
    }
    if (req.ip) {
      return req.ip;
    }
  }

  return (req.socket && req.socket.remoteAddress) || req.ip || 'unknown';
}

function extractDeviceSerial(query) {
  if (!query || typeof query !== 'object') {
    return null;
  }

  // eSSL / ZKTeco ADMS devices typically pass SN in uppercase, but check common variants.
  const rawSerial = query.SN || query.sn || query.serial || query.SerialNumber;
  if (rawSerial === undefined || rawSerial === null) {
    return null;
  }

  const candidate = Array.isArray(rawSerial) ? rawSerial[0] : rawSerial;
  if (candidate === undefined || candidate === null || String(candidate).trim() === '') {
    return null;
  }

  return String(candidate).trim();
}

function buildLogEntry(req, startedAtMs) {
  const headers = req && req.headers && typeof req.headers === 'object' ? req.headers : {};
  const query = req && req.query && typeof req.query === 'object' ? req.query : {};
  const rawUrl = (req && (req.originalUrl || req.url)) || '/';
  const sanitizedUrl = sanitizeUrlForLogging(rawUrl);
  const endpoint = (req && req.path) || rawUrl.split('?')[0];
  const rawHeaderKeys = Object.keys(headers);
  const contentType = headers['content-type'] ? String(headers['content-type']) : 'none';

  return {
    id: crypto.randomUUID(),
    timestamp: new Date(startedAtMs).toISOString(),
    method: (req && req.method) || 'UNKNOWN',
    url: sanitizedUrl,
    path: endpoint,
    endpoint,
    clientIp: extractClientIp(req || {}),
    deviceSerial: extractDeviceSerial(query),
    contentType,
    headers: redactHeaders(headers),
    redactedHeaderKeys: rawHeaderKeys.filter((key) => SENSITIVE_HEADER_PATTERN.test(key)),
    query: redactQuery(query),
    rawBody: null,
    rawBodyByteLength: 0,
    parsedBody: null,
    body: null,
    authFieldLocations: { inHeaders: [], inQuery: [], inBody: [] },
    statusCode: null,
    responseStatus: null,
    responseBody: null,
    durationMs: null,
  };
}

function safeFormatValue(value) {
  if (typeof value === 'string') {
    return value;
  }

  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '[unserializable]';
  }
}

function printLogEntry(entry) {
  try {
    const lines = [
      '============================================================',
      `[${entry.timestamp}] ${entry.method} ${entry.url}`,
      `Endpoint       : ${entry.endpoint}`,
      `Client IP      : ${entry.clientIp}`,
      `Device SN      : ${entry.deviceSerial || '(not provided)'}`,
      `Content-Type   : ${entry.contentType}`,
      `Status         : ${entry.statusCode ?? 'pending'} (${entry.durationMs ?? 0}ms)`,
      `Auth Keys Seen : ${safeFormatValue(entry.authFieldLocations)}`,
      `Headers        : ${safeFormatValue(entry.headers)}`,
      `Query Params   : ${safeFormatValue(entry.query)}`,
      `Raw Body (${entry.rawBodyByteLength}B): ${safeFormatValue(entry.rawBody)}`,
      `Request Body   : ${safeFormatValue(entry.parsedBody)}`,
      `Response Body  : ${safeFormatValue(entry.responseBody)}`,
      '============================================================',
    ];

    console.log(lines.join('\n'));
  } catch (error) {
    console.error(`[LOGGER_ERROR] Failed to write request log: ${error.message}`);
  }
}

function captureResponseBody(res, entry) {
  try {
    const originalJson = res.json.bind(res);
    const originalSend = res.send.bind(res);
    let captured = false;

    const record = (payload) => {
      if (captured) {
        return;
      }
      captured = true;
      try {
        if (typeof payload === 'string') {
          try {
            entry.responseBody = redactBody(JSON.parse(payload));
          } catch {
            entry.responseBody = redactBody(payload);
          }
        } else {
          entry.responseBody = redactBody(payload);
        }
      } catch {
        entry.responseBody = '[unserializable response]';
      }
    };

    res.json = function patchedJson(body) {
      record(body);
      return originalJson(body);
    };

    res.send = function patchedSend(body) {
      record(body);
      return originalSend(body);
    };
  } catch (error) {
    console.error(`[LOGGER_ERROR] Failed to attach response capture hook: ${error.message}`);
  }
}

function createRequestLogger(options = {}) {
  const maxEntries = Number.isInteger(options.maxEntries) ? options.maxEntries : DEFAULT_MAX_LOGS;
  const shouldPrint = options.printToConsole !== false;
  const shouldLogRequest =
    typeof options.shouldLog === 'function' ? options.shouldLog : () => true;
  const onFinalize = typeof options.onFinalize === 'function' ? options.onFinalize : null;
  const entries = [];

  function middleware(req, res, next) {
    try {
      if (!shouldLogRequest(req)) {
        return next();
      }

      const startedAtMs = Date.now();
      const entry = buildLogEntry(req, startedAtMs);

      captureResponseBody(res, entry);

      // Expose sanitized diagnostic context to downstream routes without coupling response logic to logging.
      req.diagnosticContext = {
        requestId: entry.id,
        timestamp: entry.timestamp,
        method: entry.method,
        url: entry.url,
        endpoint: entry.endpoint,
        deviceSerial: entry.deviceSerial,
        clientIp: entry.clientIp,
      };

      entries.unshift(entry);
      if (entries.length > maxEntries) {
        entries.length = maxEntries;
      }

      let logged = false;
      const finalize = () => {
        if (logged) {
          return;
        }
        logged = true;

        try {
          const rawBuffer = Buffer.isBuffer(req.rawBodyBuffer) ? req.rawBodyBuffer : null;
          const sanitizedParsedBody = redactBody(req.body);
          entry.query = redactQuery(req.query);
          entry.deviceSerial = extractDeviceSerial(req.query);
          req.diagnosticContext.deviceSerial = entry.deviceSerial;
          entry.rawBodyByteLength = rawBuffer ? rawBuffer.length : 0;
          entry.rawBody = redactRawBodyBuffer(rawBuffer, req.headers && req.headers['content-type']);
          entry.parsedBody = sanitizedParsedBody;
          entry.body = sanitizedParsedBody;
          entry.authFieldLocations = detectAuthFieldLocations(
            req.headers,
            req.query,
            req.body,
            rawBuffer
          );
          entry.statusCode = res.statusCode;
          entry.responseStatus = res.statusCode;
          entry.durationMs = Math.max(0, Date.now() - startedAtMs);

          // Copy safe downstream outcome metadata set by auth/route layers (never raw secrets).
          if (req.diagnosticContext) {
            entry.authOutcome = req.diagnosticContext.authOutcome || null;
            entry.persistenceOutcome = req.diagnosticContext.persistenceOutcome || null;
            entry.eventId = req.diagnosticContext.eventId || null;
            entry.errorCategory = req.diagnosticContext.errorCategory || null;
          }

          if (onFinalize) {
            try {
              onFinalize({ ...entry });
            } catch (hookError) {
              console.error(`[LOGGER_ERROR] onFinalize hook error: ${hookError.message}`);
            }
          }

          if (shouldPrint) {
            printLogEntry(entry);
          }
        } catch (error) {
          console.error(`[LOGGER_ERROR] Failed to finalize request log: ${error.message}`);
        }
      };

      res.on('finish', finalize);
      res.on('close', finalize);
    } catch (error) {
      // Never allow logging errors to crash the server or block incoming requests.
      console.error(`[LOGGER_ERROR] Request logging middleware error: ${error.message}`);
    }

    return next();
  }

  function getLogs() {
    return entries.slice();
  }

  function clearLogs() {
    entries.length = 0;
  }

  return {
    middleware,
    getLogs,
    clearLogs,
    redactHeaders,
    redactQuery,
    redactBody,
    sanitizeUrlForLogging,
    extractDeviceSerial,
  };
}

module.exports = {
  createRequestLogger,
  redactHeaders,
  redactQuery,
  redactBody,
  sanitizeUrlForLogging,
  extractDeviceSerial,
};
