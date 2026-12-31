'use strict';

const crypto = require('crypto');
const { isSqliteBusyError } = require('../repositories/eventRepository');
const { serializeEventForPing } = require('../integrations/ping/deliverySerializer');
const { DELIVERY_ERROR_CATEGORIES } = require('../integrations/ping/pingClient');

const DEFAULT_POLL_INTERVAL_MS = 2000;
const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_CONCURRENCY = 2;
const DEFAULT_PROCESSING_TIMEOUT_MS = 30000;
const DEFAULT_RETRY_BASE_DELAY_MS = 1000;
const DEFAULT_RETRY_MAX_DELAY_MS = 60000;

function sanitizeErrorMessage(error) {
  const message = error && error.message ? String(error.message) : String(error || 'Unknown error');
  return message.split(/\r?\n/)[0].slice(0, 512);
}

/**
 * Asynchronous cloud delivery worker that transmits locally PROCESSED + normalized events
 * to Ping independently of ADMS ingestion and local event processing.
 *
 * Guarantees:
 * - At-least-once delivery using a stable idempotency key derived from the gateway event ID.
 * - Atomic claiming via SQLite BEGIN IMMEDIATE transactions.
 * - Worker ownership checks before marking DELIVERED or DELIVERY_FAILED.
 * - Exponential backoff + Retry-After header support, capped at maxAttempts.
 * - Stale DELIVERING recovery after unexpected process termination.
 * - Structured redacted logging (never logs API tokens, auth headers, PushCommKey, raw payloads,
 *   or employee identifiers).
 */
class PingDeliveryWorker {
  constructor(options = {}) {
    if (!options.eventService || typeof options.eventService.claimPendingDeliveries !== 'function') {
      throw new Error('PingDeliveryWorker requires a valid EventService instance.');
    }
    if (!options.pingClient || typeof options.pingClient.sendEvent !== 'function') {
      throw new Error('PingDeliveryWorker requires a valid PingApiClient instance.');
    }

    this.eventService = options.eventService;
    this.pingClient = options.pingClient;
    this.serializerOptions = options.serializerOptions || {};

    this.workerId = options.workerId || `ping-worker-${crypto.randomUUID().slice(0, 8)}`;
    this.enabled = options.enabled !== false;
    this.pollIntervalMs =
      Number.isInteger(options.pollIntervalMs) && options.pollIntervalMs > 0
        ? options.pollIntervalMs
        : DEFAULT_POLL_INTERVAL_MS;
    this.batchSize =
      Number.isInteger(options.batchSize) && options.batchSize > 0
        ? options.batchSize
        : DEFAULT_BATCH_SIZE;
    this.concurrency =
      Number.isInteger(options.concurrency) && options.concurrency > 0
        ? options.concurrency
        : DEFAULT_CONCURRENCY;
    this.processingTimeoutMs =
      Number.isInteger(options.processingTimeoutMs) && options.processingTimeoutMs > 0
        ? options.processingTimeoutMs
        : DEFAULT_PROCESSING_TIMEOUT_MS;
    this.retryBaseDelayMs =
      Number.isInteger(options.retryBaseDelayMs) && options.retryBaseDelayMs >= 0
        ? options.retryBaseDelayMs
        : DEFAULT_RETRY_BASE_DELAY_MS;
    this.retryMaxDelayMs =
      Number.isInteger(options.retryMaxDelayMs) && options.retryMaxDelayMs >= this.retryBaseDelayMs
        ? options.retryMaxDelayMs
        : Math.max(this.retryBaseDelayMs, DEFAULT_RETRY_MAX_DELAY_MS);
    this.autoRequeueRetryable = options.autoRequeueRetryable !== false;
    this.logEvents = options.logEvents !== false;
    this.onLog = typeof options.onLog === 'function' ? options.onLog : null;
    this.now = typeof options.now === 'function' ? options.now : () => new Date();

    this.running = false;
    this.stopping = false;
    this.timer = null;
    this.inFlight = new Set();
    this.stats = {
      deliveredCount: 0,
      failedCount: 0,
      recoveredCount: 0,
      requeuedCount: 0,
      busySkipCount: 0,
    };
  }

