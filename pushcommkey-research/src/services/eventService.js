'use strict';

const crypto = require('crypto');
const { redactQuery } = require('../middleware/requestLogger');

const EVENT_STATUSES = Object.freeze({
  RECEIVED: 'RECEIVED',
  PENDING_PROCESSING: 'PENDING_PROCESSING',
  PROCESSING: 'PROCESSING',
  PROCESSED: 'PROCESSED',
  PROCESSING_FAILED: 'PROCESSING_FAILED',
});

const DELIVERY_STATUSES = Object.freeze({
  PENDING_DELIVERY: 'PENDING_DELIVERY',
  DELIVERING: 'DELIVERING',
  DELIVERED: 'DELIVERED',
  DELIVERY_FAILED: 'DELIVERY_FAILED',
});

const ALLOWED_TRANSITIONS = Object.freeze({
  [EVENT_STATUSES.RECEIVED]: [EVENT_STATUSES.PENDING_PROCESSING, EVENT_STATUSES.PROCESSING_FAILED],
  [EVENT_STATUSES.PENDING_PROCESSING]: [EVENT_STATUSES.PROCESSING, EVENT_STATUSES.PROCESSING_FAILED],
  [EVENT_STATUSES.PROCESSING]: [EVENT_STATUSES.PROCESSED, EVENT_STATUSES.PROCESSING_FAILED],
  [EVENT_STATUSES.PROCESSING_FAILED]: [EVENT_STATUSES.PENDING_PROCESSING, EVENT_STATUSES.PROCESSING],
  [EVENT_STATUSES.PROCESSED]: [],
});

const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_RETRY_BASE_DELAY_MS = 1000;
const DEFAULT_RETRY_MAX_DELAY_MS = 60000;
const DEFAULT_PROCESSING_TIMEOUT_MS = 30000;

function computeRetryBackoffMs(retryCount, options = {}) {
  const baseDelayMs =
    Number.isInteger(options.baseDelayMs) && options.baseDelayMs >= 0
      ? options.baseDelayMs
      : DEFAULT_RETRY_BASE_DELAY_MS;
  const maxDelayMs =
    Number.isInteger(options.maxDelayMs) && options.maxDelayMs >= baseDelayMs
      ? options.maxDelayMs
      : Math.max(baseDelayMs, DEFAULT_RETRY_MAX_DELAY_MS);

  if (baseDelayMs === 0) {
    return 0;
  }

  const exponent = Math.max(0, (Number(retryCount) || 1) - 1);
  return Math.min(maxDelayMs, baseDelayMs * 2 ** exponent);
}

function serializePayload(rawBodyBuffer, parsedBody, contentType) {
  if (Buffer.isBuffer(rawBodyBuffer) && rawBodyBuffer.length > 0) {
    const isBinary = String(contentType || '').toLowerCase().includes('application/octet-stream');
    return {
      rawPayload: isBinary ? rawBodyBuffer.toString('base64') : rawBodyBuffer.toString('utf8'),
      payloadEncoding: isBinary ? 'base64' : 'utf8',
      payloadBytes: rawBodyBuffer.length,
      hashBuffer: rawBodyBuffer,
    };
  }

  if (Buffer.isBuffer(parsedBody) && parsedBody.length > 0) {
    return {
      rawPayload: parsedBody.toString('base64'),
      payloadEncoding: 'base64',
      payloadBytes: parsedBody.length,
      hashBuffer: parsedBody,
    };
  }

  if (typeof parsedBody === 'string' && parsedBody.length > 0) {
    const buf = Buffer.from(parsedBody, 'utf8');
    return {
      rawPayload: parsedBody,
      payloadEncoding: 'utf8',
      payloadBytes: buf.length,
      hashBuffer: buf,
    };
  }

  if (parsedBody && typeof parsedBody === 'object' && Object.keys(parsedBody).length > 0) {
    const serialized = JSON.stringify(parsedBody);
    const buf = Buffer.from(serialized, 'utf8');
    return {
      rawPayload: serialized,
      payloadEncoding: 'utf8',
      payloadBytes: buf.length,
      hashBuffer: buf,
    };
  }

  return {
    rawPayload: null,
    payloadEncoding: 'empty',
    payloadBytes: 0,
    hashBuffer: null,
  };
}

