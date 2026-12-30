'use strict';

module.exports = {
  version: '002',
  name: 'event_processing_columns',
  up(db) {
    db.exec(`
      ALTER TABLE adms_events ADD COLUMN claimed_by TEXT;
      ALTER TABLE adms_events ADD COLUMN claimed_at TEXT;
      ALTER TABLE adms_events ADD COLUMN next_retry_at TEXT;
      ALTER TABLE adms_events ADD COLUMN last_error_category TEXT;
      ALTER TABLE adms_events ADD COLUMN parser_name TEXT;
      ALTER TABLE adms_events ADD COLUMN normalized_events_json TEXT;
      ALTER TABLE adms_events ADD COLUMN processing_duration_ms INTEGER CHECK (
        processing_duration_ms IS NULL OR processing_duration_ms >= 0
      );

      CREATE INDEX IF NOT EXISTS idx_adms_events_claimable
        ON adms_events(status, next_retry_at, received_at ASC);

      CREATE INDEX IF NOT EXISTS idx_adms_events_stale_processing
        ON adms_events(status, claimed_at ASC);
    `);
  },
};
