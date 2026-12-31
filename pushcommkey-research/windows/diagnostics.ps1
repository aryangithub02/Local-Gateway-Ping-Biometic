<#
.SYNOPSIS
  Runs local diagnostics for the Biometric Gateway Windows Service.
#>
[CmdletBinding()]
param(
  [string]$ServiceName = "BiometricGateway",
  [string]$ProgramDataDir = "C:\ProgramData\BiometricGateway",
  [int]$Port = 8080
)

Set-StrictMode -Version Latest

Write-Host "=== Biometric Gateway Service Diagnostics ===" -ForegroundColor Cyan
Write-Host ""

# 1. Windows Service Status
$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($svc) {
  Write-Host "Service Status  : $($svc.Status) (StartType: $($svc.StartType))"
} else {
  Write-Host "Service Status  : NOT INSTALLED" -ForegroundColor Red
}

# 2. Local IPv4 Addresses
$ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -ne "127.0.0.1" -and $_.IPAddress -notlike "169.254.*" } |
  Select-Object InterfaceAlias, IPAddress
Write-Host "Local LAN IPs   :"
$ips | ForEach-Object { Write-Host "  - $($_.InterfaceAlias): $($_.IPAddress)" }

# 3. Port check
$portInfo = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($portInfo) {
  Write-Host "TCP Port $Port   : LISTENING (PID $($portInfo[0].OwningProcess))" -ForegroundColor Green
} else {
  Write-Host "TCP Port $Port   : NOT LISTENING" -ForegroundColor Yellow
}

# 4. Firewall rules
$rules = Get-NetFirewallRule -DisplayName "Biometric Gateway Service*" -ErrorAction SilentlyContinue
if ($rules) {
  $rules | ForEach-Object { Write-Host "Firewall Rule   : $($_.DisplayName) (Enabled=$($_.Enabled), Action=$($_.Action))" }
} else {
  Write-Host "Firewall Rule   : None found" -ForegroundColor Yellow
}

# 5. Disk space
$driveLetter = (Split-Path $ProgramDataDir -Qualifier).TrimEnd(':')
$drive = Get-PSDrive -Name $driveLetter -ErrorAction SilentlyContinue
if ($drive) {
  $freeGb = [Math]::Round($drive.Free / 1GB, 2)
  Write-Host "Disk Free ($driveLetter`:) : $freeGb GB"
}

# 6. Health endpoint
try {
  $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 4 -ErrorAction Stop
  Write-Host "HTTP /health    : $($health.status) (db=$($health.database.status), worker=$($health.worker.running), delivery=$($health.deliveryWorker.running))" -ForegroundColor Green
} catch {
  Write-Host "HTTP /health    : UNREACHABLE ($($_.Exception.Message))" -ForegroundColor Red
}

# 7. Recent logs tail
$logFile = Join-Path $ProgramDataDir "logs\gateway.log"
if (Test-Path $logFile) {
  Write-Host ""
  Write-Host "Last 10 log entries ($logFile):" -ForegroundColor Cyan
  Get-Content -Path $logFile -Tail 10
}
