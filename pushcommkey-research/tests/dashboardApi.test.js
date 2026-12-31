'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildConfig } = require('../src/config/config');
const { createApp } = require('../src/server');
const {
  verifyDatabaseIntegrity,
  validateBackupFile,
  restoreDatabaseBackup,
} = require('../src/database/backup');
const { createDatabaseConnection } = require('../src/database/connection');
const { EVENT_STATUSES } = require('../src/services/eventService');

function makeTempDir(prefix = 'pushcommkey-phase7-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    dir,
    dbPath: path.join(dir, 'gateway.sqlite'),
    backupDir: path.join(dir, 'backups'),
  };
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

test('dashboard overview starts empty with honest SQLite counts and no fabricated data', async () => {
  const { dir, dbPath } = makeTempDir();
  try {
    const cfg = buildConfig({
      NODE_ENV: 'test',
      DB_PATH: dbPath,
      AUTH_ENABLED: 'false',
      LOG_REQUESTS: 'false',
    });
    const app = createApp({ config: cfg, printToConsole: false });

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/v1/overview`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.system.database.status, 'connected');
      assert.equal(data.system.database.driver, 'sqlite');
      assert.equal(data.system.database.walMode, true);
      assert.equal(data.system.ping.productionReady, false);
      assert.deepEqual(data.devices, {
        total: 0,
        enabled: 0,
        disabled: 0,
        seenPreviously: 0,
        unknown: 0,
      });
      assert.equal(data.events.total, 0);
      assert.deepEqual(data.recentActivity.communications, []);
      assert.deepEqual(data.recentActivity.events, []);
    });

    app.locals.databaseConnection.close();
  } finally {
    cleanupTempDir(dir);
  }
});

test('dashboard device CRUD validates secrets, rejects duplicates, updates metadata, and keeps status UNKNOWN', async () => {
  const { dir, dbPath } = makeTempDir();
  try {
    const cfg = buildConfig({
      NODE_ENV: 'test',
      DB_PATH: dbPath,
      AUTH_ENABLED: 'false',
      LOG_REQUESTS: 'false',
    });
    const app = createApp({ config: cfg, printToConsole: false });

    await withServer(app, async (baseUrl) => {
      // Rejects plaintext credentials.
      const secretRes = await fetch(`${baseUrl}/api/v1/devices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serialNumber: 'SN-SEC-01',
          model: 'eSSL WL20 WiFi',
          protocol: 'adms',
          pushCommKey: 'plaintext-secret',
        }),
      });
      assert.equal(secretRes.status, 400);

      // Registers valid device with honest UNKNOWN reachability/connectivity.
      const createRes = await fetch(`${baseUrl}/api/v1/devices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serialNumber: 'SN-WL20-01',
          displayName: 'Main Lobby Terminal',
          manufacturer: 'eSSL',
          model: 'WL20 WiFi',
          protocol: 'adms',
          authConfigRef: 'vault:wl20-main',
        }),
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()).device;
      assert.equal(created.deviceId, 'SN-WL20-01');
      assert.equal(created.displayName, 'Main Lobby Terminal');
      assert.equal(created.connectivityStatus, 'UNKNOWN');
      assert.equal(created.reachability, 'UNKNOWN');
      assert.equal(created.hasAuthConfigRef, true);
      assert.equal('authConfigRef' in created, false);

      // Rejects duplicate serial number.
      const dupRes = await fetch(`${baseUrl}/api/v1/devices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serialNumber: 'SN-WL20-01',
          protocol: 'adms',
        }),
      });
      assert.equal(dupRes.status, 409);

      // Updates display name and metadata.
      const patchRes = await fetch(`${baseUrl}/api/v1/devices/SN-WL20-01`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          displayName: 'East Entrance Terminal',
          firmwareVersion: 'FW-1.2.3',
        }),
      });
      assert.equal(patchRes.status, 200);
      const updated = (await patchRes.json()).device;
      assert.equal(updated.displayName, 'East Entrance Terminal');
      assert.equal(updated.firmwareVersion, 'FW-1.2.3');

      // Disables device via registrationStatus toggle.
      const disableRes = await fetch(`${baseUrl}/api/v1/devices/SN-WL20-01`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ registrationStatus: 'DISABLED' }),
      });
      assert.equal(disableRes.status, 200);
      assert.equal((await disableRes.json()).device.registrationStatus, 'DISABLED');
    });

    app.locals.databaseConnection.close();
  } finally {
    cleanupTempDir(dir);
  }
});

