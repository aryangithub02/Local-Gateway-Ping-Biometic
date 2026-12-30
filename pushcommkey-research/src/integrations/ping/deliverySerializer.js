'use strict';

const OUTBOUND_SCHEMA_VERSION = '1.0';

const FORBIDDEN_OUTBOUND_KEYS = new Set([
  'rawpayload',
  'raw_payload',
  'pushcommkey',
  'push_comm_key',
  'push-comm-key',
  'keyhash',
  'key_hash',
  'keysalt',
  'key_salt',
  'authorization',
  'queryparams',
  'query_params',
]);

const DEFAULT_FIELD_MAP = Object.freeze({
  schemaVersion: 'schemaVersion',
  eventId: 'eventId',
  deviceSerial: 'deviceSerial',
  employeeIdentifier: 'employeeIdentifier',
  attendanceTimestamp: 'attendanceTimestamp',
  verificationMethod: 'verificationMethod',
  attendanceStatus: 'attendanceStatus',
  receivedAt: 'receivedAt',
  records: 'records',
});

/**
 * Derive a deterministic idempotency key from the gateway event ID.
 * Sending the exact same key on every retry lets Ping deduplicate at-least-once deliveries.
 */
function deriveIdempotencyKey(eventId) {
  if (!eventId || typeof eventId !== 'string' || eventId.trim() === '') {
    throw new Error('Cannot derive idempotency key without a non-empty eventId.');
  }
  return `gw-evt-${eventId.trim()}`;
}

function nullableOrString(value) {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = String(value).trim();
  return trimmed === '' ? null : trimmed;
}

function assertNoForbiddenKeys(obj, path = 'payload') {
  if (!obj || typeof obj !== 'object') {
    return;
  }
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i += 1) {
      assertNoForbiddenKeys(obj[i], `${path}[${i}]`);
    }
    return;
  }
  for (const [key, value] of Object.entries(obj)) {
    if (FORBIDDEN_OUTBOUND_KEYS.has(key.toLowerCase())) {
      throw new Error(`Outbound payload contains forbidden sensitive/raw field "${path}.${key}".`);
    }
    if (value && typeof value === 'object') {
      assertNoForbiddenKeys(value, `${path}.${key}`);
    }
  }
}

/**
 * Validate a serialized outbound payload before HTTP transmission.
 */
function validateOutboundPayload(payload, fieldMap = DEFAULT_FIELD_MAP) {
  const keys = { ...DEFAULT_FIELD_MAP, ...(fieldMap || {}) };
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, error: 'Outbound payload must be a plain object.' };
  }

  try {
    assertNoForbiddenKeys(payload);
  } catch (error) {
    return { valid: false, error: error.message };
  }

  const schemaVersion = payload[keys.schemaVersion];
  const eventId = payload[keys.eventId];
  const receivedAt = payload[keys.receivedAt];

  if (!schemaVersion || typeof schemaVersion !== 'string') {
    return { valid: false, error: `Missing required outbound field "${keys.schemaVersion}".` };
  }
  if (!eventId || typeof eventId !== 'string' || eventId.trim() === '') {
    return { valid: false, error: `Missing required outbound field "${keys.eventId}".` };
  }
  if (!receivedAt || Number.isNaN(Date.parse(String(receivedAt)))) {
    return { valid: false, error: `Invalid or missing outbound timestamp "${keys.receivedAt}".` };
  }

  const hasSingleTimestamp = payload[keys.attendanceTimestamp] !== null && payload[keys.attendanceTimestamp] !== undefined;
  if (hasSingleTimestamp && Number.isNaN(Date.parse(String(payload[keys.attendanceTimestamp])))) {
    return { valid: false, error: `Invalid outbound "${keys.attendanceTimestamp}" timestamp.` };
  }

  if (Array.isArray(payload[keys.records])) {
    for (let i = 0; i < payload[keys.records].length; i += 1) {
      const rec = payload[keys.records][i];
      if (!rec || typeof rec !== 'object') {
        return { valid: false, error: `Outbound record at index ${i} must be an object.` };
      }
      const ts = rec[keys.attendanceTimestamp];
      if (ts !== null && ts !== undefined && Number.isNaN(Date.parse(String(ts)))) {
        return { valid: false, error: `Invalid "${keys.attendanceTimestamp}" on record ${i}.` };
      }
    }
  }

  return { valid: true, error: null };
}