  emitLog(entry) {
    // Strictly omit tokens, headers, PushCommKey, credential hashes, raw payloads, and employee IDs.
    const structured = {
      timestamp: this.now().toISOString(),
      workerId: this.workerId,
      stage: entry.stage || 'delivery',
      eventId: entry.eventId ?? null,
      attempt: entry.attempt ?? null,
      durationMs: entry.durationMs ?? null,
      httpStatus: entry.httpStatus ?? null,
      outcome: entry.outcome ?? null,
      errorCategory: entry.errorCategory ?? null,
      nextRetryAt: entry.nextRetryAt ?? null,
      pingReference: entry.pingReference ?? null,
      duplicate: entry.duplicate !== undefined ? Boolean(entry.duplicate) : null,
    };

    try {
      if (this.onLog) {
        this.onLog(structured);
      }
      if (this.logEvents) {
        const printable = { ...structured };
        if (printable.errorCategory === null) {
          delete printable.errorCategory;
        }
        console.log(`[PING_DELIVERY] ${JSON.stringify(printable)}`);
      }
    } catch {
      // Never allow logging failures to crash or stall cloud delivery.
    }
  }

  start() {
    if (!this.enabled) {
      this.emitLog({ stage: 'lifecycle', outcome: 'disabled' });
      return false;
    }

    if (this.running) {
      return true;
    }

    this.stopping = false;
    this.running = true;

    try {
      this.recoverStale();
    } catch (error) {
      this.running = false;
      this.emitLog({
        stage: 'startup',
        outcome: 'error',
        errorCategory: isSqliteBusyError(error)
          ? 'STORAGE_ERROR'
          : DELIVERY_ERROR_CATEGORIES.UNKNOWN_ERROR,
      });
      throw error;
    }

    this.emitLog({ stage: 'lifecycle', outcome: 'started' });
    this.scheduleNextTick(0);
    return true;
  }

