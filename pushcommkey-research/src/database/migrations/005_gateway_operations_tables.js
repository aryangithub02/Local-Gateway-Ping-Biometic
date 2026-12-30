'use strict';

module.exports = {
  version: '005',
  name: 'gateway_operations_tables',
  up(db) {
    db.exec(`
      ALTER TABLE devices ADD COLUMN display_name TEXT;

      CREATE TABLE IF NOT EXISTS communication_logs (
        id TEXT PRIMARY KEY,
        timestamp TEXT NOT NULL,
        device_serial TEXT,
        protocol TEXT NOT NULL DEFAULT 'adms',
        method TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        url TEXT NOT NULL,
        client_ip TEXT,
        content_type TEXT,
        payload_bytes INTEGER NOT NULL DEFAULT 0,
        auth_outcome TEXT,
        persistence_outcome TEXT,
        event_id TEXT,
        status_code INTEGER,
        duration_ms INTEGER,
        error_category TEXT,
        headers_json TEXT,
        query_json TEXT,
        payload_preview TEXT,
        response_json TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_comm_logs_timestamp
        ON communication_logs(timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_comm_logs_device_serial
        ON communication_logs(device_serial, timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_comm_logs_status_code
        ON communication_logs(status_code, timestamp DESC);

      CREATE TABLE IF NOT EXISTS device_commands (
        id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        device_serial TEXT,
        protocol TEXT NOT NULL,
        command_type TEXT NOT NULL,
        parameters_json TEXT,
        status TEXT NOT NULL CHECK (
          status IN ('QUEUED', 'SENT', 'ACKNOWLEDGED', 'COMPLETED', 'FAILED', 'UNSUPPORTED')
        ),
        verification_note TEXT,
        requested_by TEXT,
        response_payload TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_device_commands_device
        ON device_commands(device_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_device_commands_status
        ON device_commands(status, created_at DESC);

      CREATE TABLE IF NOT EXISTS gateway_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  },
};
