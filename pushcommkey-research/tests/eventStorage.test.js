'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildConfig } = require('../src/config/config');
const { createDatabaseConnection } = require('../src/database/connection');
const { initializeDatabase } = require('../src/database/initialize');
const { SqliteKeyStorage } = require('../src/storage/sqliteKeyStorage');
const { KeyManagementService, KEY_STATES } = require('../src/services/keyManagementService');
const { EventRepository } = require('../src/repositories/eventRepository');
const { EventService, EVENT_STATUSES } = require('../src/services/eventService');
const { AUTH_ERROR_CODES } = require('../src/utils/authenticationErrors');
const { createApp } = require('../src/server');

function makeTempDbPath(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pushcommkey-phase3-'));
  return { dir, dbPath: path.join(dir, `${name}.sqlite`) };
}

function cleanupTempDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

async function withServer(app, fn) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('SQLite enables WAL mode, foreign keys, busy timeout, and idempotent migrations', () => {
  const { dir, dbPath } = makeTempDbPath('pragmas');
  try {
    const conn = createDatabaseConnection({ path: dbPath, busyTimeoutMs: 4000, walMode: true });
    const first = initializeDatabase(conn);
    assert.deepEqual(first.appliedVersions, ['001', '002', '003', '004', '005', '006']);
    assert.equal(first.pragmas.journalMode, 'wal');
    assert.equal(first.pragmas.foreignKeys, 1);
    assert.equal(first.pragmas.busyTimeout, 4000);

    // Second run must be a no-op.
    const second = initializeDatabase(conn);
    assert.deepEqual(second.appliedVersions, []);
    conn.close();
  } finally {
    cleanupTempDir(dir);
  }
});

test('persistent key storage survives database close/reopen, never stores plaintext, and enforces rotation/revocation', async () => {
  const { dir, dbPath } = makeTempDbPath('keys');
  try {
    // Session 1: register, rotate, and inspect raw DB row.
    const conn1 = createDatabaseConnection({ path: dbPath });
    initializeDatabase(conn1);
    const storage1 = new SqliteKeyStorage(conn1);
    const service1 = new KeyManagementService(storage1);

    const v1 = await service1.registerKey('SN-PERSIST-01');
    const v2 = await service1.rotateKey('SN-PERSIST-01');
    const rev = await service1.registerKey('SN-PERSIST-02');
    await service1.revokeKey('SN-PERSIST-02');

    // Confirm raw SQLite table contains only salted scrypt hashes, never plaintext.
    const rawRows = conn1.getInstance().prepare('SELECT * FROM push_comm_keys').all();
    const rawDump = JSON.stringify(rawRows);
    assert.equal(rawDump.includes(v1.key), false);
    assert.equal(rawDump.includes(v2.key), false);
    assert.equal(rawDump.includes(rev.key), false);
    conn1.close();

    // Session 2: reopen SQLite file and verify all key states persisted.
    const conn2 = createDatabaseConnection({ path: dbPath });
    initializeDatabase(conn2);
    const storage2 = new SqliteKeyStorage(conn2);
    const service2 = new KeyManagementService(storage2);

    const rotatedCheck = await service2.validateCredential('SN-PERSIST-01', v1.key);
    assert.equal(rotatedCheck.valid, false);
    assert.equal(rotatedCheck.reasonCode, AUTH_ERROR_CODES.ROTATED_CREDENTIAL);

    const activeCheck = await service2.validateCredential('SN-PERSIST-01', v2.key);
    assert.equal(activeCheck.valid, true);
    assert.equal(activeCheck.status, KEY_STATES.ACTIVE);
    assert.equal(activeCheck.version, 2);

    const revokedCheck = await service2.validateCredential('SN-PERSIST-02', rev.key);
    assert.equal(revokedCheck.valid, false);
    assert.equal(revokedCheck.reasonCode, AUTH_ERROR_CODES.REVOKED_CREDENTIAL);

    // Partial unique index must prevent two simultaneous ACTIVE keys for the same device.
    assert.throws(() => {
      conn2
        .getInstance()
        .prepare(
          `INSERT INTO push_comm_keys (key_id, device_id, status, version, hash_algorithm, key_salt, key_hash, created_at)
           VALUES ('dup-id', 'SN-PERSIST-01', 'ACTIVE', 99, 'scrypt', 'aa', 'bb', ?)`
        )
        .run(new Date().toISOString());
    }, /UNIQUE constraint failed/);

    conn2.close();
  } finally {
    cleanupTempDir(dir);
  }
});

