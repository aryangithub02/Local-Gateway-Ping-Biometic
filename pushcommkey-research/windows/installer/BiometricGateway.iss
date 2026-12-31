; Inno Setup script for Biometric Gateway Service (Windows 64-bit)
; Compile on Windows with Inno Setup 6+ (ISCC.exe BiometricGateway.iss)
; Prerequisites before compiling:
;   - Place packaged Node.js 22 LTS runtime inside ..\dist-win\runtime\node.exe
;   - Place WinSW-x64.exe renamed to BiometricGateway.exe inside ..\dist-win\
;   - Place gateway application files (src, package.json, node_modules, .env.production.example) inside ..\dist-win\app\

#define MyAppName "Biometric Gateway Service"
#define MyAppVersion "1.0.0"
#define MyAppPublisher "Biometric Gateway"
#define MyServiceName "BiometricGateway"

[Setup]
AppId={{8F9C2E3A-6A1F-4B9E-9A55-1E7C3B2D4F10}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={autopf}\BiometricGateway
DefaultGroupName={#MyAppName}
OutputDir=output
OutputBaseFilename=BiometricGateway-Setup-{#MyAppVersion}-x64
Compression=lzma2
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin
DisableProgramGroupPage=yes
UninstallDisplayName={#MyAppName}

[Files]
; Packaged Node.js runtime, WinSW wrapper, service XML, and gateway application files
Source: "..\dist-win\runtime\*"; DestDir: "{app}\runtime"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\dist-win\BiometricGateway.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\BiometricGateway.xml"; DestDir: "{app}"; DestName: "BiometricGateway.xml"; Flags: ignoreversion
Source: "..\dist-win\app\*"; DestDir: "{app}\app"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\install-service.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "..\uninstall-service.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "..\update-service.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "..\backup-database.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "..\diagnostics.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion

[Run]
; Automatically install, configure ACLs/firewall, start the service, and verify /health
Filename: "powershell.exe"; \
  Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\install-service.ps1"" -InstallDir ""{app}"" -ServiceName ""{#MyServiceName}"""; \
  StatusMsg: "Installing and starting Biometric Gateway Windows Service..."; \
  Flags: runhidden waituntilterminated

[UninstallRun]
; Remove service registration and firewall rule WITHOUT deleting C:\ProgramData\BiometricGateway\data
Filename: "powershell.exe"; \
  Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\uninstall-service.ps1"" -InstallDir ""{app}"" -ServiceName ""{#MyServiceName}"""; \
  RunOnceId: "UninstallBiometricGatewayService"; \
  Flags: runhidden waituntilterminated

[Messages]
FinishedLabel=Biometric Gateway Service has been installed and configured to start automatically with Windows (Delayed Start). Attendance data is stored persistently in C:\ProgramData\BiometricGateway\data.
