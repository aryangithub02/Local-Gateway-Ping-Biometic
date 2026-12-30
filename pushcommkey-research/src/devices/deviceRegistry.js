'use strict';

/**
 * Central registry mapping communication protocols (e.g. "adms", "tcp")
 * to their respective device adapters.
 */
class DeviceAdapterRegistry {
  constructor(adapters = []) {
    this.adapters = new Map();
    for (const adapter of adapters) {
      this.register(adapter);
    }
  }

  register(adapter) {
    if (!adapter || typeof adapter.protocol !== 'string' || adapter.protocol.trim() === '') {
      throw new Error('Device adapter must define a non-empty protocol string.');
    }
    if (typeof adapter.getProtocolCapabilities !== 'function') {
      throw new Error(
        `Device adapter "${adapter.protocol}" must implement getProtocolCapabilities().`
      );
    }
    const key = adapter.protocol.trim().toLowerCase();
    this.adapters.set(key, adapter);
    return this;
  }

  hasAdapter(protocol) {
    if (!protocol || typeof protocol !== 'string') {
      return false;
    }
    return this.adapters.has(protocol.trim().toLowerCase());
  }

  getAdapter(protocol) {
    if (!protocol || typeof protocol !== 'string') {
      throw new Error('Protocol identifier must be a non-empty string.');
    }
    const key = protocol.trim().toLowerCase();
    const adapter = this.adapters.get(key);
    if (!adapter) {
      throw new Error(`Unsupported device protocol adapter: "${protocol}".`);
    }
    return adapter;
  }

  listAdapters() {
    return Array.from(this.adapters.values()).map((adapter) => adapter.getProtocolCapabilities());
  }
}

module.exports = {
  DeviceAdapterRegistry,
};
