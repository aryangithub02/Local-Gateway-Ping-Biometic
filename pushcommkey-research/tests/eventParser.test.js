'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  NORMALIZED_EVENT_SCHEMA_VERSION,
  FAILURE_CATEGORIES,
  BaseEventParser,
  EventParserRegistry,
} = require('../src/parsers/eventParser');
const {
  SYNTHETIC_FORMAT_MARKER,
  SyntheticDevEventParser,
} = require('../src/parsers/syntheticDevParser');

function makeEvent(overrides = {}) {
  return {
    id: 'evt-test-001',
    deviceSerial: 'SN-TEST-01',
    deviceId: 'SN-TEST-01',
    endpoint: '/iclock/cdata',
    tableName: 'ATTLOG',
    contentType: 'text/plain',
    payloadEncoding: 'utf8',
    payloadBytes: 32,
    payloadHash: 'abc123',
    rawPayload: '101\t2026-12-30 09:15:22\t0\t1\tin',
    ...overrides,
  };
}

test('parses valid synthetic tab-delimited records and preserves raw payload metadata', () => {
  const registry = new EventParserRegistry([new SyntheticDevEventParser()]);
  const event = makeEvent({
    rawPayload: '101\t2026-12-30 09:15:22\t0\t1\tin\n102\t2026-12-30 09:16:00\t1\t15\tout',
  });

  const result = registry.parse(event);
  assert.equal(result.ok, true);
  assert.equal(result.parserName, SYNTHETIC_FORMAT_MARKER);
  assert.equal(result.normalizedEvents.length, 2);

  const first = result.normalizedEvents[0];
  assert.equal(first.schemaVersion, NORMALIZED_EVENT_SCHEMA_VERSION);
  assert.equal(first.deviceSerial, 'SN-TEST-01');
  assert.equal(first.deviceId, 'SN-TEST-01');
  assert.equal(first.employeeUserId, '101');
  assert.equal(first.attendanceTimestamp, '2026-12-30T09:15:22');
  assert.equal(first.attendanceStatus, '0');
  assert.equal(first.verificationMethod, '1');
  assert.equal(first.punchType, 'in');
  assert.equal(first.sourceEventId, 'evt-test-001');
  assert.equal(first.sourcePayloadHash, 'abc123');
});

test('keeps unavailable optional fields strictly null instead of inventing values', () => {
  const registry = new EventParserRegistry([new SyntheticDevEventParser()]);
  const event = makeEvent({
    deviceId: null,
    rawPayload: '501\t2026-12-30 10:00:00',
  });

  const result = registry.parse(event);
  assert.equal(result.ok, true);
  assert.equal(result.normalizedEvents.length, 1);

  const rec = result.normalizedEvents[0];
  assert.equal(rec.deviceId, null);
  assert.equal(rec.employeeUserId, '501');
  assert.equal(rec.attendanceTimestamp, '2026-12-30T10:00:00');
  assert.equal(rec.attendanceStatus, null);
  assert.equal(rec.verificationMethod, null);
  assert.equal(rec.punchType, null);
});

test('parses valid synthetic JSON fixtures and handles empty heartbeats', () => {
  const registry = new EventParserRegistry([new SyntheticDevEventParser()]);

  const jsonEvent = makeEvent({
    contentType: 'application/json',
    rawPayload: JSON.stringify({
      format: SYNTHETIC_FORMAT_MARKER,
      records: [
        { employeeUserId: 'E-900', attendanceTimestamp: '2026-12-30T11:22:33Z' },
      ],
    }),
  });
  const jsonResult = registry.parse(jsonEvent);
  assert.equal(jsonResult.ok, true);
  assert.equal(jsonResult.normalizedEvents.length, 1);
  assert.equal(jsonResult.normalizedEvents[0].employeeUserId, 'E-900');
  assert.equal(jsonResult.normalizedEvents[0].verificationMethod, null);
  assert.equal(jsonResult.normalizedEvents[0].punchType, null);

  const emptyEvent = makeEvent({
    payloadEncoding: 'empty',
    payloadBytes: 0,
    payloadHash: null,
    rawPayload: null,
  });
  const emptyResult = registry.parse(emptyEvent);
  assert.equal(emptyResult.ok, true);
  assert.deepEqual(emptyResult.normalizedEvents, []);
  assert.deepEqual(emptyResult.warnings, ['EMPTY_PAYLOAD']);
});

