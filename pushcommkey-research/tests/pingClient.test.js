'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildConfig } = require('../src/config/config');
const {
  OUTBOUND_SCHEMA_VERSION,
  deriveIdempotencyKey,
  serializeEventForPing,
  validateOutboundPayload,
} = require('../src/integrations/ping/deliverySerializer');
const {
  DELIVERY_ERROR_CATEGORIES,
  PingApiClient,
  parseRetryAfterMs,
} = require('../src/integrations/ping/pingClient');
const { MockPingServer } = require('../src/integrations/ping/mockPingServer');

function makeProcessedEvent(overrides = {}) {
  return {
    id: 'evt-ping-001',
    status: 'PROCESSED',
    deviceSerial: 'SN-PING-01',
    receivedAt: '2026-12-30T10:00:00.000Z',
    rawPayload: 'RAW-DEVICE-LINE-DO-NOT-SEND',
    normalizedEvents: [
      {
        deviceSerial: 'SN-PING-01',
        employeeUserId: 'EMP-101',
        attendanceTimestamp: '2026-12-30T09:59:58',
        verificationMethod: '1',
        attendanceStatus: '0',
      },
    ],
    ...overrides,
  };
}

test('enforces HTTPS and disables mock mode in production config and client', () => {
  assert.throws(
    () =>
      buildConfig({
        NODE_ENV: 'production',
        PING_API_MODE: 'mock',
        PING_API_ENABLED: 'true',
        PING_API_BASE_URL: 'https://ping.example.com',
      }),
    /cannot be "mock"/
  );

  assert.throws(
    () =>
      buildConfig({
        NODE_ENV: 'production',
        PING_API_MODE: 'https',
        PING_API_ENABLED: 'true',
        PING_API_BASE_URL: 'http://ping.example.com',
      }),
    /must use https:\/\//
  );

  assert.throws(
    () =>
      buildConfig({
        NODE_ENV: 'test',
        PING_API_ENABLED: 'false',
        PING_WORKER_ENABLED: 'true',
      }),
    /PING_API_ENABLED must be true/
  );

  assert.throws(
    () => new MockPingServer({ nodeEnv: 'production' }),
    /disabled in production/
  );

  assert.throws(
    () =>
      new PingApiClient({
        baseUrl: 'http://ping.example.com',
        mode: 'https',
        isProduction: true,
      }),
    /https:\/\//
  );
});

test('serializes normalized events cleanly without raw payloads, secrets, or invented fields', () => {
  const evt = makeProcessedEvent({
    normalizedEvents: [
      {
        deviceSerial: 'SN-PING-01',
        employeeUserId: 'EMP-202',
        attendanceTimestamp: '2026-12-30T10:05:00',
        verificationMethod: null,
        attendanceStatus: null,
      },
    ],
  });

  const { idempotencyKey, payload } = serializeEventForPing(evt);
  assert.equal(idempotencyKey, deriveIdempotencyKey('evt-ping-001'));
  assert.deepEqual(payload, {
    schemaVersion: OUTBOUND_SCHEMA_VERSION,
    eventId: 'evt-ping-001',
    deviceSerial: 'SN-PING-01',
    employeeIdentifier: 'EMP-202',
    attendanceTimestamp: '2026-12-30T10:05:00',
    verificationMethod: null,
    attendanceStatus: null,
    receivedAt: '2026-12-30T10:00:00.000Z',
  });
  assert.equal(JSON.stringify(payload).includes('RAW-DEVICE-LINE-DO-NOT-SEND'), false);

  // Rejects unprocessed events.
  assert.throws(
    () => serializeEventForPing(makeProcessedEvent({ status: 'PENDING_PROCESSING' })),
    /Only PROCESSED events/
  );

  // Validator rejects forbidden sensitive/raw fields.
  const bad = validateOutboundPayload({
    ...payload,
    pushCommKey: 'secret',
  });
  assert.equal(bad.valid, false);
});

test('parses Retry-After header in both seconds and HTTP-date formats', () => {
  const now = Date.parse('2026-12-30T12:00:00.000Z');
  assert.equal(parseRetryAfterMs('5', now), 5000);
  assert.equal(parseRetryAfterMs('Wed, 30 Dec 2026 12:00:12 GMT', now), 12000);
  assert.equal(parseRetryAfterMs('invalid-value', now), null);
});

