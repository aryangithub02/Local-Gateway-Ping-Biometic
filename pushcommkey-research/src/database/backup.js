'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

/**
 * Check SQLite database integrity using PRAGMA integrity_check.
 */
function verifyDatabaseIntegrity(connection) {
  if (!connection || !connection.isOpen()) {
    return { ok: false, message: 'Database connection is closed.' };
  }
  const db = connection.getInstance();
  const rows = db.prepare('PRAGMA integrity_check;').all();
  const messages = rows.map((row) => row.integrity_check || Object.values(row)[0]);
  const ok = messages.length === 1 && messages[0] === 'ok';
  return {
    ok,
    message: ok ? 'ok' : messages.join('; '),
  };
}

/**
 * Validate a standalone SQLite backup file by opening it read-only and running integrity_check.
 */
function validateBackupFile(backupPath) {
  if (!backupPath || typeof backupPath !== 'string' || !fs.existsSync(backupPath)) {
    return { ok: false, error: 'Backup file does not exist.' };
  }

  let checkDb;
  try {
    checkDb = new DatabaseSync(backupPath, { readOnly: true });
    const rows = checkDb.prepare('PRAGMA integrity_check;').all();
    const messages = rows.map((row) => row.integrity_check || Object.values(row)[0]);
    const ok = messages.length === 1 && messages[0] === 'ok';
    const migrationRow = checkDb
      .prepare('SELECT COUNT(*) AS count FROM schema_migrations')
      .get();
    return {
      ok,
      integrity: ok ? 'ok' : messages.join('; '),
      migrationsCount: migrationRow ? migrationRow.count : 0,
      sizeBytes: fs.statSync(backupPath).size,
    };
  } catch (error) {
    return { ok: false, error: error.message };
  } finally {
    if (checkDb) {
      try {
        checkDb.close();
      } catch {
        // Ignore close errors during validation cleanup.
      }
    }
  }
}

/**
 * Create a WAL-safe point-in-time SQLite backup using VACUUM INTO and verify its integrity.
 * Never overwrites existing backup files.
 */