function getQueryValue(query, candidates) {
  if (!query || typeof query !== 'object') {
    return null;
  }
  for (const key of candidates) {
    if (query[key] !== undefined && query[key] !== null && String(query[key]).trim() !== '') {
      const value = Array.isArray(query[key]) ? query[key][0] : query[key];
      return String(value).trim();
    }
  }
  return null;
}

/**
 * Compute a deterministic deduplication key WITHOUT discarding distinct legitimate punches.
 *
 * Strategy:
 * - Includes device serial, endpoint, table name, stamp/explicit event ID (if provided),
 *   and SHA-256 of the EXACT raw payload bytes (never just employee ID or timestamp).
 * - Empty heartbeats with no stamp and no explicit event ID return null so they are never
 *   silently deduplicated.
 * - Limitation: if firmware omits both Stamp and event ID and sends two byte-for-byte identical
 *   punches, they share the same dedup key and the second will be treated as a duplicate.
 */
function computeDedupKey({ deviceSerial, endpoint, tableName, stamp, externalEventId, payloadHash, payloadBytes }) {
  const hasPayload = payloadBytes > 0 && Boolean(payloadHash);
  const hasExplicitId = Boolean(stamp) || Boolean(externalEventId);

  if (!hasPayload && !hasExplicitId) {
    return null;
  }

  const fingerprint = [
    deviceSerial || 'unknown-device',
    endpoint || '/iclock/cdata',
    (tableName || '').toUpperCase(),
    stamp || '',
    externalEventId || '',
    payloadHash || 'empty',
  ].join('|');

  return crypto.createHash('sha256').update(fingerprint, 'utf8').digest('hex');
}

/**
 * Durable ADMS event ingestion, deduplication, atomic claiming, lifecycle management, and retry coordination.
 */
class EventService {
  constructor(eventRepository, options = {}) {
    if (!eventRepository || typeof eventRepository.insertEventWithInitialTransition !== 'function') {
      throw new Error('EventService requires a valid EventRepository instance.');
    }
    this.eventRepository = eventRepository;
    this.maxRetries =
      Number.isInteger(options.maxRetries) && options.maxRetries >= 0
        ? options.maxRetries
        : DEFAULT_MAX_RETRIES;
    this.retryBaseDelayMs =
      Number.isInteger(options.retryBaseDelayMs) && options.retryBaseDelayMs >= 0
        ? options.retryBaseDelayMs
        : DEFAULT_RETRY_BASE_DELAY_MS;
    this.retryMaxDelayMs =
      Number.isInteger(options.retryMaxDelayMs) && options.retryMaxDelayMs >= this.retryBaseDelayMs
        ? options.retryMaxDelayMs
        : Math.max(this.retryBaseDelayMs, DEFAULT_RETRY_MAX_DELAY_MS);
    this.deliveryMaxAttempts =
      Number.isInteger(options.deliveryMaxAttempts) && options.deliveryMaxAttempts >= 0
        ? options.deliveryMaxAttempts
        : DEFAULT_MAX_RETRIES;
    this.deliveryRetryBaseDelayMs =
      Number.isInteger(options.deliveryRetryBaseDelayMs) && options.deliveryRetryBaseDelayMs >= 0
        ? options.deliveryRetryBaseDelayMs
        : DEFAULT_RETRY_BASE_DELAY_MS;
    this.deliveryRetryMaxDelayMs =
      Number.isInteger(options.deliveryRetryMaxDelayMs) &&
      options.deliveryRetryMaxDelayMs >= this.deliveryRetryBaseDelayMs
        ? options.deliveryRetryMaxDelayMs
        : Math.max(this.deliveryRetryBaseDelayMs, DEFAULT_RETRY_MAX_DELAY_MS);
  }