/**
 * Serialize a locally PROCESSED gateway event into a stable outbound Ping payload.
 *
 * Rules:
 * - Reads ONLY from `event.normalizedEvents`, never from `event.rawPayload`.
 * - Preserves `null` for unavailable fields; never invents employee IDs or timestamps.
 * - Never includes PushCommKey credentials, credential hashes, or raw payloads.
 * - Uses configurable field mapping so the schema can adapt once Ping's real contract is verified.
 */
function serializeEventForPing(event, options = {}) {
  if (!event || typeof event !== 'object') {
    throw new Error('serializeEventForPing requires a persisted event object.');
  }

  if (event.status !== 'PROCESSED') {
    throw new Error(
      `Only PROCESSED events can be serialized for delivery (current status: ${event.status}).`
    );
  }

  const normalized = Array.isArray(event.normalizedEvents) ? event.normalizedEvents : [];
  if (normalized.length === 0) {
    throw new Error(
      `Event "${event.id}" has no normalized attendance records eligible for Ping delivery.`
    );
  }

  const keys = { ...DEFAULT_FIELD_MAP, ...(options.fieldMap || {}) };
  const schemaVersion = options.schemaVersion || OUTBOUND_SCHEMA_VERSION;
  const eventId = nullableOrString(event.id);
  const receivedAt = nullableOrString(event.receivedAt);
  const idempotencyKey = deriveIdempotencyKey(eventId);

  let payload;
  if (normalized.length === 1) {
    const rec = normalized[0];
    payload = {
      [keys.schemaVersion]: schemaVersion,
      [keys.eventId]: eventId,
      [keys.deviceSerial]: nullableOrString(rec.deviceSerial ?? event.deviceSerial),
      [keys.employeeIdentifier]: nullableOrString(rec.employeeUserId),
      [keys.attendanceTimestamp]: nullableOrString(rec.attendanceTimestamp),
      [keys.verificationMethod]: nullableOrString(rec.verificationMethod),
      [keys.attendanceStatus]: nullableOrString(rec.attendanceStatus),
      [keys.receivedAt]: receivedAt,
    };
  } else {
    payload = {
      [keys.schemaVersion]: schemaVersion,
      [keys.eventId]: eventId,
      [keys.deviceSerial]: nullableOrString(event.deviceSerial),
      [keys.employeeIdentifier]: null,
      [keys.attendanceTimestamp]: null,
      [keys.verificationMethod]: null,
      [keys.attendanceStatus]: null,
      [keys.receivedAt]: receivedAt,
      [keys.records]: normalized.map((rec, index) => ({
        recordId: `${eventId}:${index}`,
        [keys.employeeIdentifier]: nullableOrString(rec.employeeUserId),
        [keys.attendanceTimestamp]: nullableOrString(rec.attendanceTimestamp),
        [keys.verificationMethod]: nullableOrString(rec.verificationMethod),
        [keys.attendanceStatus]: nullableOrString(rec.attendanceStatus),
      })),
    };
  }

  const validation = validateOutboundPayload(payload, keys);
  if (!validation.valid) {
    throw new Error(`Outbound payload validation failed: ${validation.error}`);
  }

  return {
    idempotencyKey,
    payload,
  };
}

module.exports = {
  OUTBOUND_SCHEMA_VERSION,
  DEFAULT_FIELD_MAP,
  deriveIdempotencyKey,
  serializeEventForPing,
  validateOutboundPayload,
};
