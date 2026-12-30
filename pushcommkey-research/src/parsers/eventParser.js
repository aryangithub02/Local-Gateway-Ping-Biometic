'use strict';

const NORMALIZED_EVENT_SCHEMA_VERSION = '1.0';

const FAILURE_CATEGORIES = Object.freeze({
  PARSER_UNSUPPORTED: 'PARSER_UNSUPPORTED',
  PARSER_MALFORMED: 'PARSER_MALFORMED',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  TRANSIENT_ERROR: 'TRANSIENT_ERROR',
  STALE_LOCK_TIMEOUT: 'STALE_LOCK_TIMEOUT',
  STORAGE_ERROR: 'STORAGE_ERROR',
  PROCESSING_ERROR: 'PROCESSING_ERROR',
});

function toNullableString(value) {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = String(value).trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * Normalize an attendance/device event record WITHOUT inventing missing values.
 * Unavailable fields are explicitly represented as null.
 */
function createNormalizedEvent(fields = {}) {
  return {
    schemaVersion: NORMALIZED_EVENT_SCHEMA_VERSION,
    deviceSerial: toNullableString(fields.deviceSerial),
    deviceId: toNullableString(fields.deviceId),
    employeeUserId: toNullableString(fields.employeeUserId),
    attendanceTimestamp: toNullableString(fields.attendanceTimestamp),
    verificationMethod: toNullableString(fields.verificationMethod),
    attendanceStatus: toNullableString(fields.attendanceStatus),
    punchType: toNullableString(fields.punchType),
    sourceEventId: toNullableString(fields.sourceEventId),
    sourcePayloadHash: toNullableString(fields.sourcePayloadHash),
    sourcePayloadEncoding: toNullableString(fields.sourcePayloadEncoding) || 'empty',
    parserName: toNullableString(fields.parserName),
  };
}

/**
 * Validate a normalized event before marking processing as succeeded.
 * Never fabricates missing timestamps, user IDs, verification methods, or punch types.
 */
function validateNormalizedEvent(record) {
  if (!record || typeof record !== 'object') {
    return { valid: false, error: 'Normalized event record must be an object.' };
  }
  if (!record.sourceEventId) {
    return { valid: false, error: 'Normalized event is missing sourceEventId reference.' };
  }
  if (!record.employeeUserId) {
    return { valid: false, error: 'Normalized event is missing required employeeUserId.' };
  }
  if (!record.attendanceTimestamp) {
    return { valid: false, error: 'Normalized event is missing required attendanceTimestamp.' };
  }

  const parsedTime = Date.parse(record.attendanceTimestamp);
  if (Number.isNaN(parsedTime)) {
    return {
      valid: false,
      error: `Normalized event has invalid attendanceTimestamp "${record.attendanceTimestamp}".`,
    };
  }

  return { valid: true, error: null };
}

/**
 * Abstract base class for pluggable event parsers.
 * Future verified eSSL protocol parsers implement this contract without altering the worker or repository.
 */
class BaseEventParser {
  constructor(name) {
    if (!name || typeof name !== 'string' || name.trim() === '') {
      throw new Error('Event parser requires a non-empty name.');
    }
    this.name = name.trim();
  }

  // eslint-disable-next-line no-unused-vars
  canParse(_event) {
    return false;
  }

  // eslint-disable-next-line no-unused-vars
  parse(_event) {
    throw new Error(`Parser "${this.name}" must implement parse(event).`);
  }
}

/**
 * Ordered registry that dispatches persisted ADMS events to the first compatible parser.
 * Unrecognized payloads are NEVER silently dropped — they return a structured non-retryable failure
 * so the original raw payload stays preserved in SQLite for inspection.
 */
class EventParserRegistry {
  constructor(parsers = []) {
    this.parsers = [];
    for (const parser of parsers) {
      this.register(parser);
    }
  }

  register(parser) {
    if (!parser || typeof parser.canParse !== 'function' || typeof parser.parse !== 'function') {
      throw new Error('Registered parser must implement canParse(event) and parse(event).');
    }
    this.parsers.push(parser);
    return this;
  }

  listParsers() {
    return this.parsers.map((p) => p.name);
  }

  findParser(event) {
    for (const parser of this.parsers) {
      if (parser.canParse(event)) {
        return parser;
      }
    }
    return null;
  }

  parse(event) {
    const parser = this.findParser(event);
    if (!parser) {
      return {
        ok: false,
        parserName: 'none',
        category: FAILURE_CATEGORIES.PARSER_UNSUPPORTED,
        retryable: false,
        error: `No registered parser supports payload (encoding=${event.payloadEncoding}, table=${event.tableName || 'none'}, contentType=${event.contentType || 'none'}).`,
        normalizedEvents: [],
        warnings: [],
      };
    }

    const result = parser.parse(event);
    if (!result || typeof result !== 'object') {
      return {
        ok: false,
        parserName: parser.name,
        category: FAILURE_CATEGORIES.PROCESSING_ERROR,
        retryable: false,
        error: `Parser "${parser.name}" returned an invalid result.`,
        normalizedEvents: [],
        warnings: [],
      };
    }

    if (!result.ok) {
      return {
        ok: false,
        parserName: result.parserName || parser.name,
        category: result.category || FAILURE_CATEGORIES.PARSER_MALFORMED,
        retryable: Boolean(result.retryable),
        error: result.error || `Parser "${parser.name}" failed to parse event payload.`,
        normalizedEvents: [],
        warnings: Array.isArray(result.warnings) ? result.warnings : [],
      };
    }

    const normalizedEvents = Array.isArray(result.normalizedEvents) ? result.normalizedEvents : [];
    for (let i = 0; i < normalizedEvents.length; i += 1) {
      const validation = validateNormalizedEvent(normalizedEvents[i]);
      if (!validation.valid) {
        return {
          ok: false,
          parserName: result.parserName || parser.name,
          category: FAILURE_CATEGORIES.VALIDATION_ERROR,
          retryable: false,
          error: `Record ${i + 1} validation failed: ${validation.error}`,
          normalizedEvents: [],
          warnings: Array.isArray(result.warnings) ? result.warnings : [],
        };
      }
    }

    return {
      ok: true,
      parserName: result.parserName || parser.name,
      category: null,
      retryable: false,
      error: null,
      normalizedEvents,
      warnings: Array.isArray(result.warnings) ? result.warnings : [],
    };
  }
}

module.exports = {
  NORMALIZED_EVENT_SCHEMA_VERSION,
  FAILURE_CATEGORIES,
  createNormalizedEvent,
  validateNormalizedEvent,
  BaseEventParser,
  EventParserRegistry,
};
