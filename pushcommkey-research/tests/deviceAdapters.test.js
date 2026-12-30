'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { createApp } = require('../src/server');
const { buildConfig } = require('../src/config/config');
const { BaseDeviceAdapter } = require('../src/devices/deviceAdapter');
const { DeviceAdapterRegistry } = require('../src/devices/deviceRegistry');
const { DeviceManager } = require('../src/devices/deviceManager');
const { AdmsDeviceAdapter } = require('../src/devices/adapters/admsDeviceAdapter');
const { TcpDeviceAdapter } = require('../src/devices/adapters/tcpDeviceAdapter');
const {
  createDefaultEventParserRegistry,
  registerDeviceParser,
} = require('../src/devices/parsers/devicePayloadParser');
const {
  BaseEventParser,
  FAILURE_CATEGORIES,
  createNormalizedEvent,
} = require('../src/parsers/eventParser');
const { DEVICE_CAPABILITIES, DEVICE_STATUSES } = require('../src/devices/schemas/deviceConfiguration');
const { createDatabaseConnection } = require('../src/database/connection');
const { initializeDatabase } = require('../src/database/initialize');
const { DeviceRegistrationService } = require('../src/devices/services/deviceRegistrationService');

function startTestServer(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function requestJson(url, options = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method: options.method || 'GET',
        headers: options.headers || {},
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          let body = data;
          try {
            body = JSON.parse(data);
          } catch {
            // Leave raw text as-is.
          }
          resolve({ statusCode: res.statusCode, headers: res.headers, body });
        });
      }
    );
    req.on('error', reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

test('DeviceAdapterRegistry registers adapters, selects by protocol, rejects unsupported, and exposes UNKNOWN verification status', () => {
  const adms = new AdmsDeviceAdapter();
  const tcp = new TcpDeviceAdapter({ logEvents: false });
  const registry = new DeviceAdapterRegistry([adms, tcp]);

  assert.equal(registry.hasAdapter('adms'), true);
  assert.equal(registry.hasAdapter('TCP'), true);
  assert.equal(registry.hasAdapter('mqtt'), false);

  const selected = registry.getAdapter('ADMS');
  assert.equal(selected.protocol, 'adms');
  assert.equal(selected.getProtocolCapabilities().verificationStatus, 'UNKNOWN');
  assert.equal(selected.hasCapability(DEVICE_CAPABILITIES.ADMS_PUSH), true);
  assert.equal(selected.hasCapability(DEVICE_CAPABILITIES.TCP_PULL), false);

  assert.equal(tcp.getProtocolCapabilities().verificationStatus, 'UNKNOWN');
  assert.equal(tcp.hasCapability(DEVICE_CAPABILITIES.TCP_PULL), true);

  assert.throws(() => registry.getAdapter('unsupported'), /Unsupported device protocol adapter/);

  const bare = new BaseDeviceAdapter({ protocol: 'custom' });
  assert.throws(() => bare.identifyDevice({}), /NOT_SUPPORTED/);
  assert.throws(() => bare.parseDevicePayload({}), /NOT_SUPPORTED/);
});

test('registerDeviceParser extends central EventParserRegistry without dropping synthetic parser or raw failure handling', () => {
  class MultiRecordTestParser extends BaseEventParser {
    constructor() {
      super('test-multi-record-v1');
    }

    canParse(event) {
      return event.tableName === 'TEST_MULTI';
    }

    parse(event) {
      const lines = String(event.rawPayloadText || '')
        .trim()
        .split('\n')
        .filter(Boolean);
      if (lines.length === 0) {
        return {
          ok: false,
          category: FAILURE_CATEGORIES.PARSER_MALFORMED,
          retryable: false,
          error: 'Empty test payload',
        };
      }
      const normalizedEvents = lines.map((line) => {
        const [employeeUserId, attendanceTimestamp] = line.split(',');
        return createNormalizedEvent({
          deviceSerial: event.deviceSerial,
          employeeUserId,
          attendanceTimestamp,
          sourceEventId: event.id,
          sourcePayloadHash: event.payloadHash,
          sourcePayloadEncoding: event.payloadEncoding,
          parserName: this.name,
        });
      });
      return { ok: true, normalizedEvents };
    }
  }

  const registry = createDefaultEventParserRegistry();
  assert.deepEqual(registry.listParsers(), ['synthetic-dev-v1']);

  const customParser = new MultiRecordTestParser();
  registerDeviceParser(registry, customParser, {
    protocol: 'adms',
    manufacturer: 'test',
    model: 'fixture-multi',
    verificationStatus: 'UNKNOWN',
  });
  assert.deepEqual(registry.listParsers(), ['synthetic-dev-v1', 'test-multi-record-v1']);
  assert.equal(customParser.deviceMetadata.verificationStatus, 'UNKNOWN');

  const admsAdapter = new AdmsDeviceAdapter({ parserRegistry: registry });
  const multiResult = admsAdapter.parseDevicePayload({
    id: 'evt-multi-1',
    deviceSerial: 'SN-MULTI-1',
    tableName: 'TEST_MULTI',
    payloadEncoding: 'utf8',
    payloadHash: 'hash-multi',
    rawPayloadText: 'EMP100,2026-01-01T09:00:00Z\nEMP101,2026-01-01T09:05:00Z',
  });
  assert.equal(multiResult.ok, true);
  assert.equal(admsAdapter.normalizeAttendanceRecords(multiResult).length, 2);

  // Unknown format remains non-retryable PARSER_UNSUPPORTED
  const unsupported = admsAdapter.parseDevicePayload({
    id: 'evt-unknown-1',
    deviceSerial: 'SN-UNK',
    tableName: 'UNKNOWN_TABLE',
    payloadEncoding: 'utf8',
    contentType: 'text/plain',
    rawPayloadText: 'opaque-device-bytes',
  });
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.category, FAILURE_CATEGORIES.PARSER_UNSUPPORTED);
  assert.equal(unsupported.retryable, false);
});

