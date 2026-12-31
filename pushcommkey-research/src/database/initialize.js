'use strict';

const migration001 = require('./migrations/001_initial_schema');
const migration002 = require('./migrations/002_event_processing_columns');
const migration003 = require('./migrations/003_cloud_delivery_columns');
const migration004 = require('./migrations/004_device_registry_columns');
const migration005 = require('./migrations/005_gateway_operations_tables');
const migration006 = require('./migrations/006_virtual_devices_tables');

const MIGRATIONS = [migration001, migration002, migration003, migration004, migration005, migration006];

/**
 * Initialize SQLite schema and apply pending migrations atomically.
 * Safe to invoke repeatedly across application restarts.
 */
function initializeDatabase(connection) {
  if (!connection || !connection.isOpen()) {
    throw new Error('Cannot initialize database: connection is not open.');
  }

  const db = connection.getInstance();

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const selectApplied = db.prepare('SELECT version FROM schema_migrations WHERE version = ?');
  const insertApplied = db.prepare(
    'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)'
  );

  const appliedVersions = [];

  for (const migration of MIGRATIONS) {
    const existing = selectApplied.get(migration.version);
    if (existing) {
      continue;
    }

    connection.runInTransaction((txDb) => {
      migration.up(txDb);
      insertApplied.run(migration.version, migration.name, new Date().toISOString());
    });

    appliedVersions.push(migration.version);
  }

  return {
    appliedVersions,
    pragmas: connection.getPragmas(),
  };
}

function checkDatabaseHealth(connection) {
  if (!connection || !connection.isOpen()) {
    return { ok: false, error: 'Database connection is closed.' };
  }

  try {
    const row = connection.getInstance().prepare('SELECT 1 AS alive').get();
    return {
      ok: Boolean(row && row.alive === 1),
      pragmas: connection.getPragmas(),
    };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

module.exports = {
  MIGRATIONS,
  initializeDatabase,
  checkDatabaseHealth,
};
