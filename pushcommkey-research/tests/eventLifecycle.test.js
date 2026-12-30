'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDatabaseConnection } = require('../src/database/connection');
const { initializeDatabase } = require('../src/database/initialize');
const { EventRepository } = require('../src/repositories/eventRepository');
const { EventService, EVENT_STATUSES } = require('../src/services/eventService');

function makeTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pushcommkey-lifecycle-'));
  const dbPath = path.join(dir, 'lifecycle.sqlite');
  return {
    dir,
    dbPath,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('transitions events through valid lifecycle stages and rejects invalid transitions', () => {
  const temp = makeTempDb();
  try {
    const conn = createDatabaseConnection({ path: temp.dbPath });
    initializeDatabase(conn);
    const service = new EventService(new EventRepository(conn), { maxRetries: 2 });

    const { event } = service.ingestEvent({
      deviceSerial: 'SN-LC-01',
      endpoint: '/iclock/cdata',
      method: 'POST',
      query: { SN: 'SN-LC-01', table: 'ATTLOG', Stamp: '2001' },
      contentType: 'text/plain',
      parsedBody: '201\t2026-12-30 12:00:00\t0\t1\t0\t0',
    });

    assert.equal(event.status, EVENT_STATUSES.PENDING_PROCESSING);
    assert.equal(service.getPendingEvents().length, 1);

    // Invalid direct skip: PENDING_PROCESSING -> PROCESSED.
    assert.throws(
      () => service.transitionStatus(event.id, EVENT_STATUSES.PROCESSED),
      /Invalid event status transition/
    );

    const processing = service.transitionStatus(event.id, EVENT_STATUSES.PROCESSING);
    assert.equal(processing.status, EVENT_STATUSES.PROCESSING);

    const processed = service.transitionStatus(event.id, EVENT_STATUSES.PROCESSED);
    assert.equal(processed.status, EVENT_STATUSES.PROCESSED);
    assert.ok(processed.processedAt);
    assert.equal(processed.lastError, null);
    assert.equal(service.getPendingEvents().length, 0);

    // Terminal state cannot transition back.
    assert.throws(
      () => service.transitionStatus(event.id, EVENT_STATUSES.PENDING_PROCESSING),
      /Invalid event status transition/
    );

    conn.close();
  } finally {
    temp.cleanup();
  }
});

test('retries failed events up to maxRetries, separates exhausted events, and persists across restart', () => {
  const temp = makeTempDb();
  try {
    const conn1 = createDatabaseConnection({ path: temp.dbPath });
    initializeDatabase(conn1);
    const service1 = new EventService(new EventRepository(conn1), { maxRetries: 2 });

    const { event } = service1.ingestEvent({
      deviceSerial: 'SN-LC-02',
      endpoint: '/iclock/cdata',
      method: 'POST',
      query: { SN: 'SN-LC-02', table: 'ATTLOG', Stamp: '3001' },
      contentType: 'text/plain',
      parsedBody: '202\t2026-12-30 12:05:00\t0\t1\t0\t0',
    });

    // Failure attempt 1.
    service1.transitionStatus(event.id, EVENT_STATUSES.PROCESSING);
    const fail1 = service1.transitionStatus(event.id, EVENT_STATUSES.PROCESSING_FAILED, {
      lastError: 'Simulated transient worker failure 1',
    });
    assert.equal(fail1.retryCount, 1);
    assert.equal(fail1.lastError, 'Simulated transient worker failure 1');

    // Requeue retryable event.
    const requeued = service1.requeueRetryableEvents();
    assert.equal(requeued.requeued.length, 1);
    assert.equal(requeued.exhausted.length, 0);
    assert.equal(requeued.requeued[0].status, EVENT_STATUSES.PENDING_PROCESSING);

    // Failure attempt 2 reaches maxRetries (2).
    service1.transitionStatus(event.id, EVENT_STATUSES.PROCESSING);
    const fail2 = service1.transitionStatus(event.id, EVENT_STATUSES.PROCESSING_FAILED, {
      lastError: 'Simulated transient worker failure 2',
    });
    assert.equal(fail2.retryCount, 2);

    conn1.close();

    // Simulate restart and confirm failed event + retry count survived.
    const conn2 = createDatabaseConnection({ path: temp.dbPath });
    const service2 = new EventService(new EventRepository(conn2), { maxRetries: 2 });

    const failed = service2.getFailedEvents();
    assert.equal(failed.length, 1);
    assert.equal(failed[0].retryCount, 2);
    assert.equal(failed[0].lastError, 'Simulated transient worker failure 2');

    // Exhausted event is preserved (never silently dropped) and cannot be auto-requeued.
    const afterExhaust = service2.requeueRetryableEvents();
    assert.equal(afterExhaust.requeued.length, 0);
    assert.equal(afterExhaust.exhausted.length, 1);
    assert.throws(() => service2.retryFailedEvent(event.id), /reached max retries/);

    conn2.close();
  } finally {
    temp.cleanup();
  }
});