test('TcpDeviceAdapter validates config, enforces unconfigured connector error, timeouts, and graceful disconnect', async () => {
  const logs = [];
  const unconfigured = new TcpDeviceAdapter({ logEvents: false, onLog: (e) => logs.push(e) });

  await assert.rejects(
    () =>
      unconfigured.connect({
        serialNumber: 'TCP-1',
        host: '192.168.1.10',
        port: 9999,
      }),
    /NOT_IMPLEMENTED/
  );

  // Invalid IP/port rejected before connector runs
  let connectorCalls = 0;
  const invalidTest = new TcpDeviceAdapter({
    logEvents: false,
    connector: async () => {
      connectorCalls += 1;
      return { close: async () => {} };
    },
  });
  await assert.rejects(
    () =>
      invalidTest.connect({
        serialNumber: 'TCP-BAD',
        host: 'not a host!',
        port: 9999,
      }),
    /Invalid device host/
  );
  assert.equal(connectorCalls, 0);

  // Mocked successful session + disconnectAll
  let closedCount = 0;
  const mockAdapter = new TcpDeviceAdapter({
    logEvents: false,
    onLog: (e) => logs.push(e),
    connector: async () => ({
      close: async () => {
        closedCount += 1;
      },
    }),
  });
  const session = await mockAdapter.connect({
    deviceId: 'tcp-dev-1',
    serialNumber: 'TCP-SN-1',
    host: '192.168.1.20',
    port: 14370,
    connectionTimeoutMs: 1000,
    authConfigRef: 'vault://tcp-secret-ref',
  });
  assert.equal(mockAdapter.getActiveSessions().length, 1);
  await mockAdapter.disconnectAll();
  assert.equal(mockAdapter.getActiveSessions().length, 0);
  assert.equal(closedCount, 1);
  assert.ok(session.sessionId);

  // Verify authConfigRef is never emitted into TCP adapter logs
  const serializedLogs = JSON.stringify(logs);
  assert.equal(serializedLogs.includes('vault://tcp-secret-ref'), false);

  // Timeout error handling
  const slowAdapter = new TcpDeviceAdapter({
    logEvents: false,
    connector: async () => new Promise((resolve) => setTimeout(resolve, 400)),
  });
  await assert.rejects(
    () =>
      slowAdapter.connect({
        serialNumber: 'TCP-SLOW',
        host: '192.168.1.21',
        port: 14370,
        connectionTimeoutMs: 100,
      }),
    (err) => err.code === 'TCP_TIMEOUT'
  );
});