test('ADMS requests populate redacted communication logs, events filter/export, and retries invoke real transitions', async () => {
  const { dir, dbPath } = makeTempDir();
  try {
    const cfg = buildConfig({
      NODE_ENV: 'test',
      DB_PATH: dbPath,
      AUTH_ENABLED: 'true',
      AUTH_DEV_EXTRACTOR_SOURCE: 'query',
      AUTH_DEV_QUERY_PARAM: 'dev_pushcommkey',
      LOG_REQUESTS: 'true',
      LOG_AUTH_EVENTS: 'false',
    });
    const app = createApp({ config: cfg, printToConsole: false });
    const provisioned = await app.locals.keyManagementService.registerKey('SN-LOG-01');
    const authQs = `dev_pushcommkey=${encodeURIComponent(provisioned.key)}`;

    await withServer(app, async (baseUrl) => {
      const punch = 'EMP42\t2026-12-30 09:00:00\t0\t1\t0\t0';
      const ingest = await fetch(
        `${baseUrl}/iclock/cdata?SN=SN-LOG-01&table=ATTLOG&Stamp=500&${authQs}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'text/plain',
            Authorization: 'Bearer super-secret-header',
          },
          body: punch,
        }
      );
      assert.equal(ingest.status, 200);
      const ingestBody = await ingest.json();
      const eventId = ingestBody.persistence.eventId;
      assert.ok(eventId);

      // Communication logs capture /iclock traffic with redacted secrets and never expose plaintext key.
      const commRes = await fetch(
        `${baseUrl}/api/v1/communications?device=SN-LOG-01&method=POST&outcome=success`
      );
      assert.equal(commRes.status, 200);
      const commBody = await commRes.json();
      assert.equal(commBody.total, 1);
      const log = commBody.items[0];
      assert.equal(log.deviceSerial, 'SN-LOG-01');
      assert.equal(log.endpoint, '/iclock/cdata');
      assert.equal(log.persistenceOutcome, 'persisted');
      assert.equal(log.eventId, eventId);
      assert.equal(log.headers.authorization, '[REDACTED]');
      assert.equal(log.query.dev_pushcommkey, '[REDACTED]');
      assert.equal(JSON.stringify(log).includes(provisioned.key), false);
      assert.equal(JSON.stringify(log).includes('super-secret-header'), false);

      // /health polling must not pollute communication_logs.
      await fetch(`${baseUrl}/health`);
      const commAfterHealth = await (await fetch(`${baseUrl}/api/v1/communications`)).json();
      assert.equal(commAfterHealth.total, 1);

      // Communications CSV export.
      const commCsvRes = await fetch(`${baseUrl}/api/v1/communications/export?device=SN-LOG-01`);
      assert.equal(commCsvRes.status, 200);
      assert.match(commCsvRes.headers.get('content-type') || '', /text\/csv/);
      const commCsv = await commCsvRes.text();
      assert.match(commCsv, /timestamp,deviceSerial,protocol/);
      assert.match(commCsv, /SN-LOG-01/);

      // Events listing & pagination.
      const eventsRes = await fetch(`${baseUrl}/api/v1/events?device=SN-LOG-01&limit=10&offset=0`);
      assert.equal(eventsRes.status, 200);
      const eventsBody = await eventsRes.json();
      assert.equal(eventsBody.total, 1);
      assert.equal(eventsBody.items[0].id, eventId);

      // Event details redact sensitive query params.
      const detailRes = await fetch(`${baseUrl}/api/v1/events/${eventId}`);
      assert.equal(detailRes.status, 200);
      const detail = (await detailRes.json()).event;
      assert.equal(detail.queryParams.dev_pushcommkey, '[REDACTED]');
      assert.equal(JSON.stringify(detail).includes(provisioned.key), false);

      // Events CSV export.
      const eventsCsvRes = await fetch(`${baseUrl}/api/v1/events/export?device=SN-LOG-01`);
      assert.equal(eventsCsvRes.status, 200);
      const eventsCsv = await eventsCsvRes.text();
      assert.match(eventsCsv, /id,deviceSerial,employeeUserId/);
      assert.match(eventsCsv, new RegExp(eventId));

      // Retry processing transition on a real PROCESSING_FAILED event.
      app.locals.databaseConnection
        .getInstance()
        .prepare("UPDATE adms_events SET status = 'PROCESSING_FAILED', retry_count = 1 WHERE id = ?")
        .run(eventId);
      const retryProcRes = await fetch(`${baseUrl}/api/v1/events/${eventId}/retry-processing`, {
        method: 'POST',
      });
      assert.equal(retryProcRes.status, 200);
      assert.equal((await retryProcRes.json()).event.status, EVENT_STATUSES.PENDING_PROCESSING);

      // Retry delivery transition on a real PROCESSED + DELIVERY_FAILED event.
      app.locals.databaseConnection
        .getInstance()
        .prepare(
          "UPDATE adms_events SET status = 'PROCESSED', delivery_status = 'DELIVERY_FAILED', delivery_attempts = 1 WHERE id = ?"
        )
        .run(eventId);
      const retryDelRes = await fetch(`${baseUrl}/api/v1/events/${eventId}/retry-delivery`, {
        method: 'POST',
      });
      assert.equal(retryDelRes.status, 200);
      assert.equal((await retryDelRes.json()).event.deliveryStatus, 'PENDING_DELIVERY');
    });

    app.locals.databaseConnection.close();
  } finally {
    cleanupTempDir(dir);
  }
});

test('command capabilities remain NOT_VERIFIED and submission never fabricates execution', async () => {
  const { dir, dbPath } = makeTempDir();
  try {
    const cfg = buildConfig({
      NODE_ENV: 'test',
      DB_PATH: dbPath,
      AUTH_ENABLED: 'false',
      LOG_REQUESTS: 'false',
    });
    const app = createApp({ config: cfg, printToConsole: false });
    app.locals.deviceRegistrationService.registerDevice({
      serialNumber: 'SN-K30-01',
      model: 'eSSL K30 Pro',
      protocol: 'unknown',
    });

    await withServer(app, async (baseUrl) => {
      const capsRes = await fetch(`${baseUrl}/api/v1/devices/SN-K30-01/commands/capabilities`);
      assert.equal(capsRes.status, 200);
      const caps = await capsRes.json();
      assert.equal(caps.verificationStatus, 'UNKNOWN');
      assert.ok(caps.commands.length > 0);
      assert.ok(caps.commands.every((c) => c.supportStatus === 'NOT_VERIFIED' && c.executable === false));

      // Disruptive command requires confirmation.
      const noConfirmRes = await fetch(`${baseUrl}/api/v1/commands`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: 'SN-K30-01',
          commandType: 'SYNC_TIME',
          confirmed: false,
        }),
      });
      assert.equal(noConfirmRes.status, 400);
      assert.equal((await noConfirmRes.json()).error, 'CONFIRMATION_REQUIRED');

      // Confirmed submission records UNSUPPORTED honestly without fabricating execution.
      const submitRes = await fetch(`${baseUrl}/api/v1/commands`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: 'SN-K30-01',
          commandType: 'SYNC_TIME',
          confirmed: true,
        }),
      });
      assert.equal(submitRes.status, 422);
      const submitBody = await submitRes.json();
      assert.equal(submitBody.executed, false);
      assert.equal(submitBody.command.status, 'UNSUPPORTED');

      // History lists the recorded UNSUPPORTED command.
      const listRes = await fetch(`${baseUrl}/api/v1/commands?deviceId=SN-K30-01`);
      assert.equal(listRes.status, 200);
      const listBody = await listRes.json();
      assert.equal(listBody.items.length, 1);
      assert.equal(listBody.items[0].status, 'UNSUPPORTED');
    });

    app.locals.databaseConnection.close();
  } finally {
    cleanupTempDir(dir);
  }
});

test('settings never leak secrets, backups create verified WAL-safe snapshots, and restore passes integrity_check', async () => {
  const { dir, dbPath, backupDir } = makeTempDir();
  try {
    const pingSecret = 'ping-super-secret-token-value';
    const adminSecret = 'admin-super-secret-token-value';
    const cfg = buildConfig({
      NODE_ENV: 'test',
      DB_PATH: dbPath,
      AUTH_ENABLED: 'false',
      LOG_REQUESTS: 'false',
      PING_API_TOKEN: pingSecret,
      PING_BASE_URL: 'https://ping.example.internal',
      DIAGNOSTICS_API_TOKEN: adminSecret,
    });
    const app = createApp({ config: cfg, printToConsole: false });
    const headers = { Authorization: `Bearer ${adminSecret}` };

    await withServer(app, async (baseUrl) => {
      // Settings hide secrets while exposing configured flags.
      const getRes = await fetch(`${baseUrl}/api/v1/settings`, { headers });
      assert.equal(getRes.status, 200);
      const rawSettings = await getRes.text();
      assert.equal(rawSettings.includes(pingSecret), false);
      assert.equal(rawSettings.includes(adminSecret), false);
      const settings = JSON.parse(rawSettings);
      assert.equal(settings.ping.tokenConfigured, true);
      assert.equal(settings.identity.diagnosticsTokenConfigured, true);

      // Update validated non-secret settings.
      const patchRes = await fetch(`${baseUrl}/api/v1/settings`, {
        method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gatewayName: 'HQ Biometric Gateway',
          siteLabel: 'Bengaluru Campus',
          retentionDays: 90,
          refreshIntervalSeconds: 30,
        }),
      });
      assert.equal(patchRes.status, 200);
      const updated = await patchRes.json();
      assert.equal(updated.identity.gatewayName, 'HQ Biometric Gateway');
      assert.equal(updated.identity.siteLabel, 'Bengaluru Campus');
      assert.equal(updated.logging.retentionDays, 90);
      assert.equal(updated.logging.refreshIntervalSeconds, 30);

      // Rejects invalid retentionDays.
      const badPatch = await fetch(`${baseUrl}/api/v1/settings`, {
        method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ retentionDays: 0 }),
      });
      assert.equal(badPatch.status, 400);

      // Create WAL-safe backup.
      const backupRes = await fetch(`${baseUrl}/api/v1/backups`, { method: 'POST', headers });
      assert.equal(backupRes.status, 201);
      const backup = (await backupRes.json()).backup;
      assert.equal(backup.integrity, 'ok');
      assert.equal(backup.migrationsCount, 6);

      // Validate and restore backup into a separate path.
      const backupPath = path.join(backupDir, backup.fileName);
      const validation = validateBackupFile(backupPath);
      assert.equal(validation.ok, true);
      assert.equal(validation.migrationsCount, 6);

      const restoredPath = path.join(dir, 'restored.sqlite');
      const restoreResult = restoreDatabaseBackup(backupPath, restoredPath);
      assert.equal(restoreResult.restored, true);
      assert.equal(restoreResult.integrity, 'ok');

      const restoredConn = createDatabaseConnection({ path: restoredPath });
      assert.equal(verifyDatabaseIntegrity(restoredConn).ok, true);
      const restoredName = restoredConn
        .getInstance()
        .prepare("SELECT value FROM gateway_settings WHERE key = 'gatewayName'")
        .get();
      assert.equal(restoredName.value, 'HQ Biometric Gateway');
      restoredConn.close();
    });

    app.locals.databaseConnection.close();
  } finally {
    cleanupTempDir(dir);
  }
});

test('SSE stream emits connected event and production auth fails closed without token', async () => {
  const { dir, dbPath } = makeTempDir();
  try {
    // 1. SSE test (non-production, open).
    const devCfg = buildConfig({
      NODE_ENV: 'test',
      DB_PATH: dbPath,
      AUTH_ENABLED: 'false',
      LOG_REQUESTS: 'false',
    });
    const devApp = createApp({ config: devCfg, printToConsole: false });

    await withServer(devApp, async (baseUrl) => {
      const controller = new AbortController();
      const res = await fetch(`${baseUrl}/api/v1/stream`, { signal: controller.signal });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
      const reader = res.body.getReader();
      const firstChunk = await reader.read();
      const text = new TextDecoder().decode(firstChunk.value);
      assert.match(text, /event: connected/);
      controller.abort();
      reader.releaseLock();
    });
    devApp.locals.databaseConnection.close();

    // 2. Production without DIAGNOSTICS_API_TOKEN fails closed (403).
    const prodNoTokenCfg = buildConfig({
      NODE_ENV: 'production',
      DB_PATH: dbPath,
      AUTH_ENABLED: 'true',
      LOG_REQUESTS: 'false',
      DIAGNOSTICS_API_TOKEN: '',
    });
    const prodNoTokenApp = createApp({ config: prodNoTokenCfg, printToConsole: false });

    await withServer(prodNoTokenApp, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/v1/overview`);
      assert.equal(res.status, 403);
      assert.equal((await res.json()).code, 'ADMIN_AUTH_UNCONFIGURED');
    });
    prodNoTokenApp.locals.databaseConnection.close();

    // 3. Production with DIAGNOSTICS_API_TOKEN requires matching Bearer token.
    const prodToken = 'prod-admin-token-check-12345';
    const prodCfg = buildConfig({
      NODE_ENV: 'production',
      DB_PATH: dbPath,
      AUTH_ENABLED: 'true',
      LOG_REQUESTS: 'false',
      DIAGNOSTICS_API_TOKEN: prodToken,
    });
    const prodApp = createApp({ config: prodCfg, printToConsole: false });

    await withServer(prodApp, async (baseUrl) => {
      const missingRes = await fetch(`${baseUrl}/api/v1/overview`);
      assert.equal(missingRes.status, 401);
      assert.equal((await missingRes.json()).code, 'ADMIN_AUTH_REQUIRED');

      const wrongRes = await fetch(`${baseUrl}/api/v1/overview`, {
        headers: { Authorization: 'Bearer wrong-token' },
      });
      assert.equal(wrongRes.status, 401);
      assert.equal((await wrongRes.json()).code, 'ADMIN_INVALID_TOKEN');

      const okRes = await fetch(`${baseUrl}/api/v1/overview`, {
        headers: { Authorization: `Bearer ${prodToken}` },
      });
      assert.equal(okRes.status, 200);
    });
    prodApp.locals.databaseConnection.close();
  } finally {
    cleanupTempDir(dir);
  }
});

