#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Safely uninstalls the Biometric Gateway Windows Service.

.DESCRIPTION
  Stops and unregisters the Windows service and removes its firewall rule.
  Preserves C:\ProgramData\BiometricGateway\data (SQLite attendance database) unless
  -DeleteData is explicitly specified.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = "C:\Program Files\BiometricGateway",
  [string]$ProgramDataDir = "C:\ProgramData\BiometricGateway",
  [string]$ServiceName = "BiometricGateway",
  [switch]$DeleteData
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$winSwExe = Join-Path $InstallDir "$ServiceName.exe"
$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue

if ($svc) {
  Write-Host "[UNINSTALL] Stopping service '$ServiceName'..." -ForegroundColor Cyan
  if ($svc.Status -ne "Stopped") {
    Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 3
  }
  if (Test-Path $winSwExe) {
    & $winSwExe uninstall | Out-Null
  } else {
    & sc.exe delete $ServiceName | Out-Null
  }
  Write-Host "[UNINSTALL] Service '$ServiceName' removed." -ForegroundColor Green
} else {
  Write-Host "[UNINSTALL] Service '$ServiceName' is not currently registered." -ForegroundColor Yellow
}

# Remove scoped firewall rule(s)
Get-NetFirewallRule -DisplayName "Biometric Gateway Service*" -ErrorAction SilentlyContinue |
  Remove-NetFirewallRule -ErrorAction SilentlyContinue
Write-Host "[UNINSTALL] Removed Biometric Gateway firewall rules." -ForegroundColor Cyan

if ($DeleteData) {
  if (Test-Path $ProgramDataDir) {
    Write-Warning "Deleting persistent data directory: $ProgramDataDir"
    Remove-Item -Path $ProgramDataDir -Recurse -Force
  }
} else {
  Write-Host "[UNINSTALL] Persistent attendance database and logs preserved at: $ProgramDataDir" -ForegroundColor Green
}