test('DeviceManager.connectTcpDevice blocks unregistered, disabled, and non-TCP devices', async () => {
  const connection = createDatabaseConnection({ path: ':memory:', walMode: false });
  initializeDatabase(connection);
  try {
    const registrationService = new DeviceRegistrationService(connection);
    registrationService.registerDevice({
      deviceId: 'adms-only',
      serialNumber: 'SN-ADMS-ONLY',
      protocol: 'adms',
    });
    registrationService.registerDevice({
      deviceId: 'tcp-disabled',
      serialNumber: 'SN-TCP-DIS',
      protocol: 'tcp',
      host: '10.0.0.5',
      port: 15000,
      registrationStatus: DEVICE_STATUSES.DISABLED,
    });

    const adapterRegistry = new DeviceAdapterRegistry([
      new AdmsDeviceAdapter(),
      new TcpDeviceAdapter({ logEvents: false }),
    ]);
    const manager = new DeviceManager({ adapterRegistry, registrationService });

    await assert.rejects(() => manager.connectTcpDevice('missing'), /not registered/);
    await assert.rejects(() => manager.connectTcpDevice('tcp-disabled'), /disabled/);
    await assert.rejects(() => manager.connectTcpDevice('adms-only'), /not "tcp"/);
  } finally {
    connection.close();
  }
});