test('Data Explorer allows safe viewing/editing/exporting/deleting while blocking sensitive tables', async () => {
  const { dir, dbPath } = makeTempDir();
  try {
    const cfg = buildConfig({
      NODE_ENV: 'test',
      DB_PATH: dbPath,
      AUTH_ENABLED: 'false',
      LOG_REQUESTS: 'false',
    });
    const app = createApp({ config: cfg, printToConsole: false });
    app.locals.deviceRegistrationService.registerDevice({
      serialNumber: 'SN-EDIT-01',
      displayName: 'Original Name',
      model: 'K30 Pro',
      protocol: 'adms',
    });

    await withServer(app, async (baseUrl) => {
      // Sensitive tables must never be exposed.
      const blockedRes = await fetch(`${baseUrl}/api/v1/data/tables/push_comm_keys`);
      assert.equal(blockedRes.status, 404);

      const listTables = await (await fetch(`${baseUrl}/api/v1/data/tables`)).json();
      assert.ok(listTables.items.some((t) => t.name === 'virtual_attendance_events'));
      assert.equal(listTables.items.some((t) => t.name === 'push_comm_keys'), false);

      const rowsRes = await (await fetch(`${baseUrl}/api/v1/data/tables/devices`)).json();
      assert.equal(rowsRes.total, 1);
      assert.equal(rowsRes.rows[0].display_name, 'Original Name');

      // Edit allowlisted column.
      const patchRes = await fetch(`${baseUrl}/api/v1/data/tables/devices/SN-EDIT-01`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ display_name: 'Renamed Terminal', registration_status: 'DISABLED' }),
      });
      assert.equal(patchRes.status, 200);
      const patched = await patchRes.json();
      assert.equal(patched.row.display_name, 'Renamed Terminal');
      assert.equal(patched.row.registration_status, 'DISABLED');

      // Invalid enum value is rejected.
      const badEnum = await fetch(`${baseUrl}/api/v1/data/tables/devices/SN-EDIT-01`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ registration_status: 'INVALID' }),
      });
      assert.equal(badEnum.status, 400);

      // Export JSON.
      const exportRes = await fetch(`${baseUrl}/api/v1/data/tables/devices/export`);
      assert.equal(exportRes.status, 200);
      const exported = await exportRes.json();
      assert.equal(exported.count, 1);

      // Delete row cleanly.
      const delRes = await fetch(`${baseUrl}/api/v1/data/tables/devices/SN-EDIT-01`, {
        method: 'DELETE',
      });
      assert.equal(delRes.status, 200);
      const afterRows = await (await fetch(`${baseUrl}/api/v1/data/tables/devices`)).json();
      assert.equal(afterRows.total, 0);

      // Deleting a virtual_attendance_events row cascades to linked event, logs, and mock Ping delivery.
      const db = app.locals.databaseConnection.getInstance();
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO devices (device_id, serial_number, device_origin, protocol, registration_status, created_at, updated_at)
         VALUES ('SIM-DEL-01', 'SIM-DEL-01', 'virtual', 'adms', 'ENABLED', ?, ?)`
      ).run(now, now);
      db.prepare(
        `INSERT INTO virtual_devices (id, display_name, serial_number, created_at, updated_at)
         VALUES ('vdev-del-01', 'Del Test', 'SIM-DEL-01', ?, ?)`
      ).run(now, now);
      db.prepare(
        `INSERT INTO adms_events (id, device_id, device_serial, event_origin, endpoint, method, query_params_json, payload_encoding, payload_bytes, status, delivery_status, received_at, updated_at)
         VALUES ('evt-del-01', 'SIM-DEL-01', 'SIM-DEL-01', 'simulated', '/iclock/cdata', 'POST', '{}', 'utf8', 10, 'PROCESSED', 'DELIVERED', ?, ?)`
      ).run(now, now);
      db.prepare(
        `INSERT INTO communication_logs (id, timestamp, device_serial, method, endpoint, url, event_id, status_code)
         VALUES ('clog-del-01', ?, 'SIM-DEL-01', 'POST', '/iclock/cdata', '/iclock/cdata', 'evt-del-01', 200)`
      ).run(now);
      db.prepare(
        `INSERT INTO virtual_comm_logs (id, virtual_device_id, device_serial, timestamp, source, destination, method, endpoint, gateway_event_id)
         VALUES ('vclog-del-01', 'vdev-del-01', 'SIM-DEL-01', ?, '127.0.0.1', '127.0.0.1:3000', 'POST', '/iclock/cdata', 'evt-del-01')`
      ).run(now);
      db.prepare(
        `INSERT INTO mock_ping_deliveries (id, idempotency_key, gateway_event_id, device_serial, source, payload_json, http_status, response_json, received_at)
         VALUES ('mp-del-01', 'idem-del-01', 'evt-del-01', 'SIM-DEL-01', 'SIMULATED', '{}', 202, '{}', ?)`
      ).run(now);
      db.prepare(
        `INSERT INTO virtual_attendance_events (id, virtual_device_id, device_serial, employee_id, employee_name, direction, event_timestamp, outcome, gateway_event_id, created_at)
         VALUES ('vatt-del-01', 'vdev-del-01', 'SIM-DEL-01', '101', 'Rahul Sharma', 'IN', ?, 'ACCEPTED', 'evt-del-01', ?)`
      ).run(now, now);

      const cascadeRes = await fetch(`${baseUrl}/api/v1/data/tables/virtual_attendance_events/vatt-del-01`, {
        method: 'DELETE',
      });
      assert.equal(cascadeRes.status, 200);
      assert.equal(db.prepare("SELECT COUNT(*) AS c FROM adms_events WHERE id = 'evt-del-01'").get().c, 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS c FROM communication_logs WHERE id = 'clog-del-01'").get().c, 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS c FROM virtual_comm_logs WHERE id = 'vclog-del-01'").get().c, 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS c FROM mock_ping_deliveries WHERE id = 'mp-del-01'").get().c, 0);
    });

    app.locals.databaseConnection.close();
  } finally {
    cleanupTempDir(dir);
  }
});
