# Troubleshooting Guide — Biometric Gateway Service

## Quick Diagnostic Command

Run from PowerShell on the client PC:

```powershell
powershell -ExecutionPolicy Bypass -File "C:\Program Files\BiometricGateway\scripts\diagnostics.ps1"
```

Check log files in:
- `C:\ProgramData\BiometricGateway\logs\gateway.log` (structured redacted gateway logs)
- `C:\ProgramData\BiometricGateway\logs\BiometricGateway.err.log` (WinSW stderr)
- `C:\ProgramData\BiometricGateway\logs\BiometricGateway.wrapper.log` (WinSW lifecycle events)

---

## Common Issues

### 1. Service Fails to Start
- Inspect `gateway.log` and `BiometricGateway.err.log`.
- **Invalid configuration:** In production (`NODE_ENV=production`), `AUTH_ENABLED` cannot be `false`, `PING_API_MODE` cannot be `mock`, and `PING_API_BASE_URL` must use `https://`.
- **Duplicate instance error:** If a stale lock file remains after a power loss, confirm no stray `node.exe` process is running `serviceRunner.js`. `InstanceLock` automatically clears stale locks when the recorded PID is dead.

### 2. Port Conflict (`EADDRINUSE`)
- Find which process holds the port:
  ```powershell
  Get-NetTCPConnection -LocalPort 8080 -State Listen | Select-Object OwningProcess
  ```
- Either stop the conflicting program or update `PORT` in `C:\ProgramData\BiometricGateway\config\.env.production`, update the firewall rule, and restart the service.

### 3. Device Cannot Reach the Gateway
- Confirm the PC's network profile is **Private** or **Domain** (not Public).
- Verify the firewall rule exists: `Get-NetFirewallRule -DisplayName "Biometric Gateway Service*"`.
- Confirm the device and gateway PC are on the same trusted subnet.
- Confirm the physical **eSSL K30 Pro** protocol and port settings on-site (not yet physically verified in software).

### 4. Internet Outage / Pending Events Not Syncing
- Attendance events continue saving locally to `gateway.sqlite` during internet outages.
- When connectivity returns, `PingDeliveryWorker` retries automatically using exponential backoff and stable idempotency keys (no duplicates).
- Verify outbound HTTPS access to your configured `PING_API_BASE_URL` and check **Service Status → Pending Ping delivery** in the dashboard.

### 5. Low Disk Space
- Check `diagnostics.ps1` disk output. Free space below 1 GB triggers a warning; below 250 MB triggers a critical alert.
- Old rotated logs and excess backups are automatically pruned by retention settings (`LOG_RETENTION_DAYS`, `BACKUP_RETENTION_DAYS`, `BACKUP_MAX_COUNT`).

### 6. Database Integrity Check or Restore
- Verify integrity:
  ```powershell
  powershell -ExecutionPolicy Bypass -File "C:\Program Files\BiometricGateway\scripts\backup-database.ps1" -Action Verify
  ```
- Create an immediate verified backup:
  ```powershell
  powershell -ExecutionPolicy Bypass -File "C:\Program Files\BiometricGateway\scripts\backup-database.ps1" -Action Backup
  ```
- Restore from a verified backup (stops service, archives old DB + `-wal`/`-shm`, validates snapshot, swaps atomically, restarts):
  ```powershell
  powershell -ExecutionPolicy Bypass -File "C:\Program Files\BiometricGateway\scripts\backup-database.ps1" `
    -Action Restore `
    -BackupFile "C:\ProgramData\BiometricGateway\data\backups\gateway-backup-YYYY-MM-DD.sqlite"
  ```

### 7. Dashboard Shows Service Control Disabled
- On Windows, browser-based start/stop/restart is disabled by default (`ALLOW_DASHBOARD_SERVICE_CONTROL=false`) for least privilege. Use `services.msc` or `Restart-Service BiometricGateway` in an elevated PowerShell prompt.
- On Linux/macOS hosts, Windows Service Control Manager (`sc.exe`) is unavailable and the dashboard displays this honestly.
