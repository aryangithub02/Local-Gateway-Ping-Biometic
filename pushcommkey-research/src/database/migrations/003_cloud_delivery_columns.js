'use strict';

module.exports = {
  version: '003',
  name: 'cloud_delivery_columns',
  up(db) {
    db.exec(`
      ALTER TABLE adms_events ADD COLUMN delivery_status TEXT CHECK (
        delivery_status IS NULL OR delivery_status IN (
          'PENDING_DELIVERY',
          'DELIVERING',
          'DELIVERED',
          'DELIVERY_FAILED'
        )
      );
      ALTER TABLE adms_events ADD COLUMN delivery_attempts INTEGER NOT NULL DEFAULT 0 CHECK (
        delivery_attempts >= 0
      );
      ALTER TABLE adms_events ADD COLUMN delivery_max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (
        delivery_max_attempts >= 0
      );
      ALTER TABLE adms_events ADD COLUMN delivery_next_retry_at TEXT;
      ALTER TABLE adms_events ADD COLUMN delivery_claimed_by TEXT;
      ALTER TABLE adms_events ADD COLUMN delivery_claimed_at TEXT;
      ALTER TABLE adms_events ADD COLUMN delivery_last_error TEXT;
      ALTER TABLE adms_events ADD COLUMN delivery_last_error_category TEXT;
      ALTER TABLE adms_events ADD COLUMN delivered_at TEXT;
      ALTER TABLE adms_events ADD COLUMN ping_response_reference TEXT;

      CREATE INDEX IF NOT EXISTS idx_adms_events_delivery_claimable
        ON adms_events(status, delivery_status, delivery_next_retry_at, processed_at ASC);

      CREATE INDEX IF NOT EXISTS idx_adms_events_stale_delivery
        ON adms_events(delivery_status, delivery_claimed_at ASC);
    `);
  },
};
