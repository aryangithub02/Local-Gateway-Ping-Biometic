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
const { EventService, EVENT_STATUSES } = require('../src/services/eventService');
const { EventParserRegistry, FAILURE_CATEGORIES } = require('../src/parsers/eventParser');
const { SyntheticDevEventParser } = require('../src/parsers/syntheticDevParser');
const { EventProcessingWorker } = require('../src/workers/eventProcessingWorker');
const { createApp } = require('../src/server');

function makeTempDb(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pushcommkey-phase4-'));
  return {
    dir,
    dbPath: path.join(dir, `${name}.sqlite`),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function makeRegistry() {
  return new EventParserRegistry([new SyntheticDevEventParser()]);
}

function ingestSynthetic(service, index, overrides = {}) {
  return service.ingestEvent({
    deviceSerial: overrides.deviceSerial || 'SN-WKR-01',
    endpoint: '/iclock/cdata',
    method: 'POST',
    query: overrides.query || {
      SN: overrides.deviceSerial || 'SN-WKR-01',
      table: overrides.tableName || 'ATTLOG',
      Stamp: String(5000 + index),
    },
    contentType: overrides.contentType || 'text/plain',
    parsedBody:
      overrides.parsedBody !== undefined
        ? overrides.parsedBody
        : `${100 + index}\t2026-12-30 09:${String(index % 60).padStart(2, '0')}:00\t0\t1`,
  }).event;
}

test('validates worker environment configuration and prevents startup when disabled', () => {
  const disabledCfg = buildConfig({
    NODE_ENV: 'test',
    DB_PATH: ':memory:',
    EVENT_WORKER_ENABLED: 'false',
    EVENT_WORKER_POLL_INTERVAL_MS: '250',
    EVENT_WORKER_BATCH_SIZE: '4',
    EVENT_WORKER_CONCURRENCY: '2',
  });
  assert.equal(disabledCfg.worker.enabled, false);
  assert.equal(disabledCfg.worker.pollIntervalMs, 250);
  assert.equal(disabledCfg.worker.batchSize, 4);
  assert.equal(disabledCfg.worker.concurrency, 2);

  assert.throws(
    () => buildConfig({ EVENT_WORKER_POLL_INTERVAL_MS: '0' }),
    /EVENT_WORKER_POLL_INTERVAL_MS/
  );
  assert.throws(
    () => buildConfig({ EVENT_WORKER_BATCH_SIZE: '999' }),
    /EVENT_WORKER_BATCH_SIZE/
  );
  assert.throws(
    () => buildConfig({ EVENT_WORKER_CONCURRENCY: '100' }),
    /EVENT_WORKER_CONCURRENCY/
  );
  assert.throws(
    () =>
      buildConfig({
        EVENT_WORKER_RETRY_BASE_DELAY_MS: '5000',
        EVENT_WORKER_RETRY_MAX_DELAY_MS: '1000',
      }),
    /EVENT_WORKER_RETRY_MAX_DELAY_MS/
  );

  const conn = createDatabaseConnection({ path: ':memory:' });
  initializeDatabase(conn);
  const service = new EventService(new EventRepository(conn));
  const worker = new EventProcessingWorker({
    eventService: service,
    parserRegistry: makeRegistry(),
    enabled: false,
    logEvents: false,
  });

  assert.equal(worker.start(), false);
  assert.equal(worker.getStatus().running, false);
  conn.close();
});

test('discovers and processes pending events asynchronously while preserving raw payloads and respecting batch limits', async () => {
  const temp = makeTempDb('batch');
  try {
    const conn = createDatabaseConnection({ path: temp.dbPath });
    initializeDatabase(conn);
    const service = new EventService(new EventRepository(conn));
    const logs = [];

    const e1 = ingestSynthetic(service, 1, {
      query: { SN: 'SN-WKR-01', table: 'ATTLOG', Stamp: '5001', dev_pushcommkey: 'SUPER_SECRET_KEY_123' },
    });
    const e2 = ingestSynthetic(service, 2);
    const e3 = ingestSynthetic(service, 3);

    const worker = new EventProcessingWorker({
      eventService: service,
      parserRegistry: makeRegistry(),
      batchSize: 2,
      concurrency: 2,
      logEvents: false,
      onLog: (entry) => logs.push(entry),
    });

    // First cycle respects batch size limit (2 of 3 claimed).
    const cycle1 = await worker.runOnce();
    assert.equal(cycle1.claimed, 2);
    assert.equal(cycle1.processed, 2);
    assert.equal(service.getPendingEvents().length, 1);

    // Second cycle picks up remaining event.
    const cycle2 = await worker.runOnce();
    assert.equal(cycle2.claimed, 1);
    assert.equal(cycle2.processed, 1);
    assert.equal(service.getPendingEvents().length, 0);

    const stored1 = service.getEventById(e1.id);
    assert.equal(stored1.status, EVENT_STATUSES.PROCESSED);
    assert.equal(stored1.rawPayload, e1.rawPayload); // Raw payload preserved unchanged.
    assert.equal(stored1.parserName, 'synthetic-dev-v1');
    assert.equal(stored1.normalizedEvents.length, 1);
    assert.equal(stored1.normalizedEvents[0].punchType, null); // Optional field not invented.
    assert.ok(stored1.processedAt);
    assert.ok(stored1.processingDurationMs >= 0);

    assert.equal(service.getEventById(e2.id).status, EVENT_STATUSES.PROCESSED);
    assert.equal(service.getEventById(e3.id).status, EVENT_STATUSES.PROCESSED);

    // Structured logs must contain required metadata and never leak secrets or raw payloads.
    const completeLog = logs.find((entry) => entry.stage === 'complete' && entry.eventId === e1.id);
    assert.ok(completeLog);
    assert.equal(completeLog.deviceSerial, 'SN-WKR-01');
    assert.equal(completeLog.parserName, 'synthetic-dev-v1');
    assert.equal(completeLog.result, 'processed');
    assert.equal(typeof completeLog.durationMs, 'number');
    assert.equal(JSON.stringify(logs).includes('SUPER_SECRET_KEY_123'), false);
    assert.equal(JSON.stringify(logs).includes(e1.rawPayload), false);

    conn.close();
  } finally {
    temp.cleanup();
  }
});

test('prevents duplicate claiming and processing across concurrent workers sharing a SQLite database', async () => {
  const temp = makeTempDb('concurrency');
  try {
    const connA = createDatabaseConnection({ path: temp.dbPath, busyTimeoutMs: 5000 });
    const connB = createDatabaseConnection({ path: temp.dbPath, busyTimeoutMs: 5000 });
    initializeDatabase(connA);

    const serviceA = new EventService(new EventRepository(connA));
    const serviceB = new EventService(new EventRepository(connB));

    for (let i = 0; i < 8; i += 1) {
      ingestSynthetic(serviceA, i);
    }

    const claimedIdsByWorker = new Map();
    const recordClaim = (workerName) => async ({ event }) => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      const existingOwner = claimedIdsByWorker.get(event.id);
      assert.equal(existingOwner, undefined, `Event ${event.id} processed twice by ${existingOwner} and ${workerName}`);
      claimedIdsByWorker.set(event.id, workerName);
    };

    const workerA = new EventProcessingWorker({
      workerId: 'worker-A',
      eventService: serviceA,
      parserRegistry: makeRegistry(),
      batchSize: 8,
      concurrency: 4,
      logEvents: false,
      postParseHandler: recordClaim('worker-A'),
    });

    const workerB = new EventProcessingWorker({
      workerId: 'worker-B',
      eventService: serviceB,
      parserRegistry: makeRegistry(),
      batchSize: 8,
      concurrency: 4,
      logEvents: false,
      postParseHandler: recordClaim('worker-B'),
    });

    // Run both workers simultaneously against the exact same SQLite file.
    const [resA, resB] = await Promise.all([workerA.runOnce(), workerB.runOnce()]);
    assert.equal(resA.claimed + resB.claimed, 8);
    assert.equal(resA.processed + resB.processed, 8);
    assert.equal(claimedIdsByWorker.size, 8);
    assert.equal(serviceA.getPendingEvents().length, 0);

    connA.close();
    connB.close();
  } finally {
    temp.cleanup();
  }
});

test('handles SQLite lock contention safely without crashing or corrupting event state', async () => {
  const temp = makeTempDb('busy');
  try {
    const conn = createDatabaseConnection({ path: temp.dbPath, busyTimeoutMs: 50 });
    initializeDatabase(conn);
    const service = new EventService(new EventRepository(conn));
    const evt = ingestSynthetic(service, 1);

    // Simulate a transient SQLITE_BUSY error during claiming.
    const originalClaim = service.claimPendingEvents.bind(service);
    let injectedOnce = false;
    service.claimPendingEvents = (...args) => {
      if (!injectedOnce) {
        injectedOnce = true;
        const err = new Error('SQLITE_BUSY: database is locked');
        err.errcode = 5;
        throw err;
      }
      return originalClaim(...args);
    };

    const logs = [];
    const worker = new EventProcessingWorker({
      eventService: service,
      parserRegistry: makeRegistry(),
      logEvents: false,
      onLog: (entry) => logs.push(entry),
    });

    const busyCycle = await worker.runOnce();
    assert.equal(busyCycle.busy, true);
    assert.equal(busyCycle.claimed, 0);
    assert.equal(service.getEventById(evt.id).status, EVENT_STATUSES.PENDING_PROCESSING);
    assert.ok(logs.some((entry) => entry.result === 'busy_skipped'));

    // Next cycle recovers cleanly and processes the event.
    const nextCycle = await worker.runOnce();
    assert.equal(nextCycle.processed, 1);
    assert.equal(service.getEventById(evt.id).status, EVENT_STATUSES.PROCESSED);

    conn.close();
  } finally {
    temp.cleanup();
  }
});

test('isolates individual event failures, preserves unsupported/malformed records, and continues processing subsequent events', async () => {
  const temp = makeTempDb('failures');
  try {
    const conn = createDatabaseConnection({ path: temp.dbPath });
    initializeDatabase(conn);
    const service = new EventService(new EventRepository(conn), { maxRetries: 3 });

    const badMalformed = ingestSynthetic(service, 1, { parsedBody: 'broken-line-no-tab' });
    const unsupported = ingestSynthetic(service, 2, {
      tableName: 'UNKNOWN_BIN_TABLE',
      parsedBody: 'some-unrecognized-format',
    });
    const valid = ingestSynthetic(service, 3);

    const worker = new EventProcessingWorker({
      eventService: service,
      parserRegistry: makeRegistry(),
      batchSize: 10,
      concurrency: 2,
      logEvents: false,
    });

    // Respects concurrency=2: first cycle processes both failing events without halting.
    const cycle1 = await worker.runOnce();
    assert.equal(cycle1.claimed, 2);
    assert.equal(cycle1.failed, 2);
    assert.equal(cycle1.processed, 0);

    // Subsequent cycle continues cleanly and processes the valid event.
    const cycle2 = await worker.runOnce();
    assert.equal(cycle2.claimed, 1);
    assert.equal(cycle2.processed, 1);
    assert.equal(cycle2.failed, 0);

    const storedBad = service.getEventById(badMalformed.id);
    assert.equal(storedBad.status, EVENT_STATUSES.PROCESSING_FAILED);
    assert.equal(storedBad.lastErrorCategory, FAILURE_CATEGORIES.PARSER_MALFORMED);
    assert.equal(storedBad.rawPayload, 'broken-line-no-tab');
    assert.equal(storedBad.nextRetryAt, null); // Non-retryable — preserved for inspection.

    const storedUnsupported = service.getEventById(unsupported.id);
    assert.equal(storedUnsupported.status, EVENT_STATUSES.PROCESSING_FAILED);
    assert.equal(storedUnsupported.lastErrorCategory, FAILURE_CATEGORIES.PARSER_UNSUPPORTED);
    assert.equal(storedUnsupported.rawPayload, 'some-unrecognized-format');
    assert.equal(storedUnsupported.nextRetryAt, null);

    assert.equal(service.getEventById(valid.id).status, EVENT_STATUSES.PROCESSED);

    // Non-retryable failures must NOT be auto-requeued on subsequent polls.
    const next = await worker.runOnce();
    assert.equal(next.claimed, 0);
    assert.equal(service.getFailedEvents().length, 2);

    conn.close();
  } finally {
    temp.cleanup();
  }
});

test('enforces retry backoff, maxRetries limit, and recovers stale PROCESSING events after restart', async () => {
  const temp = makeTempDb('retry-recovery');
  try {
    let fakeNowMs = Date.parse('2026-12-30T12:00:00.000Z');
    const nowFn = () => new Date(fakeNowMs);

    const conn1 = createDatabaseConnection({ path: temp.dbPath });
    initializeDatabase(conn1);
    const service1 = new EventService(new EventRepository(conn1), {
      maxRetries: 2,
      retryBaseDelayMs: 1000,
      retryMaxDelayMs: 10000,
    });

    const evt = ingestSynthetic(service1, 1);
    const flakyWorker = new EventProcessingWorker({
      workerId: 'flaky-worker',
      eventService: service1,
      parserRegistry: makeRegistry(),
      retryBaseDelayMs: 1000,
      retryMaxDelayMs: 10000,
      processingTimeoutMs: 5000,
      logEvents: false,
      now: nowFn,
      postParseHandler: async () => {
        throw new Error('Simulated transient downstream error');
      },
    });

    // Attempt 1 fails -> retryCount=1, nextRetryAt = +1000ms.
    await flakyWorker.runOnce();
    const afterFail1 = service1.getEventById(evt.id);
    assert.equal(afterFail1.status, EVENT_STATUSES.PROCESSING_FAILED);
    assert.equal(afterFail1.retryCount, 1);
    assert.equal(afterFail1.lastErrorCategory, FAILURE_CATEGORIES.TRANSIENT_ERROR);
    assert.equal(afterFail1.nextRetryAt, new Date(fakeNowMs + 1000).toISOString());

    // Before backoff elapses, event MUST NOT be requeued.
    fakeNowMs += 500;
    assert.equal((await flakyWorker.runOnce()).claimed, 0);
    assert.equal(service1.getEventById(evt.id).status, EVENT_STATUSES.PROCESSING_FAILED);

    // After backoff elapses, attempt 2 runs and exhausts maxRetries (2).
    fakeNowMs += 600;
    await flakyWorker.runOnce();
    const afterFail2 = service1.getEventById(evt.id);
    assert.equal(afterFail2.status, EVENT_STATUSES.PROCESSING_FAILED);
    assert.equal(afterFail2.retryCount, 2);
    assert.equal(afterFail2.nextRetryAt, null); // Exhausted — no unlimited retry loop.

    // Stale PROCESSING event simulated as abandoned by crashed worker before restart.
    const staleEvt = ingestSynthetic(service1, 2);
    service1.claimPendingEvents('crashed-worker', 1, new Date(fakeNowMs));
    assert.equal(service1.getEventById(staleEvt.id).status, EVENT_STATUSES.PROCESSING);
    conn1.close();

    // Simulate process restart beyond processingTimeoutMs (5000ms).
    fakeNowMs += 6000;
    const conn2 = createDatabaseConnection({ path: temp.dbPath });
    const service2 = new EventService(new EventRepository(conn2), {
      maxRetries: 2,
      retryBaseDelayMs: 1000,
      retryMaxDelayMs: 10000,
    });
    const recoveryWorker = new EventProcessingWorker({
      workerId: 'recovery-worker',
      eventService: service2,
      parserRegistry: makeRegistry(),
      retryBaseDelayMs: 1000,
      retryMaxDelayMs: 10000,
      processingTimeoutMs: 5000,
      logEvents: false,
      now: nowFn,
    });

    const recovered = recoveryWorker.recoverStale();
    assert.equal(recovered.requeued.length, 1);
    assert.equal(recovered.requeued[0].id, staleEvt.id);
    assert.equal(recovered.requeued[0].retryCount, 1);
    assert.equal(recovered.requeued[0].lastErrorCategory, FAILURE_CATEGORIES.STALE_LOCK_TIMEOUT);

    // Exhausted event stays preserved after restart and is not auto-requeued.
    assert.equal(service2.getEventById(evt.id).status, EVENT_STATUSES.PROCESSING_FAILED);
    assert.equal(service2.getEventById(evt.id).retryCount, 2);

    // Once stale event backoff passes, recovery worker processes it cleanly to PROCESSED.
    fakeNowMs += 1500;
    const postRecovery = await recoveryWorker.runOnce();
    assert.equal(postRecovery.processed, 1);
    assert.equal(service2.getEventById(staleEvt.id).status, EVENT_STATUSES.PROCESSED);

    conn2.close();
  } finally {
    temp.cleanup();
  }
});

test('server integration keeps commit-before-ACK independent of async worker and supports graceful shutdown', async () => {
  const temp = makeTempDb('server-integration');
  try {
    const cfg = buildConfig({
      NODE_ENV: 'test',
      DB_PATH: temp.dbPath,
      KEY_STORAGE_DRIVER: 'sqlite',
      AUTH_ENABLED: 'false',
      EVENT_WORKER_ENABLED: 'true',
      EVENT_WORKER_POLL_INTERVAL_MS: '50',
      EVENT_WORKER_BATCH_SIZE: '5',
      EVENT_WORKER_CONCURRENCY: '2',
      LOG_REQUESTS: 'false',
      LOG_AUTH_EVENTS: 'false',
      EVENT_WORKER_LOG_EVENTS: 'false',
    });

    const app = createApp({ config: cfg, printToConsole: false, startWorker: true });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const health = await (await fetch(`${baseUrl}/health`)).json();
      assert.ok(health.phase >= 4);
      assert.equal(health.worker.enabled, true);
      assert.equal(health.worker.running, true);

      const res = await fetch(`${baseUrl}/iclock/cdata?SN=SN-INT-01&table=ATTLOG&Stamp=9001`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: '301\t2026-12-30 14:30:00\t0\t1\tin',
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.persistence.persisted, true);
      const eventId = body.persistence.eventId;

      // Wait briefly for background worker to pick up and process the persisted event asynchronously.
      let stored = null;
      for (let i = 0; i < 30; i += 1) {
        stored = app.locals.eventService.getEventById(eventId);
        if (stored && stored.status === EVENT_STATUSES.PROCESSED) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }

      assert.equal(stored.status, EVENT_STATUSES.PROCESSED);
      assert.equal(stored.normalizedEvents[0].employeeUserId, '301');
      assert.equal(stored.normalizedEvents[0].punchType, 'in');
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await app.locals.eventWorker.stop();
      assert.equal(app.locals.eventWorker.getStatus().running, false);
      app.locals.databaseConnection.close();
    }
  } finally {
    temp.cleanup();
  }
});
