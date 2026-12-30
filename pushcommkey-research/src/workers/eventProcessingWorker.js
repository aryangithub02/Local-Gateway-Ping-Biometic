'use strict';

const crypto = require('crypto');
const { isSqliteBusyError } = require('../repositories/eventRepository');
const { FAILURE_CATEGORIES } = require('../parsers/eventParser');

const DEFAULT_POLL_INTERVAL_MS = 1000;
const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_CONCURRENCY = 2;
const DEFAULT_PROCESSING_TIMEOUT_MS = 30000;
const DEFAULT_RETRY_BASE_DELAY_MS = 1000;
const DEFAULT_RETRY_MAX_DELAY_MS = 60000;

function sanitizeErrorMessage(error) {
  const message = error && error.message ? String(error.message) : String(error || 'Unknown error');
  // Never propagate stack traces or multi-line internal details.
  return message.split(/\r?\n/)[0].slice(0, 512);
}

/**
 * Asynchronous background worker for durable ADMS events.
 *
 * Lifecycle:
 * - Recovers stale PROCESSING events whose claim exceeded `processingTimeoutMs`.
 * - Requeues retryable PROCESSING_FAILED events whose backoff (`nextRetryAt`) has elapsed.
 * - Atomically claims up to `min(batchSize, availableConcurrency)` PENDING_PROCESSING events.
 * - Parses and validates each event via the pluggable parser registry without mutating raw payloads.
 * - Marks events PROCESSED only after all required steps succeed, or PROCESSING_FAILED with
 *   structured failure category and optional exponential retry backoff.
 * - Graceful shutdown stops polling and waits for all in-flight tasks before resolving.
 */
