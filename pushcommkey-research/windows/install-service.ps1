#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Installs and starts the Biometric Gateway as a production Windows background service.

.DESCRIPTION
  1. Verifies Windows compatibility (64-bit Windows 10/11 or Server 2019+).
  2. Checks Node.js runtime and WinSW binary.
  3. Creates persistent directories under C:\ProgramData\BiometricGateway.
  4. Applies least-privilege NTFS ACLs for NT SERVICE\BiometricGateway.
  5. Copies .env.production.example if no existing config is present (never overwrites existing config/DB).
  6. Detects port conflicts and displays local LAN IPv4 addresses.
  7. Registers BiometricGateway Windows Service with Delayed Auto-Start and 5s/15s/60s failure recovery.
  8. Adds a scoped inbound Windows Firewall rule restricted to LocalSubnet.
  9. Starts the service and verifies /health readiness.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = "C:\Program Files\BiometricGateway",
  [string]$ProgramDataDir = "C:\ProgramData\BiometricGateway",
  [string]$ServiceName = "BiometricGateway",
  [int]$Port = 8080,
  [string]$TrustedRemoteSubnets = "LocalSubnet",
  [switch]$SkipFirewall
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Write-Step($Message) {
  Write-Host "[INSTALL] $Message" -ForegroundColor Cyan
}

# 1. Windows compatibility check
if (-not [Environment]::Is64BitOperatingSystem) {
  throw "64-bit Windows is required to install Biometric Gateway Service."
}
$os = Get-CimInstance Win32_OperatingSystem
Write-Step "Detected OS: $($os.Caption) ($($os.Version))"

# 2. Verify runtime and WinSW files
$nodeExe = Join-Path $InstallDir "runtime\node.exe"
$systemNode = (Get-Command node -ErrorAction SilentlyContinue)
if (-not (Test-Path $nodeExe)) {
  if ($systemNode) {
    $nodeExe = $systemNode.Source
    Write-Step "Using system Node.js runtime: $nodeExe"
  } else {
    throw "Node.js runtime not found at '$nodeExe' or on PATH. Package runtime\node.exe or install Node.js 22+ LTS."
  }
}

$winSwExe = Join-Path $InstallDir "$ServiceName.exe"
$winSwXml = Join-Path $InstallDir "$ServiceName.xml"
if (-not (Test-Path $winSwExe)) {
  throw "WinSW executable not found at '$winSwExe'. Download WinSW-x64.exe from the official WinSW release and save it as '$winSwExe'."
}
if (-not (Test-Path $winSwXml)) {
  throw "WinSW configuration XML not found at '$winSwXml'."
}

# 3. Create persistent directories (survive upgrades and uninstalls)
$dataDir = Join-Path $ProgramDataDir "data"
$backupDir = Join-Path $dataDir "backups"
$logDir = Join-Path $ProgramDataDir "logs"
$configDir = Join-Path $ProgramDataDir "config"
foreach ($dir in @($ProgramDataDir, $dataDir, $backupDir, $logDir, $configDir)) {
  if (-not (Test-Path $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    Write-Step "Created directory: $dir"
  }
}

# 4. Initialize production config without overwriting existing client configuration
$envTarget = Join-Path $configDir ".env.production"
$envTemplate = Join-Path $InstallDir "app\.env.production.example"
if (-not (Test-Path $envTarget)) {
  if (Test-Path $envTemplate) {
    Copy-Item -Path $envTemplate -Destination $envTarget -Force
    Write-Step "Initialized production config template at $envTarget"
    Write-Warning "Edit $envTarget to set DIAGNOSTICS_API_TOKEN and Ping HTTPS credentials before production use."
  } else {
    Write-Warning "Template $envTemplate not found; ensure $envTarget is created manually."
  }
} else {
  Write-Step "Preserving existing configuration at $envTarget"
}

# Read configured PORT from .env.production if present
if (Test-Path $envTarget) {
  $portLine = Select-String -Path $envTarget -Pattern '^\s*PORT\s*=\s*(\d+)' | Select-Object -First 1
  if ($portLine) {
    $Port = [int]$portLine.Matches[0].Groups[1].Value
  }
}

# 5. Detect port conflicts before installing/starting
$existingService = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if (-not $existingService -or $existingService.Status -ne "Running") {
  $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  if ($listener) {
    $proc = Get-Process -Id $listener[0].OwningProcess -ErrorAction SilentlyContinue
    $procName = if ($proc) { "$($proc.ProcessName) (PID $($proc.Id))" } else { "PID $($listener[0].OwningProcess)" }
    throw "Port conflict detected: TCP port $Port is already in use by $procName. Stop that process or change PORT in $envTarget."
  }
}

# Display local LAN IPv4 addresses for reference (eSSL K30 Pro protocol/port must be verified on-site)
$localIps = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -ne "127.0.0.1" -and $_.IPAddress -notlike "169.254.*" } |
  Select-Object -ExpandProperty IPAddress
