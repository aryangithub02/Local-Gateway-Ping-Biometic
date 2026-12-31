'use strict';

module.exports = {
  version: '006',
  name: 'virtual_devices_tables',
  up(db) {
    db.exec(`
      -- Tag physical vs virtual/simulated records authoritatively so test records never mix with real data.
      ALTER TABLE devices ADD COLUMN device_origin TEXT NOT NULL DEFAULT 'physical' CHECK (
        device_origin IN ('physical', 'virtual')
      );
      ALTER TABLE adms_events ADD COLUMN event_origin TEXT NOT NULL DEFAULT 'physical' CHECK (
        event_origin IN ('physical', 'simulated')
      );

      CREATE INDEX IF NOT EXISTS idx_devices_origin
        ON devices(device_origin, registration_status);
      CREATE INDEX IF NOT EXISTS idx_adms_events_origin_received
        ON adms_events(event_origin, received_at DESC);

      -- Strictly separate virtual eSSL K30 Pro terminal records.
      CREATE TABLE IF NOT EXISTS virtual_devices (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        manufacturer TEXT NOT NULL DEFAULT 'eSSL',
        model TEXT NOT NULL DEFAULT 'K30 Pro',
        serial_number TEXT NOT NULL UNIQUE,
        connectivity TEXT NOT NULL DEFAULT 'Built-in Wi-Fi',
        firmware_version TEXT NOT NULL DEFAULT 'Unverified',
        protocol_mode TEXT NOT NULL DEFAULT 'synthetic-adms' CHECK (
          protocol_mode IN ('synthetic-adms')
        ),
        hardware_protocol_status TEXT NOT NULL DEFAULT 'UNKNOWN',
        gateway_host TEXT NOT NULL DEFAULT '127.0.0.1',
        gateway_port INTEGER NOT NULL DEFAULT 3000,
        device_ip TEXT NOT NULL DEFAULT '192.168.1.120',
        wifi_network_name TEXT NOT NULL DEFAULT 'Office-WiFi-SIM',
        wifi_state TEXT NOT NULL DEFAULT 'CONNECTED' CHECK (
          wifi_state IN ('CONNECTED', 'DISCONNECTED')
        ),
        network_fault TEXT NOT NULL DEFAULT 'NONE' CHECK (
          network_fault IN ('NONE', 'WIFI_DISCONNECTED', 'GATEWAY_UNREACHABLE', 'TIMEOUT')
        ),
        auth_config_ref TEXT NOT NULL DEFAULT 'MAIN-ENTRANCE-KEY-01',
        lifecycle_state TEXT NOT NULL DEFAULT 'STOPPED' CHECK (
          lifecycle_state IN ('STOPPED', 'RUNNING')
        ),
        connection_state TEXT NOT NULL DEFAULT 'DISCONNECTED' CHECK (
          connection_state IN ('DISCONNECTED', 'CONNECTED', 'ERROR')
        ),
        last_stamp INTEGER NOT NULL DEFAULT 1000,
        last_communication_at TEXT,
        last_successful_communication_at TEXT,
        last_error TEXT,
        failure_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- Actual outbound requests sent by the virtual K30 Pro and responses received from the gateway.
      CREATE TABLE IF NOT EXISTS virtual_comm_logs (
        id TEXT PRIMARY KEY,
        virtual_device_id TEXT NOT NULL,
        device_serial TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        source TEXT NOT NULL,
        destination TEXT NOT NULL,
        operation TEXT NOT NULL DEFAULT 'HTTP',
        method TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        request_headers_json TEXT,
        request_payload TEXT,
        response_status INTEGER,
        response_body_json TEXT,
        duration_ms INTEGER,
        success INTEGER NOT NULL DEFAULT 0,
        error_message TEXT,
        scenario TEXT NOT NULL DEFAULT 'normal',
        gateway_event_id TEXT,
        FOREIGN KEY (virtual_device_id) REFERENCES virtual_devices(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_virtual_comm_logs_device_ts
        ON virtual_comm_logs(virtual_device_id, timestamp DESC);

      -- Local terminal history of simulated fingerprint attendance scans (always labelled SIMULATED).
      CREATE TABLE IF NOT EXISTS virtual_attendance_events (
        id TEXT PRIMARY KEY,
        virtual_device_id TEXT NOT NULL,
        device_serial TEXT NOT NULL,
        employee_id TEXT NOT NULL,
        employee_name TEXT NOT NULL,
        direction TEXT NOT NULL CHECK (direction IN ('IN', 'OUT')),
        verification_method TEXT NOT NULL DEFAULT 'Fingerprint (Simulated)',
        event_timestamp TEXT NOT NULL,
        stamp TEXT,
        source TEXT NOT NULL DEFAULT 'SIMULATED',
        payload_sent TEXT,
        gateway_event_id TEXT,
        http_status INTEGER,
        duplicate INTEGER NOT NULL DEFAULT 0,
        outcome TEXT NOT NULL CHECK (
          outcome IN ('ACCEPTED', 'DUPLICATE', 'REJECTED', 'NETWORK_ERROR')
        ),
        error_message TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (virtual_device_id) REFERENCES virtual_devices(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_virtual_attendance_device_ts
        ON virtual_attendance_events(virtual_device_id, created_at DESC);

      -- Command monitor history for virtual terminals (no fabricated K30 Pro command execution).
      CREATE TABLE IF NOT EXISTS virtual_device_commands (
        id TEXT PRIMARY KEY,
        virtual_device_id TEXT NOT NULL,
        device_serial TEXT NOT NULL,
        command_type TEXT NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('QUEUED', 'SENT', 'ACKNOWLEDGED', 'COMPLETED', 'FAILED')
        ),
        payload_json TEXT,
        response_json TEXT,
        note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (virtual_device_id) REFERENCES virtual_devices(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_virtual_commands_device_ts
        ON virtual_device_commands(virtual_device_id, created_at DESC);

      -- Development-only mock Ping delivery ledger (never populated in production).
      CREATE TABLE IF NOT EXISTS mock_ping_deliveries (
        id TEXT PRIMARY KEY,
        idempotency_key TEXT UNIQUE,
        gateway_event_id TEXT,
        device_serial TEXT,
        source TEXT NOT NULL DEFAULT 'SIMULATED',
        payload_json TEXT NOT NULL,
        http_status INTEGER NOT NULL,
        response_json TEXT NOT NULL,
        duplicate INTEGER NOT NULL DEFAULT 0,
        received_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_mock_ping_deliveries_ts
        ON mock_ping_deliveries(received_at DESC);
    `);
  },
};