test('ADMS integration preserves auth, rejects disabled devices, records communication, and keeps commit-before-ACK', async () => {
  const config = buildConfig({
    NODE_ENV: 'test',
    DB_PATH: ':memory:',
    AUTH_ENABLED: 'true',
    EVENT_WORKER_ENABLED: 'false',
    PING_API_ENABLED: 'false',
    PING_WORKER_ENABLED: 'false',
    LOG_REQUESTS: 'false',
    LOG_AUTH_EVENTS: 'false',
    DIAGNOSTICS_API_TOKEN: 'diag-test-token-12345',
  });

  const app = createApp({ config, printToConsole: false, logWorkerEvents: false, logTcpEvents: false });
  const { deviceRegistrationService, keyManagementService, eventService, databaseConnection } =
    app.locals;

  // Register enabled & disabled devices (deviceId matches SN for ADMS key lookup) and provision keys
  deviceRegistrationService.registerDevice({
    deviceId: 'SN-ENABLED-1',
    serialNumber: 'SN-ENABLED-1',
    model: 'WL20 WiFi',
    protocol: 'adms',
  });
  const enabledKey = (await keyManagementService.registerKey('SN-ENABLED-1')).key;

  deviceRegistrationService.registerDevice({
    deviceId: 'SN-DISABLED-1',
    serialNumber: 'SN-DISABLED-1',
    model: 'K30 Pro',
    protocol: 'adms',
    registrationStatus: DEVICE_STATUSES.DISABLED,
  });
  const disabledKey = (await keyManagementService.registerKey('SN-DISABLED-1')).key;

  const serverInfo = await startTestServer(app);
  try {
    // Health endpoint reports phase 6 and adapter summary
    const health = await requestJson(`${serverInfo.baseUrl}/health`);
    assert.equal(health.statusCode, 200);
    assert.equal(health.body.phase, 6);
    assert.equal(health.body.devices.registeredCount, 2);
    assert.equal(health.body.devices.adapters.length, 2);

    // Unauthenticated request with valid registered serial is still rejected (serial != auth)
    const noAuthRes = await requestJson(`${serverInfo.baseUrl}/iclock/cdata?SN=SN-ENABLED-1`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'sample-payload',
    });
    assert.equal(noAuthRes.statusCode, 401);

    // Disabled device with valid auth key is rejected with 403 DEVICE_DISABLED
    const disabledRes = await requestJson(`${serverInfo.baseUrl}/iclock/cdata?SN=SN-DISABLED-1`, {
      method: 'POST',
      headers: {
        'content-type': 'text/plain',
        'x-dev-pushcommkey': disabledKey,
      },
      body: 'blocked-payload',
    });
    assert.equal(disabledRes.statusCode, 403);
    assert.equal(disabledRes.body.code, 'DEVICE_DISABLED');

    // Enabled authenticated device succeeds and persists BEFORE ack
    const okRes = await requestJson(
      `${serverInfo.baseUrl}/iclock/cdata?SN=SN-ENABLED-1&table=ATTLOG`,
      {
        method: 'POST',
        headers: {
          'content-type': 'text/plain',
          'x-dev-pushcommkey': enabledKey,
        },
        body: 'synthetic-raw-line',
      }
    );
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.body.persistence.persisted, true);
    const storedEvent = eventService.getEventById(okRes.body.persistence.eventId);
    assert.ok(storedEvent);

    // Diagnostics route requires Bearer token
    const diagNoToken = await requestJson(`${serverInfo.baseUrl}/devices/SN-ENABLED-1/status`);
    assert.equal(diagNoToken.statusCode, 401);

    const diagWrongToken = await requestJson(`${serverInfo.baseUrl}/devices/SN-ENABLED-1/status`, {
      headers: { authorization: 'Bearer wrong-token' },
    });
    assert.equal(diagWrongToken.statusCode, 401);

    const diagOk = await requestJson(`${serverInfo.baseUrl}/devices/SN-ENABLED-1/status`, {
      headers: { authorization: 'Bearer diag-test-token-12345' },
    });
    assert.equal(diagOk.statusCode, 200);
    assert.equal(diagOk.body.deviceId, 'SN-ENABLED-1');
    assert.equal(diagOk.body.connectivityStatus, 'SEEN_PREVIOUSLY');
    assert.equal(diagOk.body.reachability, 'UNKNOWN');
    assert.equal(diagOk.body.lastReceivedEventId, storedEvent.id);
    assert.equal(diagOk.body.adapter.verificationStatus, 'UNKNOWN');
    assert.equal(JSON.stringify(diagOk.body).includes(enabledKey), false);

    const diagMissing = await requestJson(`${serverInfo.baseUrl}/devices/does-not-exist/status`, {
      headers: { authorization: 'Bearer diag-test-token-12345' },
    });
    assert.equal(diagMissing.statusCode, 404);
  } finally {
    await serverInfo.close();
    databaseConnection.close();
  }
});

test('Diagnostics endpoint fails closed (403) in production when DIAGNOSTICS_API_TOKEN is unset', async () => {
  const prodConfig = buildConfig({
    NODE_ENV: 'production',
    DB_PATH: ':memory:',
    AUTH_ENABLED: 'true',
    EVENT_WORKER_ENABLED: 'false',
    PING_API_ENABLED: 'false',
    PING_WORKER_ENABLED: 'false',
    PING_API_MODE: 'https',
    LOG_REQUESTS: 'false',
    LOG_AUTH_EVENTS: 'false',
    DIAGNOSTICS_API_TOKEN: '',
  });

  const app = createApp({ config: prodConfig, printToConsole: false, logWorkerEvents: false, logTcpEvents: false });
  const serverInfo = await startTestServer(app);
  try {
    const res = await requestJson(`${serverInfo.baseUrl}/devices/any-device/status`);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, 'DIAGNOSTICS_DISABLED');
  } finally {
    await serverInfo.close();
    app.locals.databaseConnection.close();
  }
});
