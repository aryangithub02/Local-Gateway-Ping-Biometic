# Client Installation Guide — Biometric Gateway Service

This guide is for installing the **Biometric Gateway Service** on a client office PC. Once installed, the service runs invisibly in the background whenever the PC is powered on—no terminal, command prompt, VS Code, or browser needs to stay open.

## Prerequisites

- 64-bit Windows 10, Windows 11, or Windows Server 2019+
- Administrator account (for initial installation only)
- Local network (LAN/Wi-Fi) connected to the same trusted subnet as the biometric terminal
- Outbound HTTPS access to Ping (only needed for cloud sync; local recording continues offline)

## Installation Steps

1. Run **`BiometricGateway-Setup-1.0.0-x64.exe`** as Administrator.
2. Accept the default installation directory (`C:\Program Files\BiometricGateway`).
3. Wait for the installer to complete. It automatically:
   - Creates persistent data/log/config directories under `C:\ProgramData\BiometricGateway\`.
   - Sets restricted permissions for the dedicated `NT SERVICE\BiometricGateway` service account.
   - Checks for TCP port conflicts on port `8080`.
   - Registers the **Biometric Gateway Service** with **Automatic (Delayed Start)** and automatic crash recovery.
   - Creates an inbound Windows Firewall rule restricted to **LocalSubnet** on Private/Domain networks.
   - Starts the service and verifies `/health`.
4. Open `C:\ProgramData\BiometricGateway\config\.env.production` in Notepad (as Administrator) and set:
   - `DIAGNOSTICS_API_TOKEN` — a strong random token required for dashboard access.
   - `PING_API_ENABLED=true`, `PING_WORKER_ENABLED=true`, `PING_API_BASE_URL=https://...`, and `PING_API_TOKEN=...` once your Ping production HTTPS endpoint is ready.
5. Restart **Biometric Gateway Service** in Windows **Services** (`services.msc`).

## Finding the Gateway Local IP Address

Run the included diagnostic script:

```powershell
powershell -ExecutionPolicy Bypass -File "C:\Program Files\BiometricGateway\scripts\diagnostics.ps1"
```

Note the **Local LAN IPs** printed in the output. Do **not** enable router port forwarding or expose port `8080` to the public internet.

> **Hardware Note:** The eSSL K30 Pro's physical communication protocol and port have not yet been verified. Confirm the terminal's supported push/network settings with your technician before configuring the terminal.

## Confirming Autonomous Operation

- Close all browser windows and sign out of Windows.
- Restart the PC and wait ~2 minutes for Delayed Auto-Start.
- Run `diagnostics.ps1` or open `services.msc` and verify **Biometric Gateway Service** shows **Running**.

## Uninstalling

Use Windows **Settings → Apps → Installed apps → Biometric Gateway Service → Uninstall**. Your attendance database in `C:\ProgramData\BiometricGateway\data\` is **preserved automatically** unless you manually pass `-DeleteData` to `uninstall-service.ps1`.