  ingestEvent(input) {
    const query = input.query && typeof input.query === 'object' ? input.query : {};
    // Always redact sensitive query params (e.g. PushCommKey) before writing to SQLite.
    const sanitizedQuery = redactQuery(query);
    const tableName = getQueryValue(query, ['table', 'TABLE']);
    const stamp = getQueryValue(query, ['Stamp', 'stamp', 'OpStamp', 'opstamp']);
    const externalEventId = getQueryValue(query, ['eventId', 'event_id', 'msgId', 'transId']);
    const contentType = input.contentType ? String(input.contentType) : null;

    const { rawPayload, payloadEncoding, payloadBytes, hashBuffer } = serializePayload(
      input.rawBodyBuffer,
      input.parsedBody,
      contentType
    );

    const payloadHash = hashBuffer
      ? crypto.createHash('sha256').update(hashBuffer).digest('hex')
      : null;

    const dedupKey = computeDedupKey({
      deviceSerial: input.deviceSerial || null,
      endpoint: input.endpoint || '/iclock/cdata',
      tableName,
      stamp,
      externalEventId,
      payloadHash,
      payloadBytes,
    });

    const nowIso = new Date().toISOString();
    const record = {
      id: crypto.randomUUID(),
      deviceSerial: input.deviceSerial || null,
      endpoint: input.endpoint || '/iclock/cdata',
      method: input.method || 'POST',
      tableName,
      stamp,
      queryParams: sanitizedQuery,
      contentType,
      rawPayload,
      payloadEncoding,
      payloadBytes,
      payloadHash,
      dedupKey,
      status: EVENT_STATUSES.RECEIVED,
      retryCount: 0,
      maxRetries: this.maxRetries,
      lastError: null,
      receivedAt: nowIso,
      updatedAt: nowIso,
    };

    // Committed atomically inside SQLite transaction: RECEIVED -> PENDING_PROCESSING.
    return this.eventRepository.insertEventWithInitialTransition(
      record,
      EVENT_STATUSES.PENDING_PROCESSING
    );
  }

  getEventById(eventId) {
    return this.eventRepository.findById(eventId);
  }

  getPendingEvents(limit = 50) {
    return this.eventRepository.listByStatuses([EVENT_STATUSES.PENDING_PROCESSING], limit);
  }

  getFailedEvents(limit = 50) {
    return this.eventRepository.listByStatuses([EVENT_STATUSES.PROCESSING_FAILED], limit);
  }

  getRecentEvents(limit = 50) {
    return this.eventRepository.listRecent(limit);
  }

  claimPendingEvents(workerId, limit = 10, now = new Date()) {
    const nowIso = now instanceof Date ? now.toISOString() : String(now);
    return this.eventRepository.claimPendingBatch(workerId, limit, nowIso);
  }

  markEventProcessed(eventId, workerId, details = {}) {
    return this.eventRepository.completeProcessing(eventId, workerId, {
      ...details,
      deliveryMaxAttempts:
        details.deliveryMaxAttempts !== undefined
          ? details.deliveryMaxAttempts
          : this.deliveryMaxAttempts,
    });
  }

  getPendingDeliveryEvents(limit = 50) {
    return this.eventRepository.listByDeliveryStatuses([DELIVERY_STATUSES.PENDING_DELIVERY], limit);
  }

  getDeliveredEvents(limit = 50) {
    return this.eventRepository.listByDeliveryStatuses([DELIVERY_STATUSES.DELIVERED], limit);
  }

  getFailedDeliveryEvents(limit = 50) {
    return this.eventRepository.listByDeliveryStatuses([DELIVERY_STATUSES.DELIVERY_FAILED], limit);
  }

  claimPendingDeliveries(workerId, limit = 10, now = new Date()) {
    const nowIso = now instanceof Date ? now.toISOString() : String(now);
    return this.eventRepository.claimPendingDeliveryBatch(workerId, limit, nowIso);
  }

  markEventDelivered(eventId, workerId, details = {}) {
    return this.eventRepository.completeDelivery(eventId, workerId, details);
  }

