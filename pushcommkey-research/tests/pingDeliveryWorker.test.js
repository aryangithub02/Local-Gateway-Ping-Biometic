'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildConfig } = require('../src/config/config');
const { createDatabaseConnection } = require('../src/database/connection');
const { initializeDatabase } = require('../src/database/initialize');
const { EventRepository } = require('../src/repositories/eventRepository');
const {
  EventService,
  EVENT_STATUSES,
  DELIVERY_STATUSES,
} = require('../src/services/eventService');
const { EventParserRegistry } = require('../src/parsers/eventParser');
const { SyntheticDevEventParser } = require('../src/parsers/syntheticDevParser');
const { EventProcessingWorker } = require('../src/workers/eventProcessingWorker');
const { PingApiClient, DELIVERY_ERROR_CATEGORIES } = require('../src/integrations/ping/pingClient');
const { MockPingServer } = require('../src/integrations/ping/mockPingServer');
const { deriveIdempotencyKey } = require('../src/integrations/ping/deliverySerializer');
const { PingDeliveryWorker } = require('../src/workers/pingDeliveryWorker');
const { createApp } = require('../src/server');

function makeTempDb(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pushcommkey-phase5-'));
  return {
    dir,
    dbPath: path.join(dir, `${name}.sqlite`),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

async function processEventLocally(service, index, overrides = {}) {
  const { event } = service.ingestEvent({
    deviceSerial: overrides.deviceSerial || 'SN-DEL-01',
    endpoint: '/iclock/cdata',
    method: 'POST',
    query: {
      SN: overrides.deviceSerial || 'SN-DEL-01',
      table: 'ATTLOG',
      Stamp: String(7000 + index),
    },
    contentType: 'text/plain',
    parsedBody:
      overrides.parsedBody !== undefined
        ? overrides.parsedBody
        : `EMP-${100 + index}\t2026-12-30 09:${String(index % 60).padStart(2, '0')}:00\t0\t1`,
  });

  const parserWorker = new EventProcessingWorker({
    eventService: service,
    parserRegistry: new EventParserRegistry([new SyntheticDevEventParser()]),
    logEvents: false,
  });
  await parserWorker.runOnce();
  return service.getEventById(event.id);
}

test('separates local PROCESSED state from cloud delivery, skips unprocessed/empty events, and marks DELIVERED on success', async () => {
  const temp = makeTempDb('lifecycle');
  const mock = new MockPingServer({ nodeEnv: 'test', expectedToken: 'tok-live-secret' });
  const baseUrl = await mock.start();

  try {
    const conn = createDatabaseConnection({ path: temp.dbPath });
    initializeDatabase(conn);
    const service = new EventService(new EventRepository(conn));

    // Unprocessed event must never be claimable for delivery.
    const unprocessed = service.ingestEvent({
      deviceSerial: 'SN-DEL-01',
      endpoint: '/iclock/cdata',
      method: 'POST',
      query: { SN: 'SN-DEL-01', table: 'ATTLOG', Stamp: '1' },
      contentType: 'text/plain',
      parsedBody: 'EMP-999\t2026-12-30 08:00:00',
    }).event;
    assert.equal(unprocessed.deliveryStatus, null);
    assert.equal(service.claimPendingDeliveries('w-check', 10).length, 0);

    // Process it locally -> becomes PENDING_DELIVERY, NOT DELIVERED.
    const parserWorker = new EventProcessingWorker({
      eventService: service,
      parserRegistry: new EventParserRegistry([new SyntheticDevEventParser()]),
      logEvents: false,
    });
    await parserWorker.runOnce();
    const processed = service.getEventById(unprocessed.id);
    assert.equal(processed.status, EVENT_STATUSES.PROCESSED);
    assert.equal(processed.deliveryStatus, DELIVERY_STATUSES.PENDING_DELIVERY);

    // Empty heartbeat becomes PROCESSED with deliveryStatus = null (not sent to Ping).
    const heartbeat = await processEventLocally(service, 2, { parsedBody: '' });
    assert.equal(heartbeat.status, EVENT_STATUSES.PROCESSED);
    assert.equal(heartbeat.deliveryStatus, null);

    const logs = [];
    const client = new PingApiClient({ baseUrl, mode: 'mock', token: 'tok-live-secret' });
    const deliveryWorker = new PingDeliveryWorker({
      eventService: service,
      pingClient: client,
      logEvents: false,
      onLog: (entry) => logs.push(entry),
    });

    const cycle = await deliveryWorker.runOnce();
    assert.equal(cycle.claimed, 1);
    assert.equal(cycle.delivered, 1);

    const delivered = service.getEventById(unprocessed.id);
    assert.equal(delivered.deliveryStatus, DELIVERY_STATUSES.DELIVERED);
    assert.equal(delivered.deliveryAttempts, 1);
    assert.ok(delivered.deliveredAt);
    assert.ok(delivered.pingResponseReference);
    assert.equal(delivered.rawPayload, unprocessed.rawPayload); // Raw payload unchanged.

    // Delivery logs must never leak API token, raw payloads, or employee identifiers.
    const logText = JSON.stringify(logs);
    assert.equal(logText.includes('tok-live-secret'), false);
    assert.equal(logText.includes('EMP-999'), false);
    assert.equal(logText.includes('2026-12-30 08:00:00'), false);

    // Persists across close/reopen.
    conn.close();
    const conn2 = createDatabaseConnection({ path: temp.dbPath });
    const service2 = new EventService(new EventRepository(conn2));
    assert.equal(service2.getEventById(unprocessed.id).deliveryStatus, DELIVERY_STATUSES.DELIVERED);
    conn2.close();
  } finally {
    await mock.stop();
    temp.cleanup();
  }
});

test('retries with stable idempotency key, respects Retry-After and backoff, enforces max attempts, and recovers stale DELIVERING events', async () => {
  const temp = makeTempDb('retry-recovery');
  const mock = new MockPingServer({ nodeEnv: 'test' });
  const baseUrl = await mock.start();

  try {
    let fakeNowMs = Date.parse('2026-12-30T15:00:00.000Z');
    const nowFn = () => new Date(fakeNowMs);

    const conn1 = createDatabaseConnection({ path: temp.dbPath });
    initializeDatabase(conn1);
    const service1 = new EventService(new EventRepository(conn1), {
      deliveryMaxAttempts: 2,
      deliveryRetryBaseDelayMs: 1000,
      deliveryRetryMaxDelayMs: 30000,
    });
    const client = new PingApiClient({ baseUrl, mode: 'mock', timeoutMs: 300 });
    const worker1 = new PingDeliveryWorker({
      workerId: 'del-w1',
      eventService: service1,
      pingClient: client,
      retryBaseDelayMs: 1000,
      retryMaxDelayMs: 30000,
      processingTimeoutMs: 5000,
      logEvents: false,
      now: nowFn,
    });

    // Event 1: rate limited (429 Retry-After: 5), then succeeds on retry.
    const evt1 = await processEventLocally(service1, 1);
    mock.setMode('rate_limit', { retryAfter: 5 });
    await worker1.runOnce();

    const after429 = service1.getEventById(evt1.id);
    assert.equal(after429.deliveryStatus, DELIVERY_STATUSES.DELIVERY_FAILED);
    assert.equal(after429.deliveryAttempts, 1);
    assert.equal(after429.deliveryLastErrorCategory, DELIVERY_ERROR_CATEGORIES.RATE_LIMITED);
    assert.equal(after429.deliveryNextRetryAt, new Date(fakeNowMs + 5000).toISOString());

    // Before Retry-After elapses, worker must NOT retry.
    fakeNowMs += 3000;
    assert.equal((await worker1.runOnce()).claimed, 0);

    // After Retry-After elapses, succeeds with identical idempotency key.
    fakeNowMs += 2500;
    mock.setMode('accept');
    const retryOk = await worker1.runOnce();
    assert.equal(retryOk.delivered, 1);
    assert.equal(service1.getEventById(evt1.id).deliveryStatus, DELIVERY_STATUSES.DELIVERED);
    assert.deepEqual(mock.getIdempotencyKeys(), [deriveIdempotencyKey(evt1.id)]);

    // Event 2: persistent 500 exhausts maxAttempts (2) and stays preserved for inspection.
    const evt2 = await processEventLocally(service1, 2);
    mock.setMode('server_error');
    await worker1.runOnce();
    fakeNowMs += 1500;
    await worker1.runOnce();
    const exhausted = service1.getEventById(evt2.id);
    assert.equal(exhausted.deliveryStatus, DELIVERY_STATUSES.DELIVERY_FAILED);
    assert.equal(exhausted.deliveryAttempts, 2);
    assert.equal(exhausted.deliveryNextRetryAt, null);

    // Event 3: stuck in DELIVERING by crashed worker, recovered after restart.
    const evt3 = await processEventLocally(service1, 3);
    service1.claimPendingDeliveries('crashed-del-worker', 1, new Date(fakeNowMs));
    assert.equal(service1.getEventById(evt3.id).deliveryStatus, DELIVERY_STATUSES.DELIVERING);
    conn1.close();

    // Restart beyond timeout (5000ms).
    fakeNowMs += 6000;
    const conn2 = createDatabaseConnection({ path: temp.dbPath });
    const service2 = new EventService(new EventRepository(conn2), {
      deliveryMaxAttempts: 2,
      deliveryRetryBaseDelayMs: 1000,
      deliveryRetryMaxDelayMs: 30000,
    });
    const worker2 = new PingDeliveryWorker({
      workerId: 'del-w2',
      eventService: service2,
      pingClient: client,
      retryBaseDelayMs: 1000,
      retryMaxDelayMs: 30000,
      processingTimeoutMs: 5000,
      logEvents: false,
      now: nowFn,
    });

    const recovered = worker2.recoverStale();
    assert.equal(recovered.requeued.length, 1);
    assert.equal(recovered.requeued[0].id, evt3.id);
    assert.equal(recovered.requeued[0].deliveryAttempts, 1);

    // Exhausted event preserved after restart.
    assert.equal(service2.getEventById(evt2.id).deliveryStatus, DELIVERY_STATUSES.DELIVERY_FAILED);
    assert.equal(service2.getEventById(evt2.id).deliveryAttempts, 2);

    // Recovery worker delivers recovered event after backoff.
    fakeNowMs += 1500;
    mock.setMode('accept');
    const postRecovery = await worker2.runOnce();
    assert.equal(postRecovery.delivered, 1);
    assert.equal(service2.getEventById(evt3.id).deliveryStatus, DELIVERY_STATUSES.DELIVERED);

    conn2.close();
  } finally {
    await mock.stop();
    temp.cleanup();
  }
});

test('prevents concurrent delivery workers from claiming the same event and verifies claim ownership', async () => {
  const temp = makeTempDb('concurrency');
  const mock = new MockPingServer({ nodeEnv: 'test' });
  const baseUrl = await mock.start();

  try {
    const connA = createDatabaseConnection({ path: temp.dbPath, busyTimeoutMs: 5000 });
    const connB = createDatabaseConnection({ path: temp.dbPath, busyTimeoutMs: 5000 });
    initializeDatabase(connA);

    const serviceA = new EventService(new EventRepository(connA));
    const serviceB = new EventService(new EventRepository(connB));

    for (let i = 0; i < 6; i += 1) {
      await processEventLocally(serviceA, i);
    }

    const client = new PingApiClient({ baseUrl, mode: 'mock' });
    const workerA = new PingDeliveryWorker({
      workerId: 'del-A',
      eventService: serviceA,
      pingClient: client,
      batchSize: 6,
      concurrency: 3,
      logEvents: false,
    });
    const workerB = new PingDeliveryWorker({
      workerId: 'del-B',
      eventService: serviceB,
      pingClient: client,
      batchSize: 6,
      concurrency: 3,
      logEvents: false,
    });

    const [resA, resB] = await Promise.all([workerA.runOnce(), workerB.runOnce()]);
    assert.equal(resA.claimed + resB.claimed, 6);
    assert.equal(resA.delivered + resB.delivered, 6);
    assert.equal(mock.getReceivedEvents().length, 6);

    // Ownership verification: stale worker cannot overwrite a claim held by another worker.
    const extra = await processEventLocally(serviceA, 99);
    serviceA.claimPendingDeliveries('owner-1', 1);
    const stolen = serviceB.markEventDelivered(extra.id, 'wrong-owner', {
      pingResponseReference: 'ref-bad',
    });
    assert.equal(stolen.updated, false);
    assert.equal(stolen.reason, 'CLAIM_LOST');
    assert.equal(serviceA.getEventById(extra.id).deliveryStatus, DELIVERY_STATUSES.DELIVERING);

    connA.close();
    connB.close();
  } finally {
    await mock.stop();
    temp.cleanup();
  }
});

test('Ping outage never blocks ADMS ingestion or drops locally processed events, and disabled delivery worker stays stopped', async () => {
  const temp = makeTempDb('outage-integration');
  const mock = new MockPingServer({ nodeEnv: 'test' });
  const baseUrl = await mock.start();
  mock.setMode('server_error');

  try {
    const cfg = buildConfig({
      NODE_ENV: 'test',
      DB_PATH: temp.dbPath,
      KEY_STORAGE_DRIVER: 'sqlite',
      AUTH_ENABLED: 'false',
      EVENT_WORKER_ENABLED: 'true',
      EVENT_WORKER_POLL_INTERVAL_MS: '40',
      PING_API_ENABLED: 'true',
      PING_API_MODE: 'mock',
      PING_API_BASE_URL: baseUrl,
      PING_API_TOKEN: 'hidden-ping-token',
      PING_WORKER_ENABLED: 'true',
      PING_WORKER_POLL_INTERVAL_MS: '50',
      PING_WORKER_RETRY_BASE_DELAY_MS: '50',
      PING_WORKER_RETRY_MAX_DELAY_MS: '200',
      LOG_REQUESTS: 'false',
      LOG_AUTH_EVENTS: 'false',
      EVENT_WORKER_LOG_EVENTS: 'false',
      PING_WORKER_LOG_EVENTS: 'false',
    });

    const app = createApp({
      config: cfg,
      printToConsole: false,
      startWorker: true,
      startDeliveryWorker: true,
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address();
    const appUrl = `http://127.0.0.1:${port}`;

    try {
      // /health exposes non-secret status and never leaks PING_API_TOKEN.
      const healthText = await (await fetch(`${appUrl}/health`)).text();
      assert.equal(healthText.includes('hidden-ping-token'), false);
      const health = JSON.parse(healthText);
      assert.equal(health.phase, 5);
      assert.equal(health.worker.running, true);
      assert.equal(health.deliveryWorker.running, true);
      assert.equal(health.ping.enabled, true);
      assert.equal(health.ping.tokenConfigured, true);

      // ADMS ingestion succeeds immediately even while Ping returns 500.
      const res = await fetch(`${appUrl}/iclock/cdata?SN=SN-OUT-01&table=ATTLOG&Stamp=999`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: 'EMP-555\t2026-12-30 16:00:00\t0\t1',
      });
      assert.equal(res.status, 200);
      const eventId = (await res.json()).persistence.eventId;

      // Wait for local processing + failed Ping attempt.
      let stored = null;
      for (let i = 0; i < 40; i += 1) {
        stored = app.locals.eventService.getEventById(eventId);
        if (stored && stored.status === EVENT_STATUSES.PROCESSED && stored.deliveryAttempts >= 1) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      assert.equal(stored.status, EVENT_STATUSES.PROCESSED);
      assert.equal(stored.deliveryStatus, DELIVERY_STATUSES.DELIVERY_FAILED);

      // Ping recovers -> delivery worker delivers the preserved event asynchronously.
      mock.setMode('accept');
      for (let i = 0; i < 40; i += 1) {
        stored = app.locals.eventService.getEventById(eventId);
        if (stored && stored.deliveryStatus === DELIVERY_STATUSES.DELIVERED) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      assert.equal(stored.deliveryStatus, DELIVERY_STATUSES.DELIVERED);
      assert.ok(stored.pingResponseReference);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await Promise.all([app.locals.eventWorker.stop(), app.locals.pingDeliveryWorker.stop()]);
      assert.equal(app.locals.pingDeliveryWorker.getStatus().running, false);
      app.locals.databaseConnection.close();
    }

    // Verify disabled delivery worker configuration stays stopped.
    const disabledCfg = buildConfig({
      NODE_ENV: 'test',
      DB_PATH: ':memory:',
      PING_API_ENABLED: 'false',
      PING_WORKER_ENABLED: 'false',
      LOG_REQUESTS: 'false',
      LOG_AUTH_EVENTS: 'false',
    });
    const disabledApp = createApp({
      config: disabledCfg,
      printToConsole: false,
      startDeliveryWorker: true,
    });
    assert.equal(disabledApp.locals.pingDeliveryWorker.getStatus().running, false);
    disabledApp.locals.databaseConnection.close();
  } finally {
    await mock.stop();
    temp.cleanup();
  }
});
