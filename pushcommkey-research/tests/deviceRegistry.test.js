'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createDatabaseConnection } = require('../src/database/connection');
const { initializeDatabase } = require('../src/database/initialize');
const { SqliteKeyStorage } = require('../src/storage/sqliteKeyStorage');
const { DeviceRegistrationService } = require('../src/devices/services/deviceRegistrationService');
const {
  DEVICE_PROTOCOLS,
  DEVICE_STATUSES,
  validateDeviceConfiguration,
  parseDeviceEnvConfig,
} = require('../src/devices/schemas/deviceConfiguration');

function createTestDb(dbPath = ':memory:') {
  const connection = createDatabaseConnection({ path: dbPath, walMode: false });
  initializeDatabase(connection);
  return connection;
}

test('DeviceConfiguration validates ADMS without static IP and requires host/port for TCP', () => {
  const adms = validateDeviceConfiguration({
    serialNumber: 'WL20-DEV-001',
    manufacturer: 'eSSL',
    model: 'WL20 WiFi',
    protocol: DEVICE_PROTOCOLS.ADMS,
  });
  assert.equal(adms.deviceId, 'WL20-DEV-001');
  assert.equal(adms.serialNumber, 'WL20-DEV-001');
  assert.equal(adms.protocol, 'adms');
  assert.equal(adms.networkConfig.host, null);
  assert.equal(adms.networkConfig.port, null);
  assert.equal(adms.registrationStatus, 'ENABLED');

  assert.throws(
    () =>
      validateDeviceConfiguration({
        serialNumber: 'K30-TCP-001',
        protocol: DEVICE_PROTOCOLS.TCP,
      }),
    /requires a valid host\/IP address/
  );

  assert.throws(
    () =>
      validateDeviceConfiguration({
        serialNumber: 'K30-TCP-002',
        protocol: DEVICE_PROTOCOLS.TCP,
        host: '192.168.1.50',
      }),
    /requires an explicit port/
  );

  const tcp = validateDeviceConfiguration({
    serialNumber: 'K30-TCP-003',
    protocol: DEVICE_PROTOCOLS.TCP,
    host: '192.168.1.50',
    port: 12345,
    connectionTimeoutMs: 4000,
    authConfigRef: 'vault://devices/k30-tcp-003',
  });
  assert.equal(tcp.networkConfig.host, '192.168.1.50');
  assert.equal(tcp.networkConfig.port, 12345);
  assert.equal(tcp.networkConfig.connectionTimeoutMs, 4000);
  assert.equal(tcp.authConfigRef, 'vault://devices/k30-tcp-003');
});

test('DeviceConfiguration rejects unsupported protocols and plaintext secret fields', () => {
  assert.throws(
    () =>
      validateDeviceConfiguration({
        serialNumber: 'DEV-BAD-PROTO',
        protocol: 'mqtt',
      }),
    /Unsupported device protocol/
  );

  for (const field of ['pushCommKey', 'comm_key', 'password', 'apiToken', 'keyHash']) {
    assert.throws(
      () =>
        validateDeviceConfiguration({
          serialNumber: 'DEV-SECRET',
          protocol: 'adms',
          [field]: 'do-not-store',
        }),
      /must not contain plaintext credential field/
    );
  }
});

test('parseDeviceEnvConfig returns null when unset and parses configured env values', () => {
  assert.equal(parseDeviceEnvConfig({}), null);

  const parsed = parseDeviceEnvConfig({
    DEVICE_ID: 'gate-1',
    DEVICE_SERIAL: 'SER-GATE-1',
    DEVICE_MODEL: 'WL20 WiFi',
    DEVICE_PROTOCOL: 'adms',
    DEVICE_CONNECTION_TIMEOUT_MS: '6000',
    DEVICE_ENABLED: 'false',
  });

  assert.equal(parsed.deviceId, 'gate-1');
  assert.equal(parsed.serialNumber, 'SER-GATE-1');
  assert.equal(parsed.model, 'WL20 WiFi');
  assert.equal(parsed.protocol, 'adms');
  assert.equal(parsed.networkConfig.connectionTimeoutMs, 6000);
  assert.equal(parsed.registrationStatus, 'DISABLED');
});