  markEventDeliveryFailed(eventId, workerId, details = {}) {
    const existing = this.eventRepository.findById(eventId);
    if (!existing) {
      return { updated: false, reason: 'NOT_FOUND', event: null };
    }

    const nextAttempts = existing.deliveryAttempts + (details.incrementAttempt === false ? 0 : 1);
    const shouldScheduleRetry =
      Boolean(details.retryable) && nextAttempts < existing.deliveryMaxAttempts;

    let nextRetryAt = null;
    if (shouldScheduleRetry) {
      const nowMs = details.nowMs !== undefined ? details.nowMs : Date.now();
      const backoffMs = computeRetryBackoffMs(nextAttempts, {
        baseDelayMs:
          details.retryBaseDelayMs !== undefined
            ? details.retryBaseDelayMs
            : this.deliveryRetryBaseDelayMs,
        maxDelayMs:
          details.retryMaxDelayMs !== undefined
            ? details.retryMaxDelayMs
            : this.deliveryRetryMaxDelayMs,
      });
      const retryAfterMs =
        Number.isFinite(details.retryAfterMs) && details.retryAfterMs >= 0
          ? details.retryAfterMs
          : 0;
      const delayMs = Math.max(backoffMs, retryAfterMs);
      nextRetryAt = new Date(nowMs + delayMs).toISOString();
    }

    return this.eventRepository.failDelivery(eventId, workerId, {
      ...details,
      nextRetryAt,
    });
  }

  recoverStaleDeliveries(timeoutMs = DEFAULT_PROCESSING_TIMEOUT_MS, now = new Date()) {
    const nowMs = now instanceof Date ? now.getTime() : Date.parse(String(now));
    const safeTimeoutMs =
      Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_PROCESSING_TIMEOUT_MS;
    const staleBeforeIso = new Date(nowMs - safeTimeoutMs).toISOString();

    return this.eventRepository.recoverStaleDeliveries(staleBeforeIso, (attempts) => {
      const backoffMs = computeRetryBackoffMs(attempts, {
        baseDelayMs: this.deliveryRetryBaseDelayMs,
        maxDelayMs: this.deliveryRetryMaxDelayMs,
      });
      return new Date(nowMs + backoffMs).toISOString();
    });
  }

  requeueDueRetryableDeliveries(limit = 50, now = new Date()) {
    const nowIso = now instanceof Date ? now.toISOString() : String(now);
    const dueEvents = this.eventRepository.listRetryableDueDeliveries(nowIso, limit);
    const requeued = [];
    for (const event of dueEvents) {
      requeued.push(this.eventRepository.requeueDelivery(event.id, event.deliveryNextRetryAt));
    }
    return requeued;
  }

  markEventFailed(eventId, workerId, details = {}) {
    const existing = this.eventRepository.findById(eventId);
    if (!existing) {
      return { updated: false, reason: 'NOT_FOUND', event: null };
    }

    const nextRetryCount = existing.retryCount + (details.incrementRetry === false ? 0 : 1);
    const shouldScheduleRetry =
      Boolean(details.retryable) && nextRetryCount < existing.maxRetries;

    let nextRetryAt = null;
    if (shouldScheduleRetry) {
      const nowMs = details.nowMs !== undefined ? details.nowMs : Date.now();
      const backoffMs = computeRetryBackoffMs(nextRetryCount, {
        baseDelayMs:
          details.retryBaseDelayMs !== undefined
            ? details.retryBaseDelayMs
            : this.retryBaseDelayMs,
        maxDelayMs:
          details.retryMaxDelayMs !== undefined
            ? details.retryMaxDelayMs
            : this.retryMaxDelayMs,
      });
      nextRetryAt = new Date(nowMs + backoffMs).toISOString();
    }

    return this.eventRepository.failProcessing(eventId, workerId, {
      ...details,
      nextRetryAt,
    });
  }

  recoverStaleEvents(timeoutMs = DEFAULT_PROCESSING_TIMEOUT_MS, now = new Date()) {
    const nowMs = now instanceof Date ? now.getTime() : Date.parse(String(now));
    const safeTimeoutMs =
      Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_PROCESSING_TIMEOUT_MS;
    const staleBeforeIso = new Date(nowMs - safeTimeoutMs).toISOString();

    return this.eventRepository.recoverStaleProcessingEvents(staleBeforeIso, (retryCount) => {
      const backoffMs = computeRetryBackoffMs(retryCount, {
        baseDelayMs: this.retryBaseDelayMs,
        maxDelayMs: this.retryMaxDelayMs,
      });
      return new Date(nowMs + backoffMs).toISOString();
    });
  }

