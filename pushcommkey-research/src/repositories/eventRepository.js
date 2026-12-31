'use strict';

function mapRowToEvent(row) {
  if (!row) {
    return null;
  }

  let queryParams = {};
  try {
    queryParams = JSON.parse(row.query_params_json || '{}');
  } catch {
    queryParams = {};
  }

  let normalizedEvents = null;
  if (row.normalized_events_json) {
    try {
      normalizedEvents = JSON.parse(row.normalized_events_json);
    } catch {
      normalizedEvents = null;
    }
  }

  return {
    id: row.id,
    deviceSerial: row.device_serial,
    deviceId: row.device_id,
    endpoint: row.endpoint,
    method: row.method,
    tableName: row.table_name,
    stamp: row.stamp,
    queryParams,
    contentType: row.content_type,
    rawPayload: row.raw_payload,
    payloadEncoding: row.payload_encoding,
    payloadBytes: row.payload_bytes,
    payloadHash: row.payload_hash,
    dedupKey: row.dedup_key,
    status: row.status,
    retryCount: row.retry_count,
    maxRetries: row.max_retries,
    lastError: row.last_error,
    lastErrorCategory: row.last_error_category ?? null,
    claimedBy: row.claimed_by ?? null,
    claimedAt: row.claimed_at ?? null,
    nextRetryAt: row.next_retry_at ?? null,
    parserName: row.parser_name ?? null,
    normalizedEvents,
    processingDurationMs:
      row.processing_duration_ms !== undefined && row.processing_duration_ms !== null
        ? row.processing_duration_ms
        : null,
    deliveryStatus: row.delivery_status ?? null,
    deliveryAttempts:
      row.delivery_attempts !== undefined && row.delivery_attempts !== null
        ? row.delivery_attempts
        : 0,
    deliveryMaxAttempts:
      row.delivery_max_attempts !== undefined && row.delivery_max_attempts !== null
        ? row.delivery_max_attempts
        : 5,
    deliveryNextRetryAt: row.delivery_next_retry_at ?? null,
    deliveryClaimedBy: row.delivery_claimed_by ?? null,
    deliveryClaimedAt: row.delivery_claimed_at ?? null,
    deliveryLastError: row.delivery_last_error ?? null,
    deliveryLastErrorCategory: row.delivery_last_error_category ?? null,
    deliveredAt: row.delivered_at ?? null,
    pingResponseReference: row.ping_response_reference ?? null,
    eventOrigin: row.event_origin || 'physical',
    receivedAt: row.received_at,
    updatedAt: row.updated_at,
    processedAt: row.processed_at,
  };
}

function isUniqueConstraintError(error) {
  const message = String((error && error.message) || '');
  return (
    message.includes('UNIQUE constraint failed') ||
    error?.errcode === 2067 ||
    (error?.code === 'ERR_SQLITE_ERROR' && message.includes('dedup_key'))
  );
}

function isSqliteBusyError(error) {
  const message = String((error && error.message) || '').toLowerCase();
  return (
    error?.errcode === 5 ||
    error?.errcode === 6 ||
    message.includes('database is locked') ||
    message.includes('database is busy') ||
    message.includes('sqlite_busy')
  );
}

function clampLimit(limit, fallback = 50) {
  return Math.max(1, Math.min(Number.parseInt(String(limit), 10) || fallback, 500));
}

/**
 * SQLite repository for durable ADMS events.
 * Uses parameterized queries and BEGIN IMMEDIATE transactions so events are never partially
 * written or simultaneously claimed by two workers.
 */
class EventRepository {
  constructor(connection) {
    if (!connection || typeof connection.runInTransaction !== 'function') {
      throw new Error('EventRepository requires a valid DatabaseConnection instance.');
    }
    this.connection = connection;
  }