test('DeviceRegistrationService supports register, lookup, duplicate rejection, enable/disable, and metadata updates', () => {
  const connection = createTestDb();
  try {
    const service = new DeviceRegistrationService(connection);

    const created = service.registerDevice({
      deviceId: 'dev-wl20-1',
      serialNumber: 'SN-WL20-100',
      manufacturer: 'eSSL',
      model: 'WL20 WiFi',
      protocol: 'unknown',
      authConfigRef: 'key-store:dev-wl20-1',
    });

    assert.equal(created.deviceId, 'dev-wl20-1');
    assert.equal(created.serialNumber, 'SN-WL20-100');
    assert.equal(created.registrationStatus, DEVICE_STATUSES.ENABLED);
    assert.equal(created.protocol, 'unknown');

    // Duplicate serial rejected
    assert.throws(
      () =>
        service.registerDevice({
          deviceId: 'dev-wl20-2',
          serialNumber: 'SN-WL20-100',
          protocol: 'adms',
        }),
      /already registered/
    );

    // Duplicate deviceId rejected
    assert.throws(
      () =>
        service.registerDevice({
          deviceId: 'dev-wl20-1',
          serialNumber: 'SN-WL20-200',
          protocol: 'adms',
        }),
      /already registered/
    );

    assert.equal(service.getDeviceById('dev-wl20-1').serialNumber, 'SN-WL20-100');
    assert.equal(service.getDeviceBySerial('SN-WL20-100').deviceId, 'dev-wl20-1');
    assert.equal(service.listDevices().length, 1);

    const updatedMeta = service.updateFirmwareMetadata('dev-wl20-1', {
      firmwareVersion: 'FW-TEST-0.1',
    });
    assert.equal(updatedMeta.firmwareVersion, 'FW-TEST-0.1');

    // Unknown device communication is ignored (no auto-registration)
    assert.equal(service.recordCommunication('UNKNOWN-SERIAL-999', { successfulUpload: true }), null);
    assert.equal(service.listDevices().length, 1);

    // Initial diagnostics report reachability UNKNOWN and never expose secret references
    const initialDiag = service.getDeviceDiagnostics('dev-wl20-1');
    assert.equal(initialDiag.connectivityStatus, 'UNKNOWN');
    assert.equal(initialDiag.reachability, 'UNKNOWN');
    assert.equal(initialDiag.hasAuthConfigRef, true);
    assert.equal(Object.prototype.hasOwnProperty.call(initialDiag, 'authConfigRef'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(initialDiag, 'keyHash'), false);

    // Disable updates status & diagnostic connectivityStatus
    service.setDeviceStatus('dev-wl20-1', DEVICE_STATUSES.DISABLED);
    const disabledDiag = service.getDeviceDiagnostics('dev-wl20-1');
    assert.equal(disabledDiag.registrationStatus, 'DISABLED');
    assert.equal(disabledDiag.connectivityStatus, 'DISABLED');
    assert.equal(disabledDiag.reachability, 'UNKNOWN');

    // Re-enable and record communication
    service.setDeviceStatus('dev-wl20-1', DEVICE_STATUSES.ENABLED);
    service.recordCommunication('SN-WL20-100', {
      successfulUpload: true,
      eventId: 'evt-123',
      error: null,
    });
    const seenDiag = service.getDeviceDiagnostics('dev-wl20-1');
    assert.equal(seenDiag.connectivityStatus, 'SEEN_PREVIOUSLY');
    assert.equal(seenDiag.reachability, 'UNKNOWN');
    assert.equal(seenDiag.lastReceivedEventId, 'evt-123');
    assert.ok(seenDiag.lastCommunicationAt);
    assert.ok(seenDiag.lastSuccessfulUploadAt);
  } finally {
    connection.close();
  }
});

test('DeviceRegistrationService upgrades legacy key-provisioned device rows cleanly', async () => {
  const connection = createTestDb();
  try {
    const keyStorage = new SqliteKeyStorage(connection);
    const now = new Date().toISOString();
    await keyStorage.save({
      keyId: 'key-1',
      deviceId: 'legacy-dev-1',
      status: 'ACTIVE',
      version: 1,
      hashAlgorithm: 'scrypt',
      keySalt: 'salt-placeholder',
      keyHash: 'hash-placeholder',
      createdAt: now,
      rotatedAt: null,
      revokedAt: null,
      previousKeyId: null,
    });

    const service = new DeviceRegistrationService(connection);
    const upgraded = service.registerDevice({
      deviceId: 'legacy-dev-1',
      serialNumber: 'LEGACY-SN-001',
      model: 'K30 Pro',
      protocol: 'unknown',
      authConfigRef: 'key-storage:legacy-dev-1',
    });

    assert.equal(upgraded.deviceId, 'legacy-dev-1');
    assert.equal(upgraded.serialNumber, 'LEGACY-SN-001');
    assert.equal(upgraded.model, 'K30 Pro');
    const records = await keyStorage.findByDeviceId('legacy-dev-1');
    assert.equal(records.length, 1);
  } finally {
    connection.close();
  }
});

test('Registered devices persist across database close and reopen', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pck-device-registry-'));
  const dbPath = path.join(tmpDir, 'devices.sqlite');

  let conn1;
  let conn2;
  try {
    conn1 = createTestDb(dbPath);
    const service1 = new DeviceRegistrationService(conn1);
    service1.registerDevice({
      deviceId: 'persist-dev-1',
      serialNumber: 'PERSIST-SN-001',
      model: 'WL20 WiFi',
      protocol: 'adms',
    });
    service1.recordCommunication('PERSIST-SN-001', {
      successfulUpload: true,
      eventId: 'evt-persist-1',
    });
    conn1.close();
    conn1 = null;

    conn2 = createTestDb(dbPath);
    const service2 = new DeviceRegistrationService(conn2);
    const loaded = service2.getDeviceById('persist-dev-1');
    assert.ok(loaded);
    assert.equal(loaded.serialNumber, 'PERSIST-SN-001');
    assert.equal(loaded.protocol, 'adms');
    assert.equal(loaded.lastReceivedEventId, 'evt-persist-1');
  } finally {
    if (conn1) conn1.close();
    if (conn2) conn2.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
