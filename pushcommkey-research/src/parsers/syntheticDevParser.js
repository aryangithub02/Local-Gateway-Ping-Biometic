'use strict';

const {
  BaseEventParser,
  FAILURE_CATEGORIES,
  createNormalizedEvent,
} = require('./eventParser');

const SYNTHETIC_FORMAT_MARKER = 'synthetic-dev-v1';

// Matches ISO-8601 timestamps or YYYY-MM-DD HH:mm:ss synthetic device timestamps.
const TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/;

function isValidTimestampString(value) {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (!TIMESTAMP_PATTERN.test(trimmed)) {
    return false;
  }
  const normalized = trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T');
  return !Number.isNaN(Date.parse(normalized));
}

function normalizeTimestampFormat(value) {
  const trimmed = String(value).trim();
  return trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T');
}

function isTextContentType(contentType) {
  if (!contentType) {
    return true;
  }
  const normalized = String(contentType).toLowerCase();
  return normalized.includes('text/') || normalized.includes('application/json');
}

/**
 * Deterministic development/test parser for documented synthetic fixtures ONLY.
 *
 * IMPORTANT:
 * This parser is NOT verified against physical eSSL firmware and MUST NOT be treated
 * as production-compatible. It exists to validate the Phase 4 worker pipeline end-to-end
 * until real device captures are available.
 *
 * Supported synthetic fixtures:
 * 1. Empty payloads (`payloadEncoding === 'empty'`): accepted as zero-record heartbeat.
 * 2. Synthetic tab-delimited UTF-8 lines (`tableName === 'ATTLOG'` or omitted with text/*):
 *    `employeeUserId\tattendanceTimestamp[\tattendanceStatus[\tverificationMethod[\tpunchType]]]`
 *    Missing optional columns remain null (never invented).
 * 3. Synthetic JSON payloads (`contentType` includes `application/json`):
 *    `{ format: 'synthetic-dev-v1', records: [{ employeeUserId, attendanceTimestamp, ... }] }`
 *    or a single synthetic object containing `employeeUserId` and `attendanceTimestamp`.
 *
 * Binary payloads and unrecognized table names return `canParse() === false` so the
 * registry preserves them as `PARSER_UNSUPPORTED` for manual inspection.
 */
class SyntheticDevEventParser extends BaseEventParser {
  constructor() {
    super(SYNTHETIC_FORMAT_MARKER);
  }

  canParse(event) {
    if (!event || typeof event !== 'object') {
      return false;
    }

    if (event.payloadEncoding === 'empty') {
      return true;
    }

    if (event.payloadEncoding !== 'utf8' || typeof event.rawPayload !== 'string') {
      return false;
    }

    if (!isTextContentType(event.contentType)) {
      return false;
    }

    const tableName = event.tableName ? String(event.tableName).toUpperCase() : null;
    if (tableName && tableName !== 'ATTLOG') {
      return false;
    }

    return true;
  }

  parse(event) {
    if (event.payloadEncoding === 'empty' || event.payloadBytes === 0 || !event.rawPayload) {
      return {
        ok: true,
        parserName: this.name,
        normalizedEvents: [],
        warnings: ['EMPTY_PAYLOAD'],
      };
    }

    const contentType = String(event.contentType || '').toLowerCase();
    if (contentType.includes('application/json')) {
      return this.parseJsonPayload(event);
    }

    return this.parseTabDelimitedPayload(event);
  }

  parseJsonPayload(event) {
    let parsed;
    try {
      parsed = JSON.parse(event.rawPayload);
    } catch (error) {
      return {
        ok: false,
        parserName: this.name,
        category: FAILURE_CATEGORIES.PARSER_MALFORMED,
        retryable: false,
        error: `Malformed JSON payload: ${error.message}`,
      };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        parserName: this.name,
        category: FAILURE_CATEGORIES.PARSER_MALFORMED,
        retryable: false,
        error: 'Synthetic JSON payload must be an object.',
      };
    }

    let rawRecords;
    if (parsed.format === SYNTHETIC_FORMAT_MARKER && Array.isArray(parsed.records)) {
      rawRecords = parsed.records;
    } else if (
      Object.prototype.hasOwnProperty.call(parsed, 'employeeUserId') ||
      Object.prototype.hasOwnProperty.call(parsed, 'attendanceTimestamp')
    ) {
      rawRecords = [parsed];
    } else {
      return {
        ok: false,
        parserName: this.name,
        category: FAILURE_CATEGORIES.PARSER_UNSUPPORTED,
        retryable: false,
        error: 'JSON payload does not match synthetic-dev-v1 structure.',
      };
    }