class EventProcessingWorker {
  constructor(options = {}) {
    if (!options.eventService || typeof options.eventService.claimPendingEvents !== 'function') {
      throw new Error('EventProcessingWorker requires a valid EventService instance.');
    }
    if (!options.parserRegistry || typeof options.parserRegistry.parse !== 'function') {
      throw new Error('EventProcessingWorker requires a valid EventParserRegistry instance.');
    }

    this.eventService = options.eventService;
    this.parserRegistry = options.parserRegistry;
    this.postParseHandler =
      typeof options.postParseHandler === 'function' ? options.postParseHandler : null;

    this.workerId = options.workerId || `worker-${crypto.randomUUID().slice(0, 8)}`;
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
      processedCount: 0,
      failedCount: 0,
      recoveredCount: 0,
      requeuedCount: 0,
      busySkipCount: 0,
    };
  }

  emitLog(entry) {
    const structured = {
      timestamp: this.now().toISOString(),
      workerId: this.workerId,
      stage: entry.stage || 'processing',
      eventId: entry.eventId ?? null,
      deviceSerial: entry.deviceSerial ?? null,
      parserName: entry.parserName ?? null,
      result: entry.result ?? null,
      retryCount: entry.retryCount ?? null,
      failureCategory: entry.failureCategory ?? null,
      durationMs: entry.durationMs ?? null,
      detail: entry.detail ?? null,
    };

    try {
      if (this.onLog) {
        this.onLog(structured);
      }
      if (this.logEvents) {
        console.log(`[EVENT_WORKER] ${JSON.stringify(structured)}`);
      }
    } catch {
      // Never allow logging failures to crash or stall event processing.
    }
  }

  start() {
    if (!this.enabled) {
      this.emitLog({ stage: 'lifecycle', result: 'disabled' });
      return false;
    }

    if (this.running) {
      return true;
    }

    this.stopping = false;
    this.running = true;

    try {
      // Recover any stale PROCESSING rows left behind by a previous crash before polling.
      this.recoverStale();
    } catch (error) {
      this.running = false;
      this.emitLog({
        stage: 'startup',
        result: 'error',
        failureCategory: isSqliteBusyError(error)
          ? FAILURE_CATEGORIES.STORAGE_ERROR
          : FAILURE_CATEGORIES.PROCESSING_ERROR,
        detail: sanitizeErrorMessage(error),
      });
      throw error;
    }

    this.emitLog({ stage: 'lifecycle', result: 'started' });

    // Kick off first cycle asynchronously without blocking server startup.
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
            result: 'error',
            failureCategory: isSqliteBusyError(error)
              ? FAILURE_CATEGORIES.STORAGE_ERROR
              : FAILURE_CATEGORIES.PROCESSING_ERROR,
            detail: sanitizeErrorMessage(error),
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

    this.emitLog({ stage: 'lifecycle', result: 'stopped' });
  }

  recoverStale() {
    const recovered = this.eventService.recoverStaleEvents(this.processingTimeoutMs, this.now());
    if (recovered.requeued.length > 0 || recovered.exhausted.length > 0) {
      this.stats.recoveredCount += recovered.requeued.length + recovered.exhausted.length;
      for (const evt of recovered.requeued) {
        this.emitLog({
          stage: 'recovery',
          eventId: evt.id,
          deviceSerial: evt.deviceSerial,
          result: 'requeued',
          retryCount: evt.retryCount,
          failureCategory: FAILURE_CATEGORIES.STALE_LOCK_TIMEOUT,
        });
      }
      for (const evt of recovered.exhausted) {
        this.emitLog({
          stage: 'recovery',
          eventId: evt.id,
          deviceSerial: evt.deviceSerial,
          result: 'exhausted',
          retryCount: evt.retryCount,
          failureCategory: FAILURE_CATEGORIES.STALE_LOCK_TIMEOUT,
        });
      }
    }
    return recovered;
  }

  async runOnce() {
    if (this.stopping) {
      return { claimed: 0, processed: 0, failed: 0 };
    }

    const nowDate = this.now();
    let claimedEvents = [];

    try {
      this.recoverStale();

      if (this.autoRequeueRetryable) {
        const requeued = this.eventService.requeueDueRetryableEvents(this.batchSize, nowDate);
        if (requeued.length > 0) {
          this.stats.requeuedCount += requeued.length;
          for (const evt of requeued) {
            this.emitLog({
              stage: 'retry_requeue',
              eventId: evt.id,
              deviceSerial: evt.deviceSerial,
              result: 'requeued',
              retryCount: evt.retryCount,
            });
          }
        }
      }

      const availableSlots = Math.max(0, this.concurrency - this.inFlight.size);
      const claimLimit = Math.min(this.batchSize, availableSlots);
      if (claimLimit === 0) {
        return { claimed: 0, processed: 0, failed: 0 };
      }

      claimedEvents = this.eventService.claimPendingEvents(this.workerId, claimLimit, nowDate);
    } catch (error) {
      if (isSqliteBusyError(error)) {
        this.stats.busySkipCount += 1;
        this.emitLog({
          stage: 'claim',
          result: 'busy_skipped',
          failureCategory: FAILURE_CATEGORIES.STORAGE_ERROR,
          detail: 'SQLite lock contention; retrying on next poll cycle.',
        });
        return { claimed: 0, processed: 0, failed: 0, busy: true };
      }
      throw error;
    }

    if (claimedEvents.length === 0) {
      return { claimed: 0, processed: 0, failed: 0 };
    }

    let processed = 0;
    let failed = 0;

    const tasks = claimedEvents.map((event) => {
      const task = this.processSingleEvent(event)
        .then((outcome) => {
          if (outcome === 'processed') {
            processed += 1;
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
    return { claimed: claimedEvents.length, processed, failed };
  }

  async processSingleEvent(event) {
    const startedAtMs = Date.now();
    let parserName = 'none';

    this.emitLog({
      stage: 'start',
      eventId: event.id,
      deviceSerial: event.deviceSerial,
      result: 'claimed',
      retryCount: event.retryCount,
    });

    try {
      const parseResult = this.parserRegistry.parse(event);
      parserName = parseResult.parserName || 'none';

      if (!parseResult.ok) {
        const durationMs = Math.max(0, Date.now() - startedAtMs);
        const failureCategory = parseResult.category || FAILURE_CATEGORIES.PARSER_MALFORMED;
        const outcome = this.safeMarkFailed(event, {
          lastError: parseResult.error,
          lastErrorCategory: failureCategory,
          parserName,
          processingDurationMs: durationMs,
          retryable: Boolean(parseResult.retryable),
        });

        this.stats.failedCount += 1;
        this.emitLog({
          stage: 'complete',
          eventId: event.id,
          deviceSerial: event.deviceSerial,
          parserName,
          result: 'failed',
          retryCount: outcome.event ? outcome.event.retryCount : event.retryCount + 1,
          failureCategory,
          durationMs,
        });
        return 'failed';
      }

      // Optional extension hook invoked after parsing & validation succeeds, before marking PROCESSED.
      if (this.postParseHandler) {
        await this.postParseHandler({
          event,
          parserName,
          normalizedEvents: parseResult.normalizedEvents,
          warnings: parseResult.warnings,
        });
      }

      const durationMs = Math.max(0, Date.now() - startedAtMs);
      const completed = this.eventService.markEventProcessed(event.id, this.workerId, {
        parserName,
        normalizedEvents: parseResult.normalizedEvents,
        processingDurationMs: durationMs,
        processedAt: this.now().toISOString(),
      });

      if (!completed.updated) {
        this.emitLog({
          stage: 'complete',
          eventId: event.id,
          deviceSerial: event.deviceSerial,
          parserName,
          result: 'claim_lost',
          retryCount: event.retryCount,
          failureCategory: FAILURE_CATEGORIES.STALE_LOCK_TIMEOUT,
          durationMs,
        });
        return 'claim_lost';
      }

      this.stats.processedCount += 1;
      this.emitLog({
        stage: 'complete',
        eventId: event.id,
        deviceSerial: event.deviceSerial,
        parserName,
        result: 'processed',
        retryCount: completed.event.retryCount,
        durationMs,
      });
      return 'processed';
    } catch (error) {
      const durationMs = Math.max(0, Date.now() - startedAtMs);
      const isBusy = isSqliteBusyError(error);
      const failureCategory = error?.category
        ? String(error.category)
        : isBusy
          ? FAILURE_CATEGORIES.STORAGE_ERROR
          : FAILURE_CATEGORIES.TRANSIENT_ERROR;
      const retryable = error?.retryable !== undefined ? Boolean(error.retryable) : true;

      try {
        const outcome = this.safeMarkFailed(event, {
          lastError: sanitizeErrorMessage(error),
          lastErrorCategory: failureCategory,
          parserName,
          processingDurationMs: durationMs,
          retryable,
        });

        this.stats.failedCount += 1;
        this.emitLog({
          stage: 'complete',
          eventId: event.id,
          deviceSerial: event.deviceSerial,
          parserName,
          result: 'failed',
          retryCount: outcome.event ? outcome.event.retryCount : event.retryCount + 1,
          failureCategory,
          durationMs,
        });
      } catch (persistError) {
        this.emitLog({
          stage: 'complete',
          eventId: event.id,
          deviceSerial: event.deviceSerial,
          parserName,
          result: 'failure_persist_error',
          retryCount: event.retryCount,
          failureCategory: FAILURE_CATEGORIES.STORAGE_ERROR,
          durationMs,
          detail: sanitizeErrorMessage(persistError),
        });
      }

      return 'failed';
    }
  }

  safeMarkFailed(event, details) {
    return this.eventService.markEventFailed(event.id, this.workerId, {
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
  EventProcessingWorker,
};
