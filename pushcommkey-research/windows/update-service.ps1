#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Safely upgrades the Biometric Gateway Service with automatic backup and rollback.

.DESCRIPTION
  1. Stops the service gracefully.
  2. Creates and verifies a WAL-safe SQLite backup.
  3. Backs up current application binaries.
  4. Copies the new release binaries (NEVER touching C:\ProgramData\BiometricGateway\data).
  5. Starts the service (runs pending SQLite migrations automatically).
  6. Verifies /health; rolls back previous application binaries automatically if startup fails.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$NewReleaseDir,
  [string]$InstallDir = "C:\Program Files\BiometricGateway",
  [string]$ProgramDataDir = "C:\ProgramData\BiometricGateway",
  [string]$ServiceName = "BiometricGateway",
  [int]$Port = 8080
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if (-not (Test-Path $NewReleaseDir)) {
  throw "New release directory not found: $NewReleaseDir"
}

$appDir = Join-Path $InstallDir "app"
$rollbackDir = Join-Path $InstallDir ("app.rollback." + (Get-Date -Format "yyyyMMddHHmmss"))
$backupDir = Join-Path $ProgramDataDir "data\backups"
$dbPath = Join-Path $ProgramDataDir "data\gateway.sqlite"
$nodeExe = Join-Path $InstallDir "runtime\node.exe"
if (-not (Test-Path $nodeExe)) { $nodeExe = "node" }

# 1. Stop service gracefully
Write-Host "[UPDATE] Stopping '$ServiceName' gracefully..." -ForegroundColor Cyan
Stop-Service -Name $ServiceName -ErrorAction SilentlyContinue
Start-Sleep -Seconds 3

# 2. Backup SQLite database before touching binaries
if (Test-Path $dbPath) {
  Write-Host "[UPDATE] Backing up SQLite database to $backupDir..." -ForegroundColor Cyan
  $script = "const { createDatabaseConnection } = require('$($appDir.Replace('\','\\'))\\src\\database\\connection'); const { createDatabaseBackup } = require('$($appDir.Replace('\','\\'))\\src\\database\\backup'); const c = createDatabaseConnection({ path: '$($dbPath.Replace('\','\\'))' }); try { const b = createDatabaseBackup(c, '$($backupDir.Replace('\','\\'))'); console.log(JSON.stringify(b)); } finally { c.close(); }"
  & $nodeExe -e $script
  if ($LASTEXITCODE -ne 0) {
    Start-Service -Name $ServiceName -ErrorAction SilentlyContinue
    throw "Pre-update SQLite backup failed. Aborting update and restarting existing service."
  }
}

# 3. Preserve old application binaries for rollback
Write-Host "[UPDATE] Staging rollback copy at $rollbackDir..." -ForegroundColor Cyan
if (Test-Path $appDir) {
  Rename-Item -Path $appDir -NewName (Split-Path $rollbackDir -Leaf)
}

try {
  # 4. Install new application binaries (persistent data directory is untouched)
  Copy-Item -Path $NewReleaseDir -Destination $appDir -Recurse -Force

  # 5. Start updated service (applies pending idempotent migrations + integrity check)
  Write-Host "[UPDATE] Starting updated '$ServiceName'..." -ForegroundColor Cyan
  Start-Service -Name $ServiceName

  # 6. Verify /health
  $healthy = $false
  for ($i = 0; $i -lt 15; $i++) {
    Start-Sleep -Seconds 2
    try {
      $resp = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 3 -ErrorAction Stop
      if ($resp.status -eq "ok") {
        $healthy = $true
        break
      }
    } catch { }
  }

  if (-not $healthy) {
    throw "Updated service failed health check at http://127.0.0.1:$Port/health."
  }

  Write-Host "[UPDATE] Upgrade complete and verified. Rollback snapshot retained at $rollbackDir" -ForegroundColor Green
} catch {
  Write-Warning "[UPDATE] Upgrade failed: $($_.Exception.Message). Rolling back previous binaries..."
  Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  if (Test-Path $appDir) {
    Remove-Item -Path $appDir -Recurse -Force
  }
  if (Test-Path $rollbackDir) {
    Rename-Item -Path $rollbackDir -NewName "app"
  }
  Start-Service -Name $ServiceName -ErrorAction SilentlyContinue
  throw "Upgrade rolled back to previous version due to: $($_.Exception.Message)"
}