test('POST /iclock/cdata durably persists raw payloads, detects duplicates, preserves distinct punches, and redacts query secrets', async () => {
  const { dir, dbPath } = makeTempDbPath('events');
  try {
    const cfg = buildConfig({
      NODE_ENV: 'test',
      DB_PATH: dbPath,
      KEY_STORAGE_DRIVER: 'sqlite',
      AUTH_ENABLED: 'true',
      AUTH_DEV_EXTRACTOR_SOURCE: 'query',
      AUTH_DEV_QUERY_PARAM: 'dev_pushcommkey',
      LOG_REQUESTS: 'false',
      LOG_AUTH_EVENTS: 'false',
    });

    const app = createApp({ config: cfg, printToConsole: false });
    const provisioned = await app.locals.keyManagementService.registerKey('SN-EVT-01');
    const authQs = `dev_pushcommkey=${encodeURIComponent(provisioned.key)}`;

    const punch1 = '101\t2026-12-30 09:15:22\t0\t1\t0\t0';
    const punch2 = '101\t2026-12-30 09:15:23\t0\t1\t0\t0';
    let firstEventId;

    await withServer(app, async (baseUrl) => {
      // Health reports SQLite connected.
      const health = await fetch(`${baseUrl}/health`);
      assert.equal(health.status, 200);
      const healthJson = await health.json();
      assert.equal(healthJson.database.status, 'connected');
      assert.equal(healthJson.database.driver, 'sqlite');

      // Initial punch persisted.
      const r1 = await fetch(
        `${baseUrl}/iclock/cdata?SN=SN-EVT-01&table=ATTLOG&Stamp=1001&${authQs}`,
        { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: punch1 }
      );
      assert.equal(r1.status, 200);
      const b1 = await r1.json();
      assert.equal(b1.persistence.persisted, true);
      assert.equal(b1.persistence.duplicate, false);
      assert.equal(b1.persistence.status, EVENT_STATUSES.PENDING_PROCESSING);
      firstEventId = b1.persistence.eventId;

      // Exact duplicate retry is deduplicated to the same eventId.
      const rDup = await fetch(
        `${baseUrl}/iclock/cdata?SN=SN-EVT-01&table=ATTLOG&Stamp=1001&${authQs}`,
        { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: punch1 }
      );
      assert.equal(rDup.status, 200);
      const bDup = await rDup.json();
      assert.equal(bDup.persistence.duplicate, true);
      assert.equal(bDup.persistence.eventId, firstEventId);

      // Legitimate separate punch (same employee, 1 second later) is preserved.
      const r2 = await fetch(
        `${baseUrl}/iclock/cdata?SN=SN-EVT-01&table=ATTLOG&Stamp=1002&${authQs}`,
        { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: punch2 }
      );
      assert.equal(r2.status, 200);
      const b2 = await r2.json();
      assert.equal(b2.persistence.duplicate, false);
      assert.notEqual(b2.persistence.eventId, firstEventId);

      // Empty heartbeat without stamp is never silently deduplicated.
      const e1 = await fetch(`${baseUrl}/iclock/cdata?SN=SN-EVT-01&${authQs}`, { method: 'POST' });
      const e2 = await fetch(`${baseUrl}/iclock/cdata?SN=SN-EVT-01&${authQs}`, { method: 'POST' });
      assert.equal((await e1.json()).persistence.duplicate, false);
      assert.equal((await e2.json()).persistence.duplicate, false);

      // Malformed JSON returns 400 and is not stored.
      const badJson = await fetch(`${baseUrl}/iclock/cdata?SN=SN-EVT-01&${authQs}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"broken":',
      });
      assert.equal(badJson.status, 400);

      // Verify auth key never leaked into HTTP response or SQLite query_params_json.
      assert.equal(JSON.stringify(b1).includes(provisioned.key), false);
    });

    app.locals.databaseConnection.close();

    // Reopen DB file after simulated restart and verify persisted rows.
    const conn2 = createDatabaseConnection({ path: dbPath });
    const repo2 = new EventRepository(conn2);
    const service2 = new EventService(repo2);

    const stored1 = service2.getEventById(firstEventId);
    assert.ok(stored1);
    assert.equal(stored1.rawPayload, punch1);
    assert.equal(stored1.payloadEncoding, 'utf8');
    assert.equal(stored1.status, EVENT_STATUSES.PENDING_PROCESSING);
    assert.equal(stored1.queryParams.dev_pushcommkey, '[REDACTED]');
    assert.equal(JSON.stringify(stored1).includes(provisioned.key), false);

    // Total stored: punch1 (deduped), punch2, empty1, empty2 = 4.
    const allEvents = service2.getRecentEvents(20);
    assert.equal(allEvents.length, 4);
    conn2.close();
  } finally {
    cleanupTempDir(dir);
  }
});

test('never acknowledges POST /iclock/cdata with 200 when database write fails', async () => {
  const { dir, dbPath } = makeTempDbPath('db-error');
  try {
    const cfg = buildConfig({
      NODE_ENV: 'test',
      DB_PATH: dbPath,
      KEY_STORAGE_DRIVER: 'sqlite',
      AUTH_ENABLED: 'false',
      LOG_REQUESTS: 'false',
      LOG_AUTH_EVENTS: 'false',
    });

    const app = createApp({ config: cfg, printToConsole: false });
    // Simulate database unavailability before request arrives.
    app.locals.databaseConnection.close();

    await withServer(app, async (baseUrl) => {
      const health = await fetch(`${baseUrl}/health`);
      assert.equal(health.status, 503);
      assert.equal((await health.json()).database.status, 'unavailable');

      const res = await fetch(`${baseUrl}/iclock/cdata?SN=SN-ERR-01&table=ATTLOG`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: '101\t2026-12-30 11:00:00\t0\t1\t0\t0',
      });
      assert.equal(res.status, 503);
      const body = await res.json();
      assert.ok(
        ['EVENT_PERSISTENCE_FAILED', 'DEVICE_REGISTRY_UNAVAILABLE'].includes(body.code),
        `Unexpected 503 error code: ${body.code}`
      );
    });
  } finally {
    cleanupTempDir(dir);
  }
});
