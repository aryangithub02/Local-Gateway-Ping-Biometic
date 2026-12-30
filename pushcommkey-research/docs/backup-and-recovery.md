# Backup and Recovery Procedure

The Local Biometric Gateway stores devices, PushCommKey hashes, durable attendance events, redacted communication logs, command history, and operational settings inside SQLite with Write-Ahead Logging (WAL) enabled.

WAL mode improves crash resilience and concurrent reads/writes, but **WAL alone is not a disaster-recovery backup**.

## 1. Creating a Verified Backup

Use the **Gateway Settings → Database Backup** button in the dashboard, or call:

```bash
curl -X POST http://127.0.0.1:8080/api/v1/backups \
  -H "Authorization: Bearer <DIAGNOSTICS_API_TOKEN>"
```

Under the hood, `src/database/backup.js`:
1. Executes SQLite `VACUUM INTO '<backup-file>'`, producing a consistent single-file snapshot while the gateway remains online in WAL mode.
2. Opens the newly created snapshot read-only and executes `PRAGMA integrity_check`.
3. Verifies `schema_migrations` is readable and records file size and timestamp.

Store backup snapshots off-host (encrypted at rest) on a scheduled interval.

## 2. Integrity Checks

Check database health and integrity at any time via `GET /api/v1/backups` or in SQLite:

```sql
PRAGMA integrity_check;
```

A healthy database returns `ok`.

## 3. Restoring From a Backup

1. Stop the gateway process gracefully (`SIGTERM` / `SIGINT`) so background workers drain in-flight operations and release SQLite locks.
2. Preserve the existing database file (plus `-wal` and `-shm` sidecar files) by moving them to a forensic archive directory.
3. Run `restoreDatabaseBackup(backupPath, targetPath)` from `src/database/backup.js` (or validate read-only with `PRAGMA integrity_check`, copy to a temporary path, and atomically rename into place).
4. Start the gateway. On startup:
   - Migrations verify schema version (`001`–`005`).
   - `EventProcessingWorker` automatically recovers stale `PROCESSING` events back to `PENDING_PROCESSING` when retries remain.
   - `PingDeliveryWorker` automatically recovers stale `DELIVERING` events back to `PENDING_DELIVERY` so unsynchronized attendance records are never lost.
5. Verify `/health`, `GET /api/v1/overview`, and `GET /api/v1/backups`.