  requeueDueRetryableEvents(limit = 50, now = new Date()) {
    const nowIso = now instanceof Date ? now.toISOString() : String(now);
    const dueEvents = this.eventRepository.listRetryableDueEvents(nowIso, limit);
    const requeued = [];

    for (const event of dueEvents) {
      requeued.push(
        this.transitionStatus(event.id, EVENT_STATUSES.PENDING_PROCESSING, {
          nextRetryAt: event.nextRetryAt,
        })
      );
    }

    return requeued;
  }

  transitionStatus(eventId, targetStatus, details = {}) {
    const existing = this.eventRepository.findById(eventId);
    if (!existing) {
      throw new Error(`Event "${eventId}" not found.`);
    }

    const allowed = ALLOWED_TRANSITIONS[existing.status] || [];
    if (!allowed.includes(targetStatus)) {
      throw new Error(
        `Invalid event status transition: ${existing.status} -> ${targetStatus} for event "${eventId}".`
      );
    }

    const updateFields = {
      status: targetStatus,
    };

    if (details.lastError !== undefined) {
      updateFields.lastError = details.lastError ? String(details.lastError).slice(0, 1024) : null;
    }

    if (details.lastErrorCategory !== undefined) {
      updateFields.lastErrorCategory = details.lastErrorCategory
        ? String(details.lastErrorCategory).slice(0, 64)
        : null;
    }

    if (details.nextRetryAt !== undefined) {
      updateFields.nextRetryAt = details.nextRetryAt;
    }

    if (targetStatus === EVENT_STATUSES.PENDING_PROCESSING) {
      updateFields.claimedBy = null;
      updateFields.claimedAt = null;
    }

    if (targetStatus === EVENT_STATUSES.PROCESSED) {
      updateFields.processedAt = new Date().toISOString();
      updateFields.lastError = null;
      updateFields.lastErrorCategory = null;
      updateFields.claimedBy = null;
      updateFields.claimedAt = null;
      updateFields.nextRetryAt = null;
    }

    if (targetStatus === EVENT_STATUSES.PROCESSING_FAILED) {
      updateFields.retryCount = existing.retryCount + (details.incrementRetry === false ? 0 : 1);
      updateFields.claimedBy = null;
      updateFields.claimedAt = null;
    }

    return this.eventRepository.updateStatus(eventId, updateFields);
  }

  retryFailedEvent(eventId, options = {}) {
    const existing = this.eventRepository.findById(eventId);
    if (!existing) {
      throw new Error(`Event "${eventId}" not found.`);
    }

    if (existing.status !== EVENT_STATUSES.PROCESSING_FAILED) {
      throw new Error(
        `Only ${EVENT_STATUSES.PROCESSING_FAILED} events can be retried (current status: ${existing.status}).`
      );
    }

    if (existing.retryCount >= existing.maxRetries) {
      throw new Error(
        `Event "${eventId}" has reached max retries (${existing.retryCount}/${existing.maxRetries}).`
      );
    }

    return this.transitionStatus(eventId, EVENT_STATUSES.PENDING_PROCESSING, {
      nextRetryAt: options.nextRetryAt !== undefined ? options.nextRetryAt : null,
    });
  }

  requeueRetryableEvents(limit = 50, options = {}) {
    const respectBackoff = Boolean(options.respectBackoff);
    const nowIso =
      options.now instanceof Date
        ? options.now.toISOString()
        : options.now
          ? String(options.now)
          : new Date().toISOString();

    const failed = this.getFailedEvents(limit);
    const requeued = [];
    const exhausted = [];
    const deferred = [];

    for (const event of failed) {
      if (event.retryCount >= event.maxRetries) {
        exhausted.push(event);
        continue;
      }

      if (respectBackoff && event.nextRetryAt && event.nextRetryAt > nowIso) {
        deferred.push(event);
        continue;
      }

      requeued.push(
        this.transitionStatus(event.id, EVENT_STATUSES.PENDING_PROCESSING, {
          nextRetryAt: respectBackoff ? event.nextRetryAt : null,
        })
      );
    }

    return respectBackoff ? { requeued, exhausted, deferred } : { requeued, exhausted };
  }
}

module.exports = {
  EVENT_STATUSES,
  DELIVERY_STATUSES,
  ALLOWED_TRANSITIONS,
  EventService,
  computeDedupKey,
  computeRetryBackoffMs,
};
