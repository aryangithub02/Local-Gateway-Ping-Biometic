'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildConfig } = require('../src/config/config');
const { createApp } = require('../src/server');
const { MockPingServer } = require('../src/integrations/ping/mockPingServer');
const { VirtualDeviceService } = require('../src/virtual/virtualDeviceService');
const { createVirtualDeviceRouter } = require('../src/routes/virtualDeviceRoutes');
const { buildGatewayBaseUrl } = require('../src/virtual/virtualAdmsAdapter');

function makeTempDb(prefix = 'virtual-k30pro-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { dir, dbPath: path.join(dir, 'gateway.sqlite') };
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

async function waitFor(predicate, timeoutMs = 4000, intervalMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) {
      return value;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
}

test('SSRF guard blocks non-loopback gateway hosts for virtual terminal requests', () => {
  assert.equal(buildGatewayBaseUrl('127.0.0.1', 3000), 'http://127.0.0.1:3000');
  assert.equal(buildGatewayBaseUrl('localhost', 8080), 'http://localhost:8080');
  assert.throws(() => buildGatewayBaseUrl('169.254.169.254', 80), /not allowed/i);
  assert.throws(() => buildGatewayBaseUrl('example.com', 80), /not allowed/i);
});

test('Virtual eSSL K30 Pro end-to-end lifecycle: auth, persistence, async processing, Mock Ping delivery, isolation, and failure scenarios', async () => {
  const { dir, dbPath } = makeTempDb();
  let mockPing;
  let server;
  let app;

  try {
    let virtualServiceRef = null;
    mockPing = new MockPingServer({
      nodeEnv: 'test',
      host: '127.0.0.1',
      port: 0,
      onDelivery: (entry) => {
        if (virtualServiceRef) {
          virtualServiceRef.recordMockPingDelivery(entry);
        }
      },
    });
    const mockPingUrl = await mockPing.start();

    const cfg = buildConfig({
      NODE_ENV: 'test',
      DB_PATH: dbPath,
      AUTH_ENABLED: 'true',
      AUTH_DEV_EXTRACTOR_SOURCE: 'header',
      AUTH_DEV_HEADER_NAME: 'x-dev-pushcommkey',
      LOG_REQUESTS: 'false',
      LOG_AUTH_EVENTS: 'false',
      EVENT_WORKER_ENABLED: 'true',
      EVENT_WORKER_POLL_INTERVAL_MS: '50',
      PING_API_ENABLED: 'true',
      PING_API_MODE: 'mock',
      PING_API_BASE_URL: mockPingUrl,
      PING_WORKER_ENABLED: 'true',
      PING_WORKER_POLL_INTERVAL_MS: '60',
    });

    app = createApp({
      config: cfg,
      printToConsole: false,
      startWorker: true,
      startDeliveryWorker: true,
    });

    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    const virtualService = new VirtualDeviceService({
      databaseConnection: app.locals.databaseConnection,
      deviceRegistrationService: app.locals.deviceRegistrationService,
      keyManagementService: app.locals.keyManagementService,
      eventRepository: app.locals.eventRepository,
      liveEventBus: app.locals.liveEventBus,
      defaultGatewayHost: '127.0.0.1',
      defaultGatewayPort: port,
      authHeaderName: 'x-dev-pushcommkey',
    });
    virtualServiceRef = virtualService;

    // 1. Create virtual K30 Pro with default identity.
    const created = await virtualService.createDevice({
      displayName: 'Main Entrance Terminal',
      serialNumber: 'SIM-K30PRO-001',
      gatewayHost: '127.0.0.1',
      gatewayPort: port,
    });
    assert.equal(created.manufacturer, 'eSSL');
    assert.equal(created.model, 'K30 Pro');
    assert.equal(created.serialNumber, 'SIM-K30PRO-001');
    assert.equal(created.hardwareProtocolStatus, 'UNKNOWN');
    assert.equal(created.protocolMode, 'synthetic-adms');

    // Virtual device automatically appears in /api/v1/devices labelled as virtual,
    // while ?origin=physical remains strictly isolated.
    const allDevices = await (await fetch(`${baseUrl}/api/v1/devices`)).json();
    assert.equal(allDevices.items.length, 1);
    assert.equal(allDevices.items[0].serialNumber, 'SIM-K30PRO-001');
    assert.equal(allDevices.items[0].deviceOrigin, 'virtual');

    const physList = await (await fetch(`${baseUrl}/api/v1/devices?origin=physical`)).json();
    assert.equal(physList.items.length, 0);

    const virtList = await (await fetch(`${baseUrl}/api/v1/devices?origin=virtual`)).json();
    assert.equal(virtList.items.length, 1);
    assert.equal(virtList.items[0].serialNumber, 'SIM-K30PRO-001');

    // 2. Start and connect via real HTTP GET /iclock/getrequest handshake.
    await virtualService.startDevice(created.id);
    const connected = await virtualService.connectDevice(created.id);
    assert.equal(connected.handshake.success, true);
    assert.equal(connected.handshake.responseStatus, 200);
    assert.equal(connected.device.connectionState, 'CONNECTED');

    // Sensitive auth header MUST be redacted in virtual communication logs.
    assert.equal(connected.handshake.requestHeaders['x-dev-pushcommkey'], '[REDACTED]');

    // 3. Scan fingerprint for Rahul Sharma (101) IN -> real HTTP POST /iclock/cdata.
    const scan1 = await virtualService.scanAttendance(created.id, {
      employeeId: '101',
      direction: 'IN',
      deviceTimestamp: '2026-12-31 10:15:00',
      scenario: 'normal',
    });
    assert.equal(scan1.attendance.outcome, 'ACCEPTED');
    assert.equal(scan1.attendance.source, 'SIMULATED');
    assert.equal(scan1.log.requestPayload, '101\t2026-12-31 10:15:00\t0\t1\t0');
    assert.equal(scan1.log.responseStatus, 200);
    assert.ok(scan1.attendance.gatewayEventId);

    // Verify SQLite event_origin is authoritatively tagged 'simulated'.
    const storedEvt = app.locals.eventRepository.findById(scan1.attendance.gatewayEventId);
    assert.equal(storedEvt.eventOrigin, 'simulated');

    // Wait for async EventProcessingWorker + PingDeliveryWorker -> MockPingServer.
    await waitFor(() => {
      const evt = app.locals.eventRepository.findById(scan1.attendance.gatewayEventId);
      return evt && evt.status === 'PROCESSED' && evt.deliveryStatus === 'DELIVERED';
    });

    const deliveries = virtualService.listMockPingDeliveries(10);
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].source, 'SIMULATED');
    assert.equal(deliveries[0].deviceSerial, 'SIM-K30PRO-001');
    assert.equal(deliveries[0].payload.employeeIdentifier, '101');

    // 4. Duplicate event scenario deduplicates via real gateway dedup_key.
    const dupScan = await virtualService.scanAttendance(created.id, {
      employeeId: '101',
      direction: 'IN',
      scenario: 'duplicate_event',
    });
    assert.equal(dupScan.attendance.outcome, 'DUPLICATE');
    assert.equal(dupScan.attendance.duplicate, true);
    assert.equal(dupScan.attendance.gatewayEventId, scan1.attendance.gatewayEventId);

    // 4b. Second normal IN punch for same employee on same calendar day is rejected (409).
    const secondInSameDay = await virtualService.scanAttendance(created.id, {
      employeeId: '101',
      direction: 'IN',
      deviceTimestamp: '2026-12-31 11:30:00',
      scenario: 'normal',
    });
    assert.equal(secondInSameDay.attendance.outcome, 'REJECTED');
    assert.equal(secondInSameDay.log.responseStatus, 409);
    assert.match(secondInSameDay.log.errorMessage, /only 1 in/i);

    // OUT on the same day is allowed, and IN on the next calendar day is allowed.
    const outSameDay = await virtualService.scanAttendance(created.id, {
      employeeId: '101',
      direction: 'OUT',
      deviceTimestamp: '2026-12-31 18:00:00',
      scenario: 'normal',
    });
    assert.equal(outSameDay.attendance.outcome, 'ACCEPTED');
    assert.equal(outSameDay.log.requestPayload, '101\t2026-12-31 18:00:00\t1\t1\t0');

    const inNextDay = await virtualService.scanAttendance(created.id, {
      employeeId: '101',
      direction: 'IN',
      deviceTimestamp: '2027-01-01 09:00:00',
      scenario: 'normal',
    });
    assert.equal(inNextDay.attendance.outcome, 'ACCEPTED');
    assert.equal(inNextDay.log.requestPayload, '101\t2027-01-01 09:00:00\t0\t1\t0');

    // 5. Invalid authentication fails through real AuthenticationMiddleware (401).
    const badAuth = await virtualService.scanAttendance(created.id, {
      employeeId: '102',
      direction: 'IN',
      scenario: 'invalid_auth',
    });
    assert.equal(badAuth.attendance.outcome, 'REJECTED');
    assert.equal(badAuth.log.responseStatus, 401);

    // 6. Malformed payload fails through Express JSON parser (400).
    const badPayload = await virtualService.scanAttendance(created.id, {
      employeeId: '103',
      direction: 'OUT',
      scenario: 'malformed_payload',
    });
    assert.equal(badPayload.attendance.outcome, 'REJECTED');
    assert.equal(badPayload.log.responseStatus, 400);

    // 7. Disabled device fails through real DeviceManager / AdmsDeviceAdapter (403).
    virtualService.setGatewayRegistrationDisabled(created.id, true);
    const disabledScan = await virtualService.scanAttendance(created.id, {
      employeeId: '101',
      direction: 'OUT',
      scenario: 'normal',
    });
    assert.equal(disabledScan.attendance.outcome, 'REJECTED');
    assert.equal(disabledScan.log.responseStatus, 403);
    virtualService.setGatewayRegistrationDisabled(created.id, false);

    // 8. Simulated Wi-Fi disconnect, gateway unreachable, and timeout never fabricate 200 OK.
    const wifiOff = await virtualService.scanAttendance(created.id, {
      employeeId: '101',
      direction: 'IN',
      scenario: 'wifi_disconnected',
    });
    assert.equal(wifiOff.attendance.outcome, 'NETWORK_ERROR');
    assert.equal(wifiOff.log.responseStatus, null);

    const unreachable = await virtualService.scanAttendance(created.id, {
      employeeId: '101',
      direction: 'IN',
      scenario: 'gateway_unreachable',
    });
    assert.equal(unreachable.attendance.outcome, 'NETWORK_ERROR');

    const timedOut = await virtualService.scanAttendance(created.id, {
      employeeId: '101',
      direction: 'IN',
      scenario: 'timeout',
    });
    assert.equal(timedOut.attendance.outcome, 'NETWORK_ERROR');

    // 9. Command poll & diagnostic callback hit real /iclock endpoints honestly.
    const cmdPoll = await virtualService.pollCommands(created.id);
    assert.equal(cmdPoll.log.responseStatus, 200);
    assert.equal(cmdPoll.commandsQueued, 0);

    const cmdAck = await virtualService.sendCommandAckCallback(created.id, {
      commandType: 'DIAGNOSTIC_ACK',
    });
    assert.equal(cmdAck.log.responseStatus, 200);
    assert.equal(cmdAck.command.status, 'ACKNOWLEDGED');

    // 10. Ping outage + recovery retry delivers once restored.
    mockPing.setMode('server_error');
    const scanOutage = await virtualService.scanAttendance(created.id, {
      employeeId: '102',
      direction: 'OUT',
      scenario: 'normal',
    });
    assert.equal(scanOutage.attendance.outcome, 'ACCEPTED');

    await waitFor(() => {
      const evt = app.locals.eventRepository.findById(scanOutage.attendance.gatewayEventId);
      return evt && evt.status === 'PROCESSED' && evt.deliveryAttempts >= 1;
    });

    mockPing.setMode('accept');
    app.locals.eventRepository.requeueDelivery(scanOutage.attendance.gatewayEventId, null);
    await waitFor(() => {
      const evt = app.locals.eventRepository.findById(scanOutage.attendance.gatewayEventId);
      return evt && evt.deliveryStatus === 'DELIVERED';
    });

    // 11. Origin filter on /api/v1/events strictly isolates physical vs simulated.
    const simEvents = await (await fetch(`${baseUrl}/api/v1/events?origin=simulated`)).json();
    const physEvents = await (await fetch(`${baseUrl}/api/v1/events?origin=physical`)).json();
    assert.ok(simEvents.total >= 2);
    assert.equal(physEvents.total, 0);
  } finally {
    if (app && app.locals.eventWorker) await app.locals.eventWorker.stop();
    if (app && app.locals.pingDeliveryWorker) await app.locals.pingDeliveryWorker.stop();
    if (server) await new Promise((resolve) => server.close(resolve));
    if (mockPing) await mockPing.stop();
    if (app && app.locals.databaseConnection) app.locals.databaseConnection.close();
    cleanup(dir);
  }
});

test('Virtual device router strictly fails closed (403) in production mode', async () => {
  const express = require('express');
  const prodApp = express();
  prodApp.use(
    '/api/v1/virtual',
    createVirtualDeviceRouter({
      virtualDeviceService: {},
      config: { isProduction: true },
    })
  );

  const srv = prodApp.listen(0, '127.0.0.1');
  await new Promise((resolve) => srv.once('listening', resolve));
  const { port } = srv.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/virtual/devices`);
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.code, 'SIMULATOR_DISABLED_IN_PRODUCTION');
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});
