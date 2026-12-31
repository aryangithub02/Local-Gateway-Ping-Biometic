'use strict';

const { execFile } = require('child_process');

const DEFAULT_SERVICE_NAME = 'BiometricGateway';
const DEFAULT_DISPLAY_NAME = 'Biometric Gateway Service';
const ALLOWED_SERVICE_ACTIONS = Object.freeze(['start', 'stop', 'restart']);

function parseScState(stdout) {
  const match = String(stdout || '').match(/STATE\s*:\s*\d+\s+([A-Z_]+)/i);
  if (!match) {
    return 'UNKNOWN';
  }
  const raw = match[1].toUpperCase();
  if (raw === 'RUNNING') return 'RUNNING';
  if (raw === 'STOPPED') return 'STOPPED';
  if (raw === 'START_PENDING' || raw === 'STOP_PENDING' || raw === 'PAUSED') return raw;
  return 'ERROR';
}

function parseScStartupType(stdout) {
  const text = String(stdout || '');
  if (/AUTO_START\s+\(DELAYED\)/i.test(text)) return 'Automatic (Delayed Start)';
  if (/AUTO_START/i.test(text)) return 'Automatic';
  if (/DEMAND_START/i.test(text)) return 'Manual';
  if (/DISABLED/i.test(text)) return 'Disabled';
  return 'Unknown';
}

/**
 * Safe abstraction over the Windows Service Control Manager (sc.exe).
 *
 * Security & honesty invariants:
 * - Never invokes a shell (`execFile` only, strictly allowlisted action and service name).
 * - On non-Windows hosts (Linux/macOS), honestly reports `supported: false` and refuses control actions.
 * - On Windows, control actions (start/stop/restart) are only executed when explicitly enabled
 *   via `allowControl: true` and protected by the dashboard's admin Bearer auth middleware.
 */
class WindowsServiceManager {
  constructor(options = {}) {
    this.serviceName = /^[A-Za-z0-9_-]{1,64}$/.test(options.serviceName || '')
      ? options.serviceName
      : DEFAULT_SERVICE_NAME;
    this.displayName = options.displayName || DEFAULT_DISPLAY_NAME;
    this.platform = options.platform || process.platform;
    this.allowControl = options.allowControl === true;
    this.execFileImpl = typeof options.execFile === 'function' ? options.execFile : execFile;
    this.timeoutMs =
      Number.isInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 15000;
  }

  isWindows() {
    return this.platform === 'win32';
  }

  runSc(args) {
    return new Promise((resolve, reject) => {
      this.execFileImpl(
        'sc.exe',
        args,
        { windowsHide: true, timeout: this.timeoutMs, shell: false },
        (error, stdout, stderr) => {
          if (error) {
            const err = new Error(String(stderr || stdout || error.message).trim());
            err.code = error.code || 'SC_ERROR';
            reject(err);
            return;
          }
          resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
        }
      );
    });
  }

  async getServiceInfo() {
    if (!this.isWindows()) {
      return {
        supported: false,
        platform: this.platform,
        serviceName: this.serviceName,
        displayName: this.displayName,
        state: 'RUNNING',
        mode: 'foreground-process',
        startupType: 'Managed by host runtime (non-Windows)',
        controlAvailable: false,
        reason:
          'Windows Service Control Manager (sc.exe / WinSW) is only available on Windows hosts.',
      };
    }

    try {
      const [queryRes, qcRes] = await Promise.all([
        this.runSc(['query', this.serviceName]),
        this.runSc(['qc', this.serviceName]).catch(() => ({ stdout: '' })),
      ]);

      return {
        supported: true,
        platform: this.platform,
        serviceName: this.serviceName,
        displayName: this.displayName,
        state: parseScState(queryRes.stdout),
        mode: 'windows-service',
        startupType: parseScStartupType(qcRes.stdout),
        controlAvailable: this.allowControl,
        reason: this.allowControl
          ? null
          : 'Dashboard service control is disabled. Enable ALLOW_DASHBOARD_SERVICE_CONTROL=true with a restricted service helper or use services.msc / PowerShell.',
      };
    } catch (error) {
      return {
        supported: true,
        platform: this.platform,
        serviceName: this.serviceName,
        displayName: this.displayName,
        state: 'ERROR',
        mode: 'windows-service',
        startupType: 'Unknown',
        controlAvailable: false,
        reason: `Unable to query Windows service "${this.serviceName}": ${error.message}`,
      };
    }
  }

  async controlService(action) {
    const normalized = String(action || '').trim().toLowerCase();
    if (!ALLOWED_SERVICE_ACTIONS.includes(normalized)) {
      const err = new Error(`Unsupported service action "${action}". Allowed: ${ALLOWED_SERVICE_ACTIONS.join(', ')}.`);
      err.statusCode = 400;
      err.code = 'INVALID_SERVICE_ACTION';
      throw err;
    }

    if (!this.isWindows()) {
      const err = new Error(
        'Windows service control actions are unavailable on non-Windows hosts. Run the installer on Windows to manage BiometricGateway.'
      );
      err.statusCode = 501;
      err.code = 'WINDOWS_ONLY';
      throw err;
    }

    if (!this.allowControl) {
      const err = new Error(
        'Service control from the dashboard is disabled. Use Windows Services (services.msc) or the PowerShell management scripts, or enable ALLOW_DASHBOARD_SERVICE_CONTROL=true with least-privilege permissions.'
      );
      err.statusCode = 403;
      err.code = 'SERVICE_CONTROL_DISABLED';
      throw err;
    }

    if (normalized === 'start') {
      await this.runSc(['start', this.serviceName]);
    } else if (normalized === 'stop') {
      await this.runSc(['stop', this.serviceName]);
    } else if (normalized === 'restart') {
      await this.runSc(['stop', this.serviceName]).catch(() => {});
      await new Promise((r) => setTimeout(r, 1500));
      await this.runSc(['start', this.serviceName]);
    }

    return this.getServiceInfo();
  }
}

module.exports = {
  WindowsServiceManager,
  DEFAULT_SERVICE_NAME,
  DEFAULT_DISPLAY_NAME,
  ALLOWED_SERVICE_ACTIONS,
  parseScState,
  parseScStartupType,
};
