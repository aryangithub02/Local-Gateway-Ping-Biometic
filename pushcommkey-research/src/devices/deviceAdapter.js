'use strict';

/**
 * Common abstract interface for biometric device protocol adapters.
 *
 * Adapters declare explicit capabilities rather than assuming every model supports
 * identical transport protocols. Unsupported methods return or throw NOT_SUPPORTED errors
 * instead of inventing unverified protocol behavior.
 */
class BaseDeviceAdapter {
  constructor(options = {}) {
    const protocol = options.protocol ? String(options.protocol).trim().toLowerCase() : '';
    if (!protocol) {
      throw new Error('Device adapter requires a non-empty protocol identifier.');
    }

    this.protocol = protocol;
    this.verificationStatus = options.verificationStatus || 'UNKNOWN';
    this.capabilities = Object.freeze(
      Array.isArray(options.capabilities) ? Array.from(new Set(options.capabilities)) : []
    );
  }

  getProtocolCapabilities() {
    return {
      protocol: this.protocol,
      verificationStatus: this.verificationStatus,
      capabilities: this.capabilities.slice(),
    };
  }

  hasCapability(capability) {
    return this.capabilities.includes(capability);
  }

  // eslint-disable-next-line no-unused-vars
  identifyDevice(_context) {
    throw new Error(`NOT_SUPPORTED: Adapter "${this.protocol}" does not implement identifyDevice().`);
  }

  // eslint-disable-next-line no-unused-vars
  validateDeviceRequest(_context) {
    throw new Error(
      `NOT_SUPPORTED: Adapter "${this.protocol}" does not implement validateDeviceRequest().`
    );
  }

  // eslint-disable-next-line no-unused-vars
  extractDeviceMetadata(_context) {
    throw new Error(
      `NOT_SUPPORTED: Adapter "${this.protocol}" does not implement extractDeviceMetadata().`
    );
  }

  // eslint-disable-next-line no-unused-vars
  parseDevicePayload(_event) {
    throw new Error(
      `NOT_SUPPORTED: Adapter "${this.protocol}" does not implement parseDevicePayload().`
    );
  }

  // eslint-disable-next-line no-unused-vars
  normalizeAttendanceRecords(_parsed, _context) {
    throw new Error(
      `NOT_SUPPORTED: Adapter "${this.protocol}" does not implement normalizeAttendanceRecords().`
    );
  }
}

module.exports = {
  BaseDeviceAdapter,
};
