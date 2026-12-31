# Windows Background Service Deployment Guide

This guide describes how to package, deploy, upgrade, and validate the **Biometric Gateway Service** (`BiometricGateway`) on a 64-bit Windows PC (Windows 10/11 or Windows Server 2019+).

> **Important Honesty & Verification Notice**
> - Windows Service registration (`WinSW` / `sc.exe`), reboot/logout persistence, NTFS ACLs, Windows Firewall rules, and Inno Setup installer execution **cannot be verified inside a Linux development container** and must be tested on a real Windows PC before signing off on client deployment.
> - Physical **eSSL K30 Pro** communication protocol, PushCommKey support, and TCP/HTTP port compatibility are **not yet physically verified**. Do not assume ADMS, TCP port 4370, or any specific protocol until validated against real hardware.

## Architecture Overview

| Layer | Responsibility |
|---|---|
| **Background Service (`BiometricGateway`)** | Runs autonomously via WinSW under `NT SERVICE\BiometricGateway`. Hosts HTTP server, device endpoints, auth, SQLite WAL persistence, event processing worker, outbound HTTPS Ping delivery worker, health monitor, backup scheduler, and rotating redacted logs. |
| **Optional Dashboard UI** | Connects over authenticated local REST + SSE APIs (`/api/v1/*`). Closing the browser or logging out of Windows never stops the gateway service. |
| **Persistent Storage** | Stored strictly outside the install directory under `C:\ProgramData\BiometricGateway\data\` so upgrades and uninstalls never delete attendance data. |

## Directory Layout on Windows

```text
C:\Program Files\BiometricGateway\
├── BiometricGateway.exe        # WinSW-x64.exe renamed to match service ID
├── BiometricGateway.xml        # WinSW service definition (windows/BiometricGateway.xml)
├── runtime\node.exe            # Packaged production Node.js 22 LTS runtime
├── app\                        # Gateway source & production node_modules
└── scripts\                    # install/uninstall/update/backup/diagnostics PowerShell scripts

C:\ProgramData\BiometricGateway\
├── config\.env.production      # Production configuration (ACL: Service Read, Admin Full)
├── data\gateway.sqlite         # Persistent SQLite WAL database (+ -wal / -shm)
├── data\backups\               # Verified VACUUM INTO backup snapshots
├── data\BiometricGateway.lock  # Single-instance PID lock file
└── logs\gateway.log            # Structured JSON-lines rotating logs (+ WinSW logs)
```

## Service Configuration Summary

- **Service Name:** `BiometricGateway`
- **Display Name:** `Biometric Gateway Service`
- **Startup Type:** `Automatic (Delayed Start)`
- **Service Account:** `NT SERVICE\BiometricGateway` (least privilege, no Administrator rights)
- **Failure Recovery:** 1st failure → 5 s, 2nd failure → 15 s, subsequent failures → 60 s (resets after 24 h; graceful exit code `0` does not restart)
- **Shutdown Timeout:** 20 seconds (WinSW `stoptimeout`) / 15 seconds (Node graceful drain)

## Building the Windows Installer (On Windows)

1. Prepare a staging folder `pushcommkey-research\windows\dist-win\`:
   - Copy Node.js 22 LTS Windows x64 `node.exe` into `dist-win\runtime\node.exe`.
   - Download the official `WinSW-x64.exe` binary and save it as `dist-win\BiometricGateway.exe`.
   - Copy `pushcommkey-research\` (`src`, `package.json`, `package-lock.json`, `.env.production.example`) into `dist-win\app\` and run `npm ci --omit=dev` once on the **build machine** (never on the client PC).
2. Install **Inno Setup 6+** on the build machine.
3. Compile `pushcommkey-research\windows\installer\BiometricGateway.iss` using `ISCC.exe`.
4. Distribute the generated `windows\installer\output\BiometricGateway-Setup-1.0.0-x64.exe`.

## Safe Upgrades & Rollback

Run on the client PC from an elevated PowerShell prompt:

```powershell
powershell -ExecutionPolicy Bypass -File "C:\Program Files\BiometricGateway\scripts\update-service.ps1" `
  -NewReleaseDir "C:\Staging\BiometricGateway-1.0.1\app"
```

The upgrade script stops the service gracefully, creates and verifies a SQLite backup, preserves the previous `app\` directory for rollback, copies the new release without touching `C:\ProgramData\BiometricGateway\data\`, starts the service (running idempotent migrations + integrity verification), checks `/health`, and rolls back automatically if startup fails.

## Required On-Site Windows Acceptance Checklist

Before marking a client deployment complete, execute and record all 17 checks on a real Windows PC:

1. Install on a clean 64-bit Windows PC (no manual `npm` commands).
2. Reboot Windows and verify `BiometricGateway` starts automatically after delayed boot.
3. Confirm service runs with no user logged in.
4. Log out of Windows and confirm `/health` stays responsive from another LAN host.
5. Close the dashboard browser and confirm events continue processing.
6. Kill `node.exe` in Task Manager and confirm automatic restart (5 s / 15 s / 60 s).
7. Restart the service with pending events and verify recovery without duplicates.
8. Disconnect internet, generate attendance events, verify SQLite persistence.
9. Reconnect internet and verify pending events deliver to Ping over HTTPS.
10. Reboot Windows with pending events and verify delivery resumes after startup.
11. Confirm SQLite records survive restarts, upgrades, and uninstall (without `-DeleteData`).
12. Test graceful stop and start via `services.msc`.
13. Verify low disk-space warning/critical reporting.
14. Verify port conflict detection during install and startup.
15. Verify fail-closed startup on invalid `.env.production`.
16. Test `backup-database.ps1 -Action Backup`, `-Action Verify`, and `-Action Restore`.
17. Verify attempting to launch a second `serviceRunner.js` fails cleanly with `DUPLICATE_INSTANCE`.