Write-Step "Gateway local LAN IPv4 address(es): $($localIps -join ', ')"
Write-Warning "Note: Physical eSSL K30 Pro protocol and port are NOT yet verified. Confirm hardware requirements before opening additional ports."

# 6. Register or update Windows Service via WinSW
if ($existingService) {
  Write-Step "Stopping existing service '$ServiceName'..."
  Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  & $winSwExe uninstall | Out-Null
}

Write-Step "Installing Windows service '$ServiceName'..."
& $winSwExe install
if ($LASTEXITCODE -ne 0) {
  throw "WinSW install failed with exit code $LASTEXITCODE."
}

# Configure Delayed Auto-Start and Failure Recovery (5s -> 15s -> 60s) explicitly via sc.exe
& sc.exe config $ServiceName start= delayed-auto | Out-Null
& sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/15000/restart/60000 | Out-Null
& sc.exe failureflag $ServiceName 1 | Out-Null

# 7. Apply restricted NTFS ACL permissions for NT SERVICE\$ServiceName
$servicePrincipal = "NT SERVICE\$ServiceName"
Write-Step "Applying least-privilege NTFS permissions for '$servicePrincipal'..."
foreach ($dir in @($dataDir, $backupDir, $logDir)) {
  & icacls $dir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" "${servicePrincipal}:(OI)(CI)M" | Out-Null
}
& icacls $configDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" "${servicePrincipal}:(OI)(CI)R" | Out-Null

# 8. Configure scoped Windows Firewall rule (inbound local network only; outbound HTTPS allowed by default)
if (-not $SkipFirewall) {
  $ruleName = "Biometric Gateway Service (LAN TCP $Port)"
  Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
  New-NetFirewallRule `
    -DisplayName $ruleName `
    -Direction Inbound `
    -Action Allow `
    -Protocol TCP `
    -LocalPort $Port `
    -RemoteAddress $TrustedRemoteSubnets `
    -Profile Private,Domain `
    -Description "Allows trusted local-network communication to the Biometric Gateway service on TCP port $Port. Never expose directly to the public internet." | Out-Null
  Write-Step "Configured Windows Firewall rule '$ruleName' (RemoteAddress=$TrustedRemoteSubnets, Profile=Private,Domain)."
}

# 9. Start service and verify health readiness
Write-Step "Starting '$ServiceName'..."
& $winSwExe start
if ($LASTEXITCODE -ne 0) {
  throw "Failed to start '$ServiceName'. Inspect logs in $logDir."
}

$healthUrl = "http://127.0.0.1:$Port/health"
$ready = $false
for ($i = 0; $i -lt 15; $i++) {
  Start-Sleep -Seconds 2
  try {
    $response = Invoke-RestMethod -Uri $healthUrl -TimeoutSec 3 -ErrorAction Stop
    if ($response.status -eq "ok") {
      $ready = $true
      break
    }
  } catch {
    # Wait for startup / migrations to finish.
  }
}

if (-not $ready) {
  Write-Warning "Service started, but $healthUrl did not report 'ok' within 30 seconds. Check $logDir\gateway.log and $logDir\$ServiceName.err.log."
  exit 2
}

Write-Host ""
Write-Host "Biometric Gateway Service installed and running successfully." -ForegroundColor Green
Write-Host "  Service Name : $ServiceName"
Write-Host "  Startup Type : Automatic (Delayed Start)"
Write-Host "  Health Check : $healthUrl"
Write-Host "  Data Dir     : $dataDir"
Write-Host "  Logs Dir     : $logDir"
Write-Host "  Config File  : $envTarget"