test('rejects malformed records safely as non-retryable failures', () => {
  const registry = new EventParserRegistry([new SyntheticDevEventParser()]);

  const badLine = registry.parse(makeEvent({ rawPayload: 'only-one-column' }));
  assert.equal(badLine.ok, false);
  assert.equal(badLine.category, FAILURE_CATEGORIES.PARSER_MALFORMED);
  assert.equal(badLine.retryable, false);

  const badTimestamp = registry.parse(makeEvent({ rawPayload: '101\tnot-a-timestamp' }));
  assert.equal(badTimestamp.ok, false);
  assert.equal(badTimestamp.category, FAILURE_CATEGORIES.VALIDATION_ERROR);
  assert.equal(badTimestamp.retryable, false);

  const badJson = registry.parse(
    makeEvent({ contentType: 'application/json', rawPayload: '{broken' })
  );
  assert.equal(badJson.ok, false);
  assert.equal(badJson.category, FAILURE_CATEGORIES.PARSER_MALFORMED);
  assert.equal(badJson.retryable, false);
});

test('reports unsupported formats without silently discarding records and allows pluggable parsers', () => {
  const registry = new EventParserRegistry([new SyntheticDevEventParser()]);

  const binaryEvent = makeEvent({
    payloadEncoding: 'base64',
    contentType: 'application/octet-stream',
    rawPayload: Buffer.from([1, 2, 3, 4]).toString('base64'),
  });
  const unsupportedBinary = registry.parse(binaryEvent);
  assert.equal(unsupportedBinary.ok, false);
  assert.equal(unsupportedBinary.category, FAILURE_CATEGORIES.PARSER_UNSUPPORTED);
  assert.equal(unsupportedBinary.retryable, false);
  assert.equal(unsupportedBinary.parserName, 'none');

  const unknownTable = registry.parse(makeEvent({ tableName: 'CUSTOM_UNKNOWN_TABLE' }));
  assert.equal(unknownTable.ok, false);
  assert.equal(unknownTable.category, FAILURE_CATEGORIES.PARSER_UNSUPPORTED);

  // Registering a custom parser handles that format without modifying registry internals or worker.
  class CustomTableParser extends BaseEventParser {
    constructor() {
      super('custom-table-v1');
    }

    canParse(event) {
      return event.tableName === 'CUSTOM_UNKNOWN_TABLE';
    }

    parse(event) {
      return {
        ok: true,
        parserName: this.name,
        normalizedEvents: [
          {
            schemaVersion: NORMALIZED_EVENT_SCHEMA_VERSION,
            deviceSerial: event.deviceSerial,
            deviceId: event.deviceId,
            employeeUserId: '777',
            attendanceTimestamp: '2026-12-30T12:00:00Z',
            verificationMethod: null,
            attendanceStatus: null,
            punchType: null,
            sourceEventId: event.id,
            sourcePayloadHash: event.payloadHash,
            sourcePayloadEncoding: event.payloadEncoding,
            parserName: this.name,
          },
        ],
      };
    }
  }

  registry.register(new CustomTableParser());
  const handled = registry.parse(makeEvent({ tableName: 'CUSTOM_UNKNOWN_TABLE' }));
  assert.equal(handled.ok, true);
  assert.equal(handled.parserName, 'custom-table-v1');
  assert.equal(handled.normalizedEvents[0].employeeUserId, '777');
});
