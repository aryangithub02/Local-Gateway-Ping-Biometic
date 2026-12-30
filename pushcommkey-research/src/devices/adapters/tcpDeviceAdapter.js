'use strict';

const crypto = require('crypto');
const { BaseDeviceAdapter } = require('../deviceAdapter');
const {
  DEVICE_PROTOCOLS,
  DEVICE_CAPABILITIES,
  validateDeviceConfiguration,
} = require('../schemas/deviceConfiguration');

const DEFAULT_TCP_TIMEOUT_MS = 5000;

/**
 * Pluggable TCP/IP communication adapter interface & lifecycle manager.
 *
 * IMPORTANT:
 * - Physical TCP/IP protocol details (port, framing, Comm Key handshake) for target eSSL
 *   models (WL20 WiFi, K30 Pro) have NOT yet been verified.
 * - This module intentionally does NOT assume port 4370 and does NOT fabricate an unverified
 *   socket protocol or open arbitrary outbound connections.
 * - A verified protocol transport can be injected via `connector` without altering the
 *   device manager or registration layer.
 */
class TcpDeviceAdapter extends BaseDeviceAdapter {
  constructor(options = {}) {
    super({
      protocol: DEVICE_PROTOCOLS.TCP,
      verificationStatus: options.verificationStatus || 'UNKNOWN',
      capabilities: [DEVICE_CAPABILITIES.TCP_PULL],
    });
    this.defaultTimeoutMs =
      Number.isInteger(options.defaultTimeoutMs) && options.defaultTimeoutMs > 0
        ? options.defaultTimeoutMs
        : DEFAULT_TCP_TIMEOUT_MS;
    this.connector = typeof options.connector === 'function' ? options.connector : null;
    this.logEvents = options.logEvents !== false;
    this.onLog = typeof options.onLog === 'function' ? options.onLog : null;
    this.sessions = new Map();
  }

  emitLog(entry) {
    // Strictly omit any credential values or secret references from diagnostic logs.
    const structured = {
      timestamp: new Date().toISOString(),
      protocol: this.protocol,
      stage: entry.stage || 'session',
      deviceId: entry.deviceId ?? null,
      sessionId: entry.sessionId ?? null,
      outcome: entry.outcome ?? null,
      detail: entry.detail ? String(entry.detail).split(/\r?\n/)[0].slice(0, 256) : null,
    };

    try {
      if (this.onLog) {
        this.onLog(structured);
      }
      if (this.logEvents) {
        console.log(`[TCP_ADAPTER] ${JSON.stringify(structured)}`);
      }
    } catch {
      // Never allow logging failures to crash session lifecycle.
    }
  }

  identifyDevice(deviceConfig) {
    const validated = validateDeviceConfiguration({
      ...deviceConfig,
      protocol: DEVICE_PROTOCOLS.TCP,
    });
    return {
      deviceId: validated.deviceId,
      deviceSerial: validated.serialNumber,
      host: validated.networkConfig.host,
      port: validated.networkConfig.port,
      source: 'configuration',
    };
  }

  validateDeviceRequest(deviceConfig) {
    try {
      const validated = validateDeviceConfiguration({
        ...deviceConfig,
        protocol: DEVICE_PROTOCOLS.TCP,
      });
      return {
        allowed: true,
        validated,
        deviceSerial: validated.serialNumber,
      };
    } catch (error) {
      return {
        allowed: false,
        code: 'INVALID_TCP_CONFIG',
        message: error.message,
      };
    }
  }

  extractDeviceMetadata(deviceConfig) {
    const validated = validateDeviceConfiguration({
      ...deviceConfig,
      protocol: DEVICE_PROTOCOLS.TCP,
    });
    return {
      protocol: this.protocol,
      deviceId: validated.deviceId,
      deviceSerial: validated.serialNumber,
      host: validated.networkConfig.host,
      port: validated.networkConfig.port,
      connectionTimeoutMs: validated.networkConfig.connectionTimeoutMs || this.defaultTimeoutMs,
      hasAuthConfigRef: Boolean(validated.authConfigRef),
    };
  }

  /**
   * Open a managed TCP session for a validated device configuration using the configured connector.
   * Applies connection timeout and handles errors safely without leaking secrets.
   */
  async connect(deviceConfig) {
    const validation = this.validateDeviceRequest(deviceConfig);
    if (!validation.allowed) {
      throw new Error(validation.message);
    }

    const validated = validation.validated;
    if (!this.connector) {
      const err = new Error(
        'NOT_IMPLEMENTED: No verified TCP/IP protocol connector is configured for this device model.'
      );
      err.code = 'TCP_CONNECTOR_UNCONFIGURED';
      throw err;
    }

    const timeoutMs = validated.networkConfig.connectionTimeoutMs || this.defaultTimeoutMs;
    const sessionId = `tcp-${crypto.randomUUID().slice(0, 8)}`;

    let timeoutHandle;
    try {
      const connectPromise = Promise.resolve(
        this.connector({
          deviceId: validated.deviceId,
          serialNumber: validated.serialNumber,
          host: validated.networkConfig.host,
          port: validated.networkConfig.port,
          timeoutMs,
          authConfigRef: validated.authConfigRef,
        })
      );

      const timeoutPromise = new Promise((_resolve, reject) => {
        timeoutHandle = setTimeout(() => {
          const timeoutError = new Error(
            `TCP connection to device "${validated.deviceId}" timed out after ${timeoutMs}ms.`
          );
          timeoutError.code = 'TCP_TIMEOUT';
          reject(timeoutError);
        }, timeoutMs);
      });

      const handle = await Promise.race([connectPromise, timeoutPromise]);

      const session = {
        sessionId,
        deviceId: validated.deviceId,
        serialNumber: validated.serialNumber,
        connectedAt: new Date().toISOString(),
        handle: handle || null,
      };
      this.sessions.set(sessionId, session);

      this.emitLog({
        stage: 'connect',
        deviceId: validated.deviceId,
        sessionId,
        outcome: 'connected',
      });

      return {
        sessionId: session.sessionId,
        deviceId: session.deviceId,
        connectedAt: session.connectedAt,
      };
    } catch (error) {
      this.emitLog({
        stage: 'connect',
        deviceId: validated.deviceId,
        sessionId,
        outcome: 'failed',
        detail: error.code || error.message,
      });
      throw error;
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  async disconnect(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return { disconnected: false, reason: 'SESSION_NOT_FOUND' };
    }

    this.sessions.delete(sessionId);
    try {
      if (session.handle && typeof session.handle.close === 'function') {
        await session.handle.close();
      } else if (session.handle && typeof session.handle.destroy === 'function') {
        session.handle.destroy();
      }
      this.emitLog({
        stage: 'disconnect',
        deviceId: session.deviceId,
        sessionId,
        outcome: 'disconnected',
      });
      return { disconnected: true };
    } catch (error) {
      this.emitLog({
        stage: 'disconnect',
        deviceId: session.deviceId,
        sessionId,
        outcome: 'error',
        detail: error.message,
      });
      return { disconnected: true, warning: 'Close raised an error during teardown.' };
    }
  }

  async disconnectAll() {
    const ids = Array.from(this.sessions.keys());
    await Promise.allSettled(ids.map((id) => this.disconnect(id)));
  }

  getActiveSessions() {
    return Array.from(this.sessions.values()).map((session) => ({
      sessionId: session.sessionId,
      deviceId: session.deviceId,
      serialNumber: session.serialNumber,
      connectedAt: session.connectedAt,
    }));
  }
}

module.exports = {
  TcpDeviceAdapter,
};
