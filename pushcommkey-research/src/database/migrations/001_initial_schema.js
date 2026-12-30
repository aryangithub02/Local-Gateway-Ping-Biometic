'use strict';

module.exports = {
  version: '001',
  name: 'initial_schema',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS devices (
        device_id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS push_comm_keys (
        key_id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'ROTATED', 'REVOKED')),
        version INTEGER NOT NULL CHECK (version >= 1),
        hash_algorithm TEXT NOT NULL,
        key_salt TEXT NOT NULL,
        key_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        rotated_at TEXT,
        revoked_at TEXT,
        previous_key_id TEXT,
        FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE RESTRICT,
        FOREIGN KEY (previous_key_id) REFERENCES push_comm_keys(key_id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_push_comm_keys_device_status
        ON push_comm_keys(device_id, status);

      CREATE INDEX IF NOT EXISTS idx_push_comm_keys_device_version
        ON push_comm_keys(device_id, version DESC);

      -- Database-level guard ensuring at most one ACTIVE PushCommKey per device.
      CREATE UNIQUE INDEX IF NOT EXISTS idx_push_comm_keys_one_active
        ON push_comm_keys(device_id)
        WHERE status = 'ACTIVE';

      CREATE TABLE IF NOT EXISTS adms_events (
        id TEXT PRIMARY KEY,
        device_serial TEXT,
        device_id TEXT,
        endpoint TEXT NOT NULL,
        method TEXT NOT NULL,
        table_name TEXT,
        stamp TEXT,
        query_params_json TEXT NOT NULL,
        content_type TEXT,
        raw_payload TEXT,
        payload_encoding TEXT NOT NULL CHECK (payload_encoding IN ('utf8', 'base64', 'empty')),
        payload_bytes INTEGER NOT NULL DEFAULT 0 CHECK (payload_bytes >= 0),
        payload_hash TEXT,
        dedup_key TEXT,
        status TEXT NOT NULL CHECK (
          status IN ('RECEIVED', 'PENDING_PROCESSING', 'PROCESSING', 'PROCESSED', 'PROCESSING_FAILED')
        ),
        retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
        max_retries INTEGER NOT NULL DEFAULT 5 CHECK (max_retries >= 0),
        last_error TEXT,
        received_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        processed_at TEXT,
        FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_adms_events_status_received
        ON adms_events(status, received_at ASC);

      CREATE INDEX IF NOT EXISTS idx_adms_events_device_received
        ON adms_events(device_serial, received_at DESC);

      -- Deterministic deduplication guard when sufficient identifying data exists.
      CREATE UNIQUE INDEX IF NOT EXISTS idx_adms_events_dedup_key
        ON adms_events(dedup_key)
        WHERE dedup_key IS NOT NULL;
    `);
  },
};