  /**
   * Persist a new event inside an atomic transaction (RECEIVED -> PENDING_PROCESSING).
   * If dedup_key already exists, returns { duplicate: true, event: existing } instead of throwing.
   */
  insertEventWithInitialTransition(record, nextStatus) {
    try {
      return this.connection.runInTransaction((db) => {
        // Link device_id only if the device exists in devices table so diagnostic/unregistered SNs still persist safely.
        // Authoritatively tag events from virtual devices as 'simulated' so test data never mixes with real attendance.
        let linkedDeviceId = null;
        let eventOrigin = 'physical';
        if (record.deviceSerial) {
          const deviceRow = db
            .prepare('SELECT device_id, device_origin FROM devices WHERE device_id = ?')
            .get(record.deviceSerial);
          linkedDeviceId = deviceRow ? deviceRow.device_id : null;
          if (deviceRow && deviceRow.device_origin === 'virtual') {
            eventOrigin = 'simulated';
          }
        }

        db.prepare(
          `INSERT INTO adms_events (
            id,
            device_serial,
            device_id,
            endpoint,
            method,
            table_name,
            stamp,
            query_params_json,
            content_type,
            raw_payload,
            payload_encoding,
            payload_bytes,
            payload_hash,
            dedup_key,
            status,
            retry_count,
            max_retries,
            last_error,
            event_origin,
            received_at,
            updated_at,
            processed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          record.id,
          record.deviceSerial || null,
          linkedDeviceId,
          record.endpoint,
          record.method,
          record.tableName || null,
          record.stamp || null,
          JSON.stringify(record.queryParams || {}),
          record.contentType || null,
          record.rawPayload,
          record.payloadEncoding,
          record.payloadBytes,
          record.payloadHash || null,
          record.dedupKey || null,
          record.status,
          record.retryCount || 0,
          record.maxRetries,
          record.lastError || null,
          eventOrigin,
          record.receivedAt,
          record.updatedAt,
          null
        );

        if (nextStatus && nextStatus !== record.status) {
          const updatedAt = new Date().toISOString();
          db.prepare('UPDATE adms_events SET status = ?, updated_at = ? WHERE id = ?').run(
            nextStatus,
            updatedAt,
            record.id
          );
        }

        const stored = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(record.id);
        return {
          duplicate: false,
          event: mapRowToEvent(stored),
        };
      });
    } catch (error) {
      if (record.dedupKey && isUniqueConstraintError(error)) {
        const existing = this.findByDedupKey(record.dedupKey);
        if (existing) {
          return {
            duplicate: true,
            event: existing,
          };
        }
      }
      throw error;
    }
  }

  findById(eventId) {
    const db = this.connection.getInstance();
    const row = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
    return mapRowToEvent(row);
  }

  findByDedupKey(dedupKey) {
    const db = this.connection.getInstance();
    const row = db.prepare('SELECT * FROM adms_events WHERE dedup_key = ?').get(dedupKey);
    return mapRowToEvent(row);
  }

  listByStatuses(statuses, limit = 50) {
    if (!Array.isArray(statuses) || statuses.length === 0) {
      return [];
    }

    const safeLimit = clampLimit(limit, 50);
    const placeholders = statuses.map(() => '?').join(', ');
    const db = this.connection.getInstance();
    const rows = db
      .prepare(
        `SELECT * FROM adms_events
         WHERE status IN (${placeholders})
         ORDER BY received_at ASC
         LIMIT ?`
      )
      .all(...statuses, safeLimit);
    return rows.map(mapRowToEvent);
  }

  listRecent(limit = 50) {
    const safeLimit = clampLimit(limit, 50);
    const db = this.connection.getInstance();
    const rows = db
      .prepare('SELECT * FROM adms_events ORDER BY received_at DESC LIMIT ?')
      .all(safeLimit);
    return rows.map(mapRowToEvent);
  }

  /**
   * Atomically claim up to `limit` eligible PENDING_PROCESSING events for a worker.
   * BEGIN IMMEDIATE serializes concurrent writers across connections/processes so the same
   * event can never be claimed by two workers simultaneously.
   */
  claimPendingBatch(workerId, limit = 10, nowIso = new Date().toISOString()) {
    const safeLimit = clampLimit(limit, 10);

    return this.connection.runInTransaction((db) => {
      const candidates = db
        .prepare(
          `SELECT id FROM adms_events
           WHERE status = 'PENDING_PROCESSING'
             AND (next_retry_at IS NULL OR next_retry_at <= ?)
           ORDER BY received_at ASC
           LIMIT ?`
        )
        .all(nowIso, safeLimit);

      if (candidates.length === 0) {
        return [];
      }

      const claimStmt = db.prepare(
        `UPDATE adms_events
         SET status = 'PROCESSING',
             claimed_by = ?,
             claimed_at = ?,
             updated_at = ?
         WHERE id = ?
           AND status = 'PENDING_PROCESSING'
           AND (next_retry_at IS NULL OR next_retry_at <= ?)`
      );
      const selectStmt = db.prepare('SELECT * FROM adms_events WHERE id = ?');

      const claimed = [];
      for (const candidate of candidates) {
        const result = claimStmt.run(workerId, nowIso, nowIso, candidate.id, nowIso);
        if (result.changes === 1) {
          const row = selectStmt.get(candidate.id);
          if (row) {
            claimed.push(mapRowToEvent(row));
          }
        }
      }

      return claimed;
    });
  }

  /**
   * Atomically mark a claimed event as PROCESSED only if the caller still owns the claim.
   * Preserves raw_payload untouched and records normalized output + timing metadata.
   */
  completeProcessing(eventId, workerId, details = {}) {
    return this.connection.runInTransaction((db) => {
      const existing = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
      if (!existing) {
        return { updated: false, reason: 'NOT_FOUND', event: null };
      }
      if (existing.status !== 'PROCESSING' || existing.claimed_by !== workerId) {
        return { updated: false, reason: 'CLAIM_LOST', event: mapRowToEvent(existing) };
      }

      const nowIso = details.processedAt || new Date().toISOString();
      const durationMs =
        Number.isInteger(details.processingDurationMs) && details.processingDurationMs >= 0
          ? details.processingDurationMs
          : null;
      const normalizedJson =
        details.normalizedEvents !== undefined
          ? JSON.stringify(details.normalizedEvents)
          : existing.normalized_events_json;
      const hasDeliverableRecords =
        Array.isArray(details.normalizedEvents) && details.normalizedEvents.length > 0;
      const nextDeliveryStatus = hasDeliverableRecords ? 'PENDING_DELIVERY' : existing.delivery_status;
      const deliveryMaxAttempts =
        Number.isInteger(details.deliveryMaxAttempts) && details.deliveryMaxAttempts >= 0
          ? details.deliveryMaxAttempts
          : existing.delivery_max_attempts;

      const result = db
        .prepare(
          `UPDATE adms_events
           SET status = 'PROCESSED',
               processed_at = ?,
               updated_at = ?,
               claimed_by = NULL,
               claimed_at = NULL,
               next_retry_at = NULL,
               last_error = NULL,
               last_error_category = NULL,
               parser_name = ?,
               normalized_events_json = ?,
               processing_duration_ms = ?,
               delivery_status = ?,
               delivery_max_attempts = ?
           WHERE id = ?
             AND status = 'PROCESSING'
             AND claimed_by = ?`
        )
        .run(
          nowIso,
          nowIso,
          details.parserName || null,
          normalizedJson,
          durationMs,
          nextDeliveryStatus,
          deliveryMaxAttempts,
          eventId,
          workerId
        );

      if (result.changes !== 1) {
        const current = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
        return { updated: false, reason: 'CLAIM_LOST', event: mapRowToEvent(current) };
      }

      const updated = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
      return { updated: true, reason: null, event: mapRowToEvent(updated) };
    });
  }

  /**
   * Atomically record a processing failure and clear the worker claim.
   * Increments retry_count once and persists failure details, parser metadata, and optional next_retry_at.
   */
  failProcessing(eventId, workerId, details = {}) {
    return this.connection.runInTransaction((db) => {
      const existing = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
      if (!existing) {
        return { updated: false, reason: 'NOT_FOUND', event: null };
      }
      if (existing.status !== 'PROCESSING' || existing.claimed_by !== workerId) {
        return { updated: false, reason: 'CLAIM_LOST', event: mapRowToEvent(existing) };
      }

      const nowIso = new Date().toISOString();
      const nextRetryCount = existing.retry_count + (details.incrementRetry === false ? 0 : 1);
      const lastError = details.lastError ? String(details.lastError).slice(0, 1024) : null;
      const lastErrorCategory = details.lastErrorCategory
        ? String(details.lastErrorCategory).slice(0, 64)
        : 'PROCESSING_ERROR';
      const durationMs =
        Number.isInteger(details.processingDurationMs) && details.processingDurationMs >= 0
          ? details.processingDurationMs
          : null;
      const nextRetryAt =
        details.nextRetryAt !== undefined ? details.nextRetryAt : null;

      const result = db
        .prepare(
          `UPDATE adms_events
           SET status = 'PROCESSING_FAILED',
               retry_count = ?,
               last_error = ?,
               last_error_category = ?,
               parser_name = ?,
               processing_duration_ms = ?,
               claimed_by = NULL,
               claimed_at = NULL,
               next_retry_at = ?,
               updated_at = ?
           WHERE id = ?
             AND status = 'PROCESSING'
             AND claimed_by = ?`
        )
        .run(
          nextRetryCount,
          lastError,
          lastErrorCategory,
          details.parserName || null,
          durationMs,
          nextRetryAt,
          nowIso,
          eventId,
          workerId
        );

      if (result.changes !== 1) {
        const current = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
        return { updated: false, reason: 'CLAIM_LOST', event: mapRowToEvent(current) };
      }

      const updated = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
      return { updated: true, reason: null, event: mapRowToEvent(updated) };
    });
  }

  /**
   * Recover events stuck in PROCESSING longer than the configured timeout (e.g. after crash/restart).
   * Transitions each stale event through PROCESSING_FAILED (incrementing retry_count), then requeues
   * to PENDING_PROCESSING with backoff when retries remain, or preserves as exhausted PROCESSING_FAILED.
   */
  recoverStaleProcessingEvents(staleBeforeIso, computeBackoffIso) {
    return this.connection.runInTransaction((db) => {
      const staleRows = db
        .prepare(
          `SELECT * FROM adms_events
           WHERE status = 'PROCESSING'
             AND (claimed_at IS NULL OR claimed_at <= ?)
           ORDER BY COALESCE(claimed_at, updated_at) ASC`
        )
        .all(staleBeforeIso);

      if (staleRows.length === 0) {
        return { requeued: [], exhausted: [] };
      }

      const nowIso = new Date().toISOString();
      const failStmt = db.prepare(
        `UPDATE adms_events
         SET status = 'PROCESSING_FAILED',
             retry_count = ?,
             last_error = ?,
             last_error_category = 'STALE_LOCK_TIMEOUT',
             claimed_by = NULL,
             claimed_at = NULL,
             next_retry_at = ?,
             updated_at = ?
         WHERE id = ? AND status = 'PROCESSING'`
      );
      const requeueStmt = db.prepare(
        `UPDATE adms_events
         SET status = 'PENDING_PROCESSING',
             updated_at = ?
         WHERE id = ? AND status = 'PROCESSING_FAILED'`
      );
      const selectStmt = db.prepare('SELECT * FROM adms_events WHERE id = ?');

      const requeued = [];
      const exhausted = [];

      for (const row of staleRows) {
        const nextRetryCount = row.retry_count + 1;
        const canRetry = nextRetryCount < row.max_retries;
        const nextRetryAt =
          canRetry && typeof computeBackoffIso === 'function'
            ? computeBackoffIso(nextRetryCount)
            : null;
        const errorMsg = `Recovered stale PROCESSING event (worker=${row.claimed_by || 'unknown'}, claimedAt=${row.claimed_at || 'unknown'}).`;

        const failResult = failStmt.run(nextRetryCount, errorMsg, nextRetryAt, nowIso, row.id);
        if (failResult.changes !== 1) {
          continue;
        }

        if (canRetry) {
          requeueStmt.run(nowIso, row.id);
          requeued.push(mapRowToEvent(selectStmt.get(row.id)));
        } else {
          exhausted.push(mapRowToEvent(selectStmt.get(row.id)));
        }
      }

      return { requeued, exhausted };
    });
  }

  /**
   * List failed events eligible for automatic retry (next_retry_at set and <= nowIso, retry_count < max_retries).
   * Non-retryable failures keep next_retry_at = NULL and are never auto-requeued.
   */
  listRetryableDueEvents(nowIso = new Date().toISOString(), limit = 50) {
    const safeLimit = clampLimit(limit, 50);
    const db = this.connection.getInstance();
    const rows = db
      .prepare(
        `SELECT * FROM adms_events
         WHERE status = 'PROCESSING_FAILED'
           AND retry_count < max_retries
           AND next_retry_at IS NOT NULL
           AND next_retry_at <= ?
         ORDER BY next_retry_at ASC
         LIMIT ?`
      )
      .all(nowIso, safeLimit);
    return rows.map(mapRowToEvent);
  }

  updateStatus(eventId, fields) {
    return this.connection.runInTransaction((db) => {
      const existing = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
      if (!existing) {
        return null;
      }

      const nextStatus = fields.status !== undefined ? fields.status : existing.status;
      const retryCount = fields.retryCount !== undefined ? fields.retryCount : existing.retry_count;
      const lastError = fields.lastError !== undefined ? fields.lastError : existing.last_error;
      const lastErrorCategory =
        fields.lastErrorCategory !== undefined
          ? fields.lastErrorCategory
          : existing.last_error_category;
      const claimedBy = fields.claimedBy !== undefined ? fields.claimedBy : existing.claimed_by;
      const claimedAt = fields.claimedAt !== undefined ? fields.claimedAt : existing.claimed_at;
      const nextRetryAt =
        fields.nextRetryAt !== undefined ? fields.nextRetryAt : existing.next_retry_at;
      const parserName =
        fields.parserName !== undefined ? fields.parserName : existing.parser_name;
      const normalizedEventsJson =
        fields.normalizedEvents !== undefined
          ? fields.normalizedEvents === null
            ? null
            : JSON.stringify(fields.normalizedEvents)
          : existing.normalized_events_json;
      const processingDurationMs =
        fields.processingDurationMs !== undefined
          ? fields.processingDurationMs
          : existing.processing_duration_ms;
      const processedAt =
        fields.processedAt !== undefined ? fields.processedAt : existing.processed_at;
      const updatedAt = new Date().toISOString();

      db.prepare(
        `UPDATE adms_events
         SET status = ?,
             retry_count = ?,
             last_error = ?,
             last_error_category = ?,
             claimed_by = ?,
             claimed_at = ?,
             next_retry_at = ?,
             parser_name = ?,
             normalized_events_json = ?,
             processing_duration_ms = ?,
             processed_at = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(
        nextStatus,
        retryCount,
        lastError,
        lastErrorCategory,
        claimedBy,
        claimedAt,
        nextRetryAt,
        parserName,
        normalizedEventsJson,
        processingDurationMs,
        processedAt,
        updatedAt,
        eventId
      );

      const updated = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
      return mapRowToEvent(updated);
    });
  }

  /**
   * Atomically claim up to `limit` eligible PROCESSED + PENDING_DELIVERY events for a delivery worker.
   * Unprocessed events (status != 'PROCESSED') can never be claimed for cloud delivery.
   */
  claimPendingDeliveryBatch(workerId, limit = 10, nowIso = new Date().toISOString()) {
    const safeLimit = clampLimit(limit, 10);

    return this.connection.runInTransaction((db) => {
      const candidates = db
        .prepare(
          `SELECT id FROM adms_events
           WHERE status = 'PROCESSED'
             AND delivery_status = 'PENDING_DELIVERY'
             AND (delivery_next_retry_at IS NULL OR delivery_next_retry_at <= ?)
           ORDER BY COALESCE(processed_at, received_at) ASC
           LIMIT ?`
        )
        .all(nowIso, safeLimit);

      if (candidates.length === 0) {
        return [];
      }

      const claimStmt = db.prepare(
        `UPDATE adms_events
         SET delivery_status = 'DELIVERING',
             delivery_claimed_by = ?,
             delivery_claimed_at = ?,
             updated_at = ?
         WHERE id = ?
           AND status = 'PROCESSED'
           AND delivery_status = 'PENDING_DELIVERY'
           AND (delivery_next_retry_at IS NULL OR delivery_next_retry_at <= ?)`
      );
      const selectStmt = db.prepare('SELECT * FROM adms_events WHERE id = ?');

      const claimed = [];
      for (const candidate of candidates) {
        const result = claimStmt.run(workerId, nowIso, nowIso, candidate.id, nowIso);
        if (result.changes === 1) {
          const row = selectStmt.get(candidate.id);
          if (row) {
            claimed.push(mapRowToEvent(row));
          }
        }
      }

      return claimed;
    });
  }

  /**
   * Atomically mark a claimed delivery as DELIVERED only if caller still owns the delivery claim.
   */
  completeDelivery(eventId, workerId, details = {}) {
    return this.connection.runInTransaction((db) => {
      const existing = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
      if (!existing) {
        return { updated: false, reason: 'NOT_FOUND', event: null };
      }
      if (existing.delivery_status !== 'DELIVERING' || existing.delivery_claimed_by !== workerId) {
        return { updated: false, reason: 'CLAIM_LOST', event: mapRowToEvent(existing) };
      }

      const nowIso = details.deliveredAt || new Date().toISOString();
      const nextAttempts = existing.delivery_attempts + (details.incrementAttempt === false ? 0 : 1);
      const reference = details.pingResponseReference
        ? String(details.pingResponseReference).slice(0, 256)
        : null;

      const result = db
        .prepare(
          `UPDATE adms_events
           SET delivery_status = 'DELIVERED',
               delivery_attempts = ?,
               delivered_at = ?,
               ping_response_reference = ?,
               delivery_claimed_by = NULL,
               delivery_claimed_at = NULL,
               delivery_next_retry_at = NULL,
               delivery_last_error = NULL,
               delivery_last_error_category = NULL,
               updated_at = ?
           WHERE id = ?
             AND delivery_status = 'DELIVERING'
             AND delivery_claimed_by = ?`
        )
        .run(nextAttempts, nowIso, reference, nowIso, eventId, workerId);

      if (result.changes !== 1) {
        const current = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
        return { updated: false, reason: 'CLAIM_LOST', event: mapRowToEvent(current) };
      }

      const updated = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
      return { updated: true, reason: null, event: mapRowToEvent(updated) };
    });
  }

  /**
   * Atomically record a failed cloud delivery attempt and clear the worker claim.
   */
  failDelivery(eventId, workerId, details = {}) {
    return this.connection.runInTransaction((db) => {
      const existing = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
      if (!existing) {
        return { updated: false, reason: 'NOT_FOUND', event: null };
      }
      if (existing.delivery_status !== 'DELIVERING' || existing.delivery_claimed_by !== workerId) {
        return { updated: false, reason: 'CLAIM_LOST', event: mapRowToEvent(existing) };
      }

      const nowIso = new Date().toISOString();
      const nextAttempts = existing.delivery_attempts + (details.incrementAttempt === false ? 0 : 1);
      const lastError = details.lastError ? String(details.lastError).slice(0, 1024) : null;
      const lastErrorCategory = details.lastErrorCategory
        ? String(details.lastErrorCategory).slice(0, 64)
        : 'UNKNOWN_ERROR';
      const nextRetryAt = details.nextRetryAt !== undefined ? details.nextRetryAt : null;

      const result = db
        .prepare(
          `UPDATE adms_events
           SET delivery_status = 'DELIVERY_FAILED',
               delivery_attempts = ?,
               delivery_last_error = ?,
               delivery_last_error_category = ?,
               delivery_claimed_by = NULL,
               delivery_claimed_at = NULL,
               delivery_next_retry_at = ?,
               updated_at = ?
           WHERE id = ?
             AND delivery_status = 'DELIVERING'
             AND delivery_claimed_by = ?`
        )
        .run(nextAttempts, lastError, lastErrorCategory, nextRetryAt, nowIso, eventId, workerId);

      if (result.changes !== 1) {
        const current = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
        return { updated: false, reason: 'CLAIM_LOST', event: mapRowToEvent(current) };
      }

      const updated = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
      return { updated: true, reason: null, event: mapRowToEvent(updated) };
    });
  }

  /**
   * Recover events stuck in DELIVERING past the configured timeout (e.g. crash/restart).
   */
  recoverStaleDeliveries(staleBeforeIso, computeBackoffIso) {
    return this.connection.runInTransaction((db) => {
      const staleRows = db
        .prepare(
          `SELECT * FROM adms_events
           WHERE delivery_status = 'DELIVERING'
             AND (delivery_claimed_at IS NULL OR delivery_claimed_at <= ?)
           ORDER BY COALESCE(delivery_claimed_at, updated_at) ASC`
        )
        .all(staleBeforeIso);

      if (staleRows.length === 0) {
        return { requeued: [], exhausted: [] };
      }

      const nowIso = new Date().toISOString();
      const failStmt = db.prepare(
        `UPDATE adms_events
         SET delivery_status = 'DELIVERY_FAILED',
             delivery_attempts = ?,
             delivery_last_error = ?,
             delivery_last_error_category = 'STALE_DELIVERY_TIMEOUT',
             delivery_claimed_by = NULL,
             delivery_claimed_at = NULL,
             delivery_next_retry_at = ?,
             updated_at = ?
         WHERE id = ? AND delivery_status = 'DELIVERING'`
      );
      const requeueStmt = db.prepare(
        `UPDATE adms_events
         SET delivery_status = 'PENDING_DELIVERY',
             updated_at = ?
         WHERE id = ? AND delivery_status = 'DELIVERY_FAILED'`
      );
      const selectStmt = db.prepare('SELECT * FROM adms_events WHERE id = ?');

      const requeued = [];
      const exhausted = [];

      for (const row of staleRows) {
        const nextAttempts = row.delivery_attempts + 1;
        const canRetry = nextAttempts < row.delivery_max_attempts;
        const nextRetryAt =
          canRetry && typeof computeBackoffIso === 'function'
            ? computeBackoffIso(nextAttempts)
            : null;
        const errorMsg = `Recovered stale DELIVERING event (worker=${row.delivery_claimed_by || 'unknown'}, claimedAt=${row.delivery_claimed_at || 'unknown'}).`;

        const res = failStmt.run(nextAttempts, errorMsg, nextRetryAt, nowIso, row.id);
        if (res.changes !== 1) {
          continue;
        }

        if (canRetry) {
          requeueStmt.run(nowIso, row.id);
          requeued.push(mapRowToEvent(selectStmt.get(row.id)));
        } else {
          exhausted.push(mapRowToEvent(selectStmt.get(row.id)));
        }
      }

      return { requeued, exhausted };
    });
  }

  listRetryableDueDeliveries(nowIso = new Date().toISOString(), limit = 50) {
    const safeLimit = clampLimit(limit, 50);
    const db = this.connection.getInstance();
    const rows = db
      .prepare(
        `SELECT * FROM adms_events
         WHERE status = 'PROCESSED'
           AND delivery_status = 'DELIVERY_FAILED'
           AND delivery_attempts < delivery_max_attempts
           AND delivery_next_retry_at IS NOT NULL
           AND delivery_next_retry_at <= ?
         ORDER BY delivery_next_retry_at ASC
         LIMIT ?`
      )
      .all(nowIso, safeLimit);
    return rows.map(mapRowToEvent);
  }

  requeueDelivery(eventId, nextRetryAt = null) {
    return this.connection.runInTransaction((db) => {
      const existing = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
      if (!existing) {
        throw new Error(`Event "${eventId}" not found.`);
      }
      if (existing.status !== 'PROCESSED') {
        throw new Error(`Only PROCESSED events can be requeued for delivery.`);
      }
      if (existing.delivery_status !== 'DELIVERY_FAILED') {
        throw new Error(
          `Only DELIVERY_FAILED events can be requeued (current: ${existing.delivery_status}).`
        );
      }
      if (existing.delivery_attempts >= existing.delivery_max_attempts) {
        throw new Error(
          `Event "${eventId}" reached max delivery attempts (${existing.delivery_attempts}/${existing.delivery_max_attempts}).`
        );
      }

      const nowIso = new Date().toISOString();
      db.prepare(
        `UPDATE adms_events
         SET delivery_status = 'PENDING_DELIVERY',
             delivery_next_retry_at = ?,
             delivery_claimed_by = NULL,
             delivery_claimed_at = NULL,
             updated_at = ?
         WHERE id = ?`
      ).run(nextRetryAt, nowIso, eventId);

      const updated = db.prepare('SELECT * FROM adms_events WHERE id = ?').get(eventId);
      return mapRowToEvent(updated);
    });
  }

  listByDeliveryStatuses(statuses, limit = 50) {
    if (!Array.isArray(statuses) || statuses.length === 0) {
      return [];
    }
    const safeLimit = clampLimit(limit, 50);
    const placeholders = statuses.map(() => '?').join(', ');
    const db = this.connection.getInstance();
    const rows = db
      .prepare(
        `SELECT * FROM adms_events
         WHERE delivery_status IN (${placeholders})
         ORDER BY COALESCE(processed_at, received_at) ASC
         LIMIT ?`
      )
      .all(...statuses, safeLimit);
    return rows.map(mapRowToEvent);
  }
}

module.exports = {
  EventRepository,
  isSqliteBusyError,
};