function createDatabaseBackup(connection, backupDir) {
  if (!connection || !connection.isOpen()) {
    throw new Error('Cannot create backup: database connection is closed.');
  }
  if (!backupDir || typeof backupDir !== 'string') {
    throw new Error('Backup directory path is required.');
  }

  const resolvedDir = path.resolve(backupDir);
  fs.mkdirSync(resolvedDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `gateway-backup-${stamp}.sqlite`;
  const targetPath = path.resolve(resolvedDir, fileName);

  // Prevent path traversal outside backupDir.
  if (!targetPath.startsWith(resolvedDir + path.sep)) {
    throw new Error('Invalid backup destination path.');
  }
  if (fs.existsSync(targetPath)) {
    throw new Error(`Backup target already exists: ${fileName}`);
  }

  // Escape single quotes for SQLite VACUUM INTO literal.
  const escapedTarget = targetPath.replace(/'/g, "''");
  const db = connection.getInstance();
  db.exec(`VACUUM INTO '${escapedTarget}';`);

  const validation = validateBackupFile(targetPath);
  if (!validation.ok) {
    throw new Error(`Backup verification failed: ${validation.error || validation.integrity}`);
  }

  return {
    fileName,
    createdAt: new Date().toISOString(),
    sizeBytes: validation.sizeBytes,
    integrity: validation.integrity,
    migrationsCount: validation.migrationsCount,
  };
}

/**
 * List available SQLite backup files inside backupDir (metadata only, never exposes absolute server paths).
 */
function listDatabaseBackups(backupDir) {
  if (!backupDir || !fs.existsSync(backupDir)) {
    return [];
  }
  const resolvedDir = path.resolve(backupDir);
  const files = fs
    .readdirSync(resolvedDir)
    .filter((name) => name.endsWith('.sqlite') && !name.includes('..'));

  return files
    .map((fileName) => {
      const fullPath = path.resolve(resolvedDir, fileName);
      if (!fullPath.startsWith(resolvedDir + path.sep)) {
        return null;
      }
      const stat = fs.statSync(fullPath);
      return {
        fileName,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
      };
    })
    .filter(Boolean)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

/**
 * Safely restore a validated SQLite backup to a target path.
 * Refuses to restore an invalid or missing backup file.
 */
function restoreDatabaseBackup(backupPath, targetPath) {
  const validation = validateBackupFile(backupPath);
  if (!validation.ok) {
    throw new Error(
      `Refusing to restore invalid backup: ${validation.error || validation.integrity}`
    );
  }

  const resolvedTarget = path.resolve(targetPath);
  fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true });
  const tempRestorePath = `${resolvedTarget}.restoring`;
  fs.copyFileSync(backupPath, tempRestorePath);

  const postCopy = validateBackupFile(tempRestorePath);
  if (!postCopy.ok) {
    fs.rmSync(tempRestorePath, { force: true });
    throw new Error(`Post-copy backup validation failed: ${postCopy.error || postCopy.integrity}`);
  }

  fs.renameSync(tempRestorePath, resolvedTarget);
  return {
    restored: true,
    sizeBytes: postCopy.sizeBytes,
    integrity: postCopy.integrity,
    migrationsCount: postCopy.migrationsCount,
  };
}

/**
 * Prune expired or excess SQLite backup files inside backupDir.
 * Always keeps at least 1 newest verified backup when backups exist.
 */
function pruneOldBackups(backupDir, options = {}) {
  if (!backupDir || !fs.existsSync(backupDir)) {
    return { removed: [] };
  }
  const retentionDays =
    Number.isInteger(options.retentionDays) && options.retentionDays >= 1
      ? options.retentionDays
      : 30;
  const maxBackups =
    Number.isInteger(options.maxBackups) && options.maxBackups >= 1 ? options.maxBackups : 30;
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const cutoffMs = nowMs - retentionDays * 24 * 60 * 60 * 1000;

  const resolvedDir = path.resolve(backupDir);
  const backups = listDatabaseBackups(resolvedDir); // Sorted newest first.
  const removed = [];

  for (let i = 0; i < backups.length; i += 1) {
    // Always retain the most recent backup snapshot.
    if (i === 0) {
      continue;
    }
    const item = backups[i];
    const createdMs = Date.parse(item.createdAt);
    const overCount = i >= maxBackups;
    const expired = Number.isFinite(createdMs) && createdMs < cutoffMs;
    if (!overCount && !expired) {
      continue;
    }
    const fullPath = path.resolve(resolvedDir, item.fileName);
    if (!fullPath.startsWith(resolvedDir + path.sep)) {
      continue;
    }
    fs.rmSync(fullPath, { force: true });
    removed.push(item.fileName);
  }

  return { removed };
}

/**
 * Start a non-blocking periodic backup scheduler with retention pruning.
 */
function startBackupScheduler(connection, backupDir, options = {}) {
  const intervalMs =
    Number.isInteger(options.intervalMs) && options.intervalMs >= 60000
      ? options.intervalMs
      : 24 * 60 * 60 * 1000; // Daily default
  const retentionDays = options.retentionDays || 30;
  const maxBackups = options.maxBackups || 30;
  const logger = options.logger || null;

  const runCycle = () => {
    try {
      const backup = createDatabaseBackup(connection, backupDir);
      const pruned = pruneOldBackups(backupDir, { retentionDays, maxBackups });
      if (logger && typeof logger.info === 'function') {
        logger.info('backup', 'Scheduled SQLite backup completed.', {
          fileName: backup.fileName,
          sizeBytes: backup.sizeBytes,
          prunedCount: pruned.removed.length,
        });
      }
      return { ok: true, backup, pruned };
    } catch (error) {
      if (logger && typeof logger.error === 'function') {
        logger.error('backup', `Scheduled SQLite backup failed: ${error.message}`);
      }
      return { ok: false, error: error.message };
    }
  };

  const timer = setInterval(runCycle, intervalMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return {
    runNow: runCycle,
    stop: () => clearInterval(timer),
  };
}

module.exports = {
  verifyDatabaseIntegrity,
  validateBackupFile,
  createDatabaseBackup,
  listDatabaseBackups,
  restoreDatabaseBackup,
  pruneOldBackups,
  startBackupScheduler,
};
