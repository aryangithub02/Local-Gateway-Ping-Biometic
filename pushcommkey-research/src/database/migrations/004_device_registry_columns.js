'use strict';

module.exports = {
  version: '004',
  name: 'device_registry_columns',
  up(db) {
    db.exec(`
      ALTER TABLE devices ADD COLUMN serial_number TEXT;
      ALTER TABLE devices ADD COLUMN manufacturer TEXT;
      ALTER TABLE devices ADD COLUMN model TEXT;
      ALTER TABLE devices ADD COLUMN firmware_version TEXT;
      ALTER TABLE devices ADD COLUMN protocol TEXT CHECK (
        protocol IS NULL OR protocol IN ('adms', 'tcp', 'unknown')
      );
      ALTER TABLE devices ADD COLUMN network_config_json TEXT;
      ALTER TABLE devices ADD COLUMN registration_status TEXT NOT NULL DEFAULT 'ENABLED' CHECK (
        registration_status IN ('ENABLED', 'DISABLED')
      );
      ALTER TABLE devices ADD COLUMN auth_config_ref TEXT;
      ALTER TABLE devices ADD COLUMN last_communication_at TEXT;
      ALTER TABLE devices ADD COLUMN last_successful_upload_at TEXT;
      ALTER TABLE devices ADD COLUMN last_communication_error TEXT;
      ALTER TABLE devices ADD COLUMN last_received_event_id TEXT;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_serial_number
        ON devices(serial_number)
        WHERE serial_number IS NOT NULL;

      CREATE INDEX IF NOT EXISTS idx_devices_protocol_status
        ON devices(protocol, registration_status);
    `);
  },
};
