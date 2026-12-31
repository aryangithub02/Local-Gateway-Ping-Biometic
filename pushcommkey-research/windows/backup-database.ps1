#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Runs WAL-safe SQLite backup, integrity verification, or backup restoration for Biometric Gateway.
#>
[CmdletBinding()]
param(
  [ValidateSet("Backup", "Verify", "Restore")]
  [string]$Action = "Backup",
  [string]$InstallDir = "C:\Program Files\BiometricGateway",
  [string]$ProgramDataDir = "C:\ProgramData\BiometricGateway",
  [string]$ServiceName = "BiometricGateway",
  [string]$BackupFile = "",
  [int]$RetentionDays = 30,
  [int]$MaxBackups = 30
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$appDir = Join-Path $InstallDir "app"
$dbPath = Join-Path $ProgramDataDir "data\gateway.sqlite"
$backupDir = Join-Path $ProgramDataDir "data\backups"
$nodeExe = Join-Path $InstallDir "runtime\node.exe"
if (-not (Test-Path $nodeExe)) { $nodeExe = "node" }

if ($Action -eq "Backup") {
  $js = "const { createDatabaseConnection } = require('$($appDir.Replace('\','\\'))\\src\\database\\connection'); const { createDatabaseBackup, pruneOldBackups } = require('$($appDir.Replace('\','\\'))\\src\\database\\backup'); const c = createDatabaseConnection({ path: '$($dbPath.Replace('\','\\'))' }); try { const b = createDatabaseBackup(c, '$($backupDir.Replace('\','\\'))'); const p = pruneOldBackups('$($backupDir.Replace('\','\\'))', { retentionDays: $RetentionDays, maxBackups: $MaxBackups }); console.log(JSON.stringify({ backup: b, pruned: p }, null, 2)); } finally { c.close(); }"
  & $nodeExe -e $js
} elseif ($Action -eq "Verify") {
  $js = "const { createDatabaseConnection } = require('$($appDir.Replace('\','\\'))\\src\\database\\connection'); const { verifyDatabaseIntegrity } = require('$($appDir.Replace('\','\\'))\\src\\database\\backup'); const c = createDatabaseConnection({ path: '$($dbPath.Replace('\','\\'))' }); try { console.log(JSON.stringify(verifyDatabaseIntegrity(c), null, 2)); } finally { c.close(); }"
  & $nodeExe -e $js
} elseif ($Action -eq "Restore") {
  if (-not $BackupFile -or -not (Test-Path $BackupFile)) {
    throw "Valid -BackupFile path is required for -Action Restore."
  }
  Write-Host "[RESTORE] Stopping '$ServiceName'..." -ForegroundColor Cyan
  Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2

  $archiveDir = Join-Path $backupDir ("pre-restore-" + (Get-Date -Format "yyyyMMddHHmmss"))
  New-Item -ItemType Directory -Path $archiveDir -Force | Out-Null
  foreach ($ext in @("", "-wal", "-shm")) {
    $src = "$dbPath$ext"
    if (Test-Path $src) {
      Move-Item -Path $src -Destination $archiveDir -Force
    }
  }

  $js = "const { restoreDatabaseBackup } = require('$($appDir.Replace('\','\\'))\\src\\database\\backup'); console.log(JSON.stringify(restoreDatabaseBackup('$($BackupFile.Replace('\','\\'))', '$($dbPath.Replace('\','\\'))'), null, 2));"
  & $nodeExe -e $js
  if ($LASTEXITCODE -ne 0) {
    throw "Restore failed! Original database files were preserved in $archiveDir."
  }

  Write-Host "[RESTORE] Starting '$ServiceName'..." -ForegroundColor Cyan
  Start-Service -Name $ServiceName
  Write-Host "[RESTORE] Restore complete. Previous DB archived at $archiveDir" -ForegroundColor Green
}