test('PingApiClient handles success, duplicates, auth, validation, 429, 500, timeout, malformed, contract mismatch, and network errors', async () => {
  const mock = new MockPingServer({ nodeEnv: 'test', expectedToken: 'secret-token-xyz' });
  const baseUrl = await mock.start();

  try {
    const client = new PingApiClient({
      baseUrl,
      mode: 'mock',
      token: 'secret-token-xyz',
      timeoutMs: 120,
    });
    const serialized = serializeEventForPing(makeProcessedEvent());

    // 1. Successful acceptance
    const ok = await client.sendEvent(serialized);
    assert.equal(ok.ok, true);
    assert.equal(ok.httpStatus, 202);
    assert.equal(ok.duplicate, false);
    assert.ok(ok.reference);
    assert.equal(mock.getReceivedEvents().length, 1);
    assert.deepEqual(mock.getIdempotencyKeys(), [serialized.idempotencyKey]);

    // 2. Duplicate acceptance via stable idempotency key
    const dup = await client.sendEvent(serialized);
    assert.equal(dup.ok, true);
    assert.equal(dup.httpStatus, 200);
    assert.equal(dup.duplicate, true);
    assert.equal(dup.reference, ok.reference);
    assert.equal(mock.getReceivedEvents().length, 1);

    // 3. Invalid authentication (401)
    const badAuthClient = new PingApiClient({
      baseUrl,
      mode: 'mock',
      token: 'wrong-token-abc',
      timeoutMs: 120,
    });
    const authFail = await badAuthClient.sendEvent(serialized);
    assert.equal(authFail.ok, false);
    assert.equal(authFail.httpStatus, 401);
    assert.equal(authFail.retryable, false);
    assert.equal(authFail.category, DELIVERY_ERROR_CATEGORIES.AUTH_FAILED);
    assert.equal(JSON.stringify(authFail).includes('wrong-token-abc'), false);

    // 4. Validation error (400)
    mock.setMode('validation_error');
    const valFail = await client.sendEvent(serialized);
    assert.equal(valFail.ok, false);
    assert.equal(valFail.httpStatus, 400);
    assert.equal(valFail.retryable, false);
    assert.equal(valFail.category, DELIVERY_ERROR_CATEGORIES.VALIDATION_FAILED);

    // 5. Rate limited (429) with Retry-After
    mock.setMode('rate_limit', { retryAfter: 7 });
    const rateFail = await client.sendEvent(serialized);
    assert.equal(rateFail.ok, false);
    assert.equal(rateFail.httpStatus, 429);
    assert.equal(rateFail.retryable, true);
    assert.equal(rateFail.category, DELIVERY_ERROR_CATEGORIES.RATE_LIMITED);
    assert.equal(rateFail.retryAfterMs, 7000);

    // 6. Server error (500)
    mock.setMode('server_error');
    const srvFail = await client.sendEvent(serialized);
    assert.equal(srvFail.ok, false);
    assert.equal(srvFail.httpStatus, 500);
    assert.equal(srvFail.retryable, true);
    assert.equal(srvFail.category, DELIVERY_ERROR_CATEGORIES.SERVER_ERROR);

    // 7. Malformed response on HTTP 200
    mock.setMode('malformed_response');
    const malformed = await client.sendEvent(serialized);
    assert.equal(malformed.ok, false);
    assert.equal(malformed.httpStatus, 200);
    assert.equal(malformed.retryable, true);
    assert.equal(malformed.category, DELIVERY_ERROR_CATEGORIES.MALFORMED_RESPONSE);

    // 8. HTTP 200 missing contract persistence confirmation
    mock.setMode('missing_acceptance');
    const mismatch = await client.sendEvent(serialized);
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.httpStatus, 200);
    assert.equal(mismatch.retryable, false);
    assert.equal(mismatch.category, DELIVERY_ERROR_CATEGORIES.CONTRACT_MISMATCH);

    // 9. Timeout
    mock.setMode('timeout', { delayMs: 250 });
    const timeout = await client.sendEvent(serialized);
    assert.equal(timeout.ok, false);
    assert.equal(timeout.retryable, true);
    assert.equal(timeout.category, DELIVERY_ERROR_CATEGORIES.TIMEOUT);

    // 10. Network connection drop
    mock.setMode('network_error');
    const netFail = await client.sendEvent(serialized);
    assert.equal(netFail.ok, false);
    assert.equal(netFail.retryable, true);
    assert.equal(netFail.category, DELIVERY_ERROR_CATEGORIES.NETWORK_ERROR);
  } finally {
    await mock.stop();
  }
});