    const normalizedEvents = [];
    for (let i = 0; i < rawRecords.length; i += 1) {
      const rec = rawRecords[i];
      if (!rec || typeof rec !== 'object') {
        return {
          ok: false,
          parserName: this.name,
          category: FAILURE_CATEGORIES.PARSER_MALFORMED,
          retryable: false,
          error: `Synthetic JSON record at index ${i} must be an object.`,
        };
      }

      if (rec.employeeUserId === undefined || rec.employeeUserId === null || String(rec.employeeUserId).trim() === '') {
        return {
          ok: false,
          parserName: this.name,
          category: FAILURE_CATEGORIES.VALIDATION_ERROR,
          retryable: false,
          error: `Synthetic JSON record at index ${i} is missing employeeUserId.`,
        };
      }

      if (!isValidTimestampString(rec.attendanceTimestamp)) {
        return {
          ok: false,
          parserName: this.name,
          category: FAILURE_CATEGORIES.VALIDATION_ERROR,
          retryable: false,
          error: `Synthetic JSON record at index ${i} has missing or invalid attendanceTimestamp.`,
        };
      }

      normalizedEvents.push(
        createNormalizedEvent({
          deviceSerial: event.deviceSerial,
          deviceId: event.deviceId,
          employeeUserId: rec.employeeUserId,
          attendanceTimestamp: normalizeTimestampFormat(rec.attendanceTimestamp),
          verificationMethod: rec.verificationMethod ?? null,
          attendanceStatus: rec.attendanceStatus ?? null,
          punchType: rec.punchType ?? null,
          sourceEventId: event.id,
          sourcePayloadHash: event.payloadHash,
          sourcePayloadEncoding: event.payloadEncoding,
          parserName: this.name,
        })
      );
    }

    return {
      ok: true,
      parserName: this.name,
      normalizedEvents,
      warnings: [],
    };
  }

  parseTabDelimitedPayload(event) {
    const lines = event.rawPayload
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    if (lines.length === 0) {
      return {
        ok: true,
        parserName: this.name,
        normalizedEvents: [],
        warnings: ['EMPTY_PAYLOAD'],
      };
    }

    const normalizedEvents = [];
    for (let i = 0; i < lines.length; i += 1) {
      const parts = lines[i].split('\t').map((part) => part.trim());

      if (parts.length < 2) {
        return {
          ok: false,
          parserName: this.name,
          category: FAILURE_CATEGORIES.PARSER_MALFORMED,
          retryable: false,
          error: `Line ${i + 1} must contain at least employeeUserId and attendanceTimestamp separated by a tab.`,
        };
      }

      const employeeUserId = parts[0];
      const rawTimestamp = parts[1];
      if (!employeeUserId) {
        return {
          ok: false,
          parserName: this.name,
          category: FAILURE_CATEGORIES.VALIDATION_ERROR,
          retryable: false,
          error: `Line ${i + 1} is missing employeeUserId.`,
        };
      }

      if (!isValidTimestampString(rawTimestamp)) {
        return {
          ok: false,
          parserName: this.name,
          category: FAILURE_CATEGORIES.VALIDATION_ERROR,
          retryable: false,
          error: `Line ${i + 1} has invalid attendanceTimestamp "${rawTimestamp}".`,
        };
      }

      // Optional columns are strictly preserved as null when omitted or blank — never invented.
      const attendanceStatus = parts.length > 2 && parts[2] !== '' ? parts[2] : null;
      const verificationMethod = parts.length > 3 && parts[3] !== '' ? parts[3] : null;
      const punchType = parts.length > 4 && parts[4] !== '' ? parts[4] : null;

      normalizedEvents.push(
        createNormalizedEvent({
          deviceSerial: event.deviceSerial,
          deviceId: event.deviceId,
          employeeUserId,
          attendanceTimestamp: normalizeTimestampFormat(rawTimestamp),
          verificationMethod,
          attendanceStatus,
          punchType,
          sourceEventId: event.id,
          sourcePayloadHash: event.payloadHash,
          sourcePayloadEncoding: event.payloadEncoding,
          parserName: this.name,
        })
      );
    }

    return {
      ok: true,
      parserName: this.name,
      normalizedEvents,
      warnings: [],
    };
  }
}

module.exports = {
  SYNTHETIC_FORMAT_MARKER,
  SyntheticDevEventParser,
  isValidTimestampString,
};