  scheduleNextTick(delayMs) {
    if (!this.running || this.stopping) {
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.running || this.stopping) {
        return;
      }

      Promise.resolve(this.runOnce())
        .catch((error) => {
          this.emitLog({
            stage: 'poll',
            outcome: 'error',
            errorCategory: isSqliteBusyError(error)
              ? 'STORAGE_ERROR'
              : DELIVERY_ERROR_CATEGORIES.UNKNOWN_ERROR,
          });
        })
        .finally(() => {
          if (this.running && !this.stopping) {
            this.scheduleNextTick(this.pollIntervalMs);
          }
        });
    }, delayMs);
  }

  async stop() {
    if (!this.running && this.inFlight.size === 0) {
      return;
    }

    this.stopping = true;
    this.running = false;

    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    if (this.inFlight.size > 0) {
      await Promise.allSettled(Array.from(this.inFlight));
    }

    this.emitLog({ stage: 'lifecycle', outcome: 'stopped' });
  }

  recoverStale() {
    const recovered = this.eventService.recoverStaleDeliveries(this.processingTimeoutMs, this.now());
    if (recovered.requeued.length > 0 || recovered.exhausted.length > 0) {
      this.stats.recoveredCount += recovered.requeued.length + recovered.exhausted.length;
      for (const evt of recovered.requeued) {
        this.emitLog({
          stage: 'recovery',
          eventId: evt.id,
          attempt: evt.deliveryAttempts,
          outcome: 'requeued',
          errorCategory: 'STALE_DELIVERY_TIMEOUT',
          nextRetryAt: evt.deliveryNextRetryAt,
        });
      }
      for (const evt of recovered.exhausted) {
        this.emitLog({
          stage: 'recovery',
          eventId: evt.id,
          attempt: evt.deliveryAttempts,
          outcome: 'exhausted',
          errorCategory: 'STALE_DELIVERY_TIMEOUT',
        });
      }
    }
    return recovered;
  }

  async runOnce() {
    if (this.stopping) {
      return { claimed: 0, delivered: 0, failed: 0 };
    }

    const nowDate = this.now();
    let claimedEvents = [];

    try {
      this.recoverStale();

      if (this.autoRequeueRetryable) {
        const requeued = this.eventService.requeueDueRetryableDeliveries(this.batchSize, nowDate);
        if (requeued.length > 0) {
          this.stats.requeuedCount += requeued.length;
          for (const evt of requeued) {
            this.emitLog({
              stage: 'retry_requeue',
              eventId: evt.id,
              attempt: evt.deliveryAttempts,
              outcome: 'requeued',
              nextRetryAt: evt.deliveryNextRetryAt,
            });
          }
        }
      }

      const availableSlots = Math.max(0, this.concurrency - this.inFlight.size);
      const claimLimit = Math.min(this.batchSize, availableSlots);
      if (claimLimit === 0) {
        return { claimed: 0, delivered: 0, failed: 0 };
      }

      claimedEvents = this.eventService.claimPendingDeliveries(this.workerId, claimLimit, nowDate);
    } catch (error) {
      if (isSqliteBusyError(error)) {
        this.stats.busySkipCount += 1;
        this.emitLog({
          stage: 'claim',
          outcome: 'busy_skipped',
          errorCategory: 'STORAGE_ERROR',
        });
        return { claimed: 0, delivered: 0, failed: 0, busy: true };
      }
      throw error;
    }

    if (claimedEvents.length === 0) {
      return { claimed: 0, delivered: 0, failed: 0 };
    }

    let delivered = 0;
    let failed = 0;

    const tasks = claimedEvents.map((event) => {
      const task = this.deliverSingleEvent(event)
        .then((outcome) => {
          if (outcome === 'delivered') {
            delivered += 1;
          } else if (outcome === 'failed') {
            failed += 1;
          }
        })
        .finally(() => {
          this.inFlight.delete(task);
        });
      this.inFlight.add(task);
      return task;
    });

    await Promise.allSettled(tasks);
    return { claimed: claimedEvents.length, delivered, failed };
  }

  async deliverSingleEvent(event) {
    const attemptNumber = event.deliveryAttempts + 1;
    let serialized;

    try {
      serialized = serializeEventForPing(event, this.serializerOptions);
    } catch (error) {
      const outcome = this.safeMarkFailed(event, {
        lastError: sanitizeErrorMessage(error),
        lastErrorCategory: DELIVERY_ERROR_CATEGORIES.VALIDATION_FAILED,
        retryable: false,
      });
      this.stats.failedCount += 1;
      this.emitLog({
        stage: 'complete',
        eventId: event.id,
        attempt: outcome.event ? outcome.event.deliveryAttempts : attemptNumber,
        durationMs: 0,
        outcome: 'failed',
        errorCategory: DELIVERY_ERROR_CATEGORIES.VALIDATION_FAILED,
        nextRetryAt: outcome.event ? outcome.event.deliveryNextRetryAt : null,
      });
      return 'failed';
    }

    const sendResult = await this.pingClient.sendEvent(serialized);

    if (sendResult.ok) {
      const completed = this.eventService.markEventDelivered(event.id, this.workerId, {
        deliveredAt: this.now().toISOString(),
        pingResponseReference: sendResult.reference,
      });

      if (!completed.updated) {
        this.emitLog({
          stage: 'complete',
          eventId: event.id,
          attempt: attemptNumber,
          durationMs: sendResult.durationMs,
          httpStatus: sendResult.httpStatus,
          outcome: 'claim_lost',
          errorCategory: 'STALE_DELIVERY_TIMEOUT',
        });
        return 'claim_lost';
      }

      this.stats.deliveredCount += 1;
      this.emitLog({
        stage: 'complete',
        eventId: event.id,
        attempt: completed.event.deliveryAttempts,
        durationMs: sendResult.durationMs,
        httpStatus: sendResult.httpStatus,
        outcome: 'delivered',
        pingReference: completed.event.pingResponseReference,
        duplicate: sendResult.duplicate,
      });
      return 'delivered';
    }

    const failedResult = this.safeMarkFailed(event, {
      lastError: sendResult.error,
      lastErrorCategory: sendResult.category || DELIVERY_ERROR_CATEGORIES.UNKNOWN_ERROR,
      retryable: Boolean(sendResult.retryable),
      retryAfterMs: sendResult.retryAfterMs,
    });

    if (!failedResult.updated) {
      this.emitLog({
        stage: 'complete',
        eventId: event.id,
        attempt: attemptNumber,
        durationMs: sendResult.durationMs,
        httpStatus: sendResult.httpStatus,
        outcome: 'claim_lost',
        errorCategory: 'STALE_DELIVERY_TIMEOUT',
      });
      return 'claim_lost';
    }

    this.stats.failedCount += 1;
    this.emitLog({
      stage: 'complete',
      eventId: event.id,
      attempt: failedResult.event.deliveryAttempts,
      durationMs: sendResult.durationMs,
      httpStatus: sendResult.httpStatus,
      outcome: 'failed',
      errorCategory: failedResult.event.deliveryLastErrorCategory,
      nextRetryAt: failedResult.event.deliveryNextRetryAt,
    });
    return 'failed';
  }

  safeMarkFailed(event, details) {
    return this.eventService.markEventDeliveryFailed(event.id, this.workerId, {
      ...details,
      nowMs: this.now().getTime(),
      retryBaseDelayMs: this.retryBaseDelayMs,
      retryMaxDelayMs: this.retryMaxDelayMs,
    });
  }

  getStatus() {
    return {
      workerId: this.workerId,
      enabled: this.enabled,
      running: this.running,
      activeCount: this.inFlight.size,
      ...this.stats,
    };
  }
}

module.exports = {
  PingDeliveryWorker,
};
