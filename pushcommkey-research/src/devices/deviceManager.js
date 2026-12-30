'use strict';

const { DEVICE_PROTOCOLS, DEVICE_STATUSES } = require('./schemas/deviceConfiguration');

/**
 * Coordinates device registration, protocol adapter lookup, ADMS request validation,
 * and sanitized diagnostics without coupling core services to any specific hardware model.
 */
class DeviceManager {
  constructor(options = {}) {
    if (!options.adapterRegistry) {
      throw new Error('DeviceManager requires a DeviceAdapterRegistry instance.');
    }
    if (!options.registrationService) {
      throw new Error('DeviceManager requires a DeviceRegistrationService instance.');
    }

    this.adapterRegistry = options.adapterRegistry;
    this.registrationService = options.registrationService;
    this.parserRegistry = options.parserRegistry || null;
  }

  getAdapterForProtocol(protocol) {
    return this.adapterRegistry.getAdapter(protocol);
  }

  listAdapters() {
    return this.adapterRegistry.listAdapters();
  }

  validateAdmsRequest(req) {
    if (!this.adapterRegistry.hasAdapter(DEVICE_PROTOCOLS.ADMS)) {
      return { allowed: true, registered: false, metadata: null };
    }
    const adapter = this.adapterRegistry.getAdapter(DEVICE_PROTOCOLS.ADMS);
    const validation = adapter.validateDeviceRequest({
      req,
      deviceRegistrationService: this.registrationService,
    });
    const metadata = adapter.extractDeviceMetadata(req);
    return {
      ...validation,
      metadata,
    };
  }

  recordAdmsCommunication(deviceSerial, details = {}) {
    if (!deviceSerial) {
      return null;
    }
    return this.registrationService.recordCommunication(deviceSerial, details);
  }

  /**
   * Connect to a registered, enabled TCP device ONLY (never accepts arbitrary user-supplied IPs).
   */
  async connectTcpDevice(deviceId) {
    const device = this.registrationService.getDeviceById(deviceId);
    if (!device) {
      throw new Error(`Device "${deviceId}" is not registered.`);
    }
    if (device.registrationStatus === DEVICE_STATUSES.DISABLED) {
      throw new Error(`Device "${deviceId}" is disabled.`);
    }
    if (device.protocol !== DEVICE_PROTOCOLS.TCP) {
      throw new Error(
        `Device "${deviceId}" is configured for protocol "${device.protocol}", not "tcp".`
      );
    }

    const adapter = this.adapterRegistry.getAdapter(DEVICE_PROTOCOLS.TCP);
    return adapter.connect(device);
  }

  getDeviceStatus(deviceId) {
    const diagnostics = this.registrationService.getDeviceDiagnostics(deviceId);
    if (!diagnostics) {
      return null;
    }

    const adapterCapabilities = this.adapterRegistry.hasAdapter(diagnostics.protocol)
      ? this.adapterRegistry.getAdapter(diagnostics.protocol).getProtocolCapabilities()
      : {
          protocol: diagnostics.protocol,
          verificationStatus: 'UNKNOWN',
          capabilities: [],
        };

    return {
      ...diagnostics,
      adapter: adapterCapabilities,
    };
  }

  async shutdown() {
    if (this.adapterRegistry.hasAdapter(DEVICE_PROTOCOLS.TCP)) {
      const tcpAdapter = this.adapterRegistry.getAdapter(DEVICE_PROTOCOLS.TCP);
      if (typeof tcpAdapter.disconnectAll === 'function') {
        await tcpAdapter.disconnectAll();
      }
    }
  }
}

module.exports = {
  DeviceManager,
};
