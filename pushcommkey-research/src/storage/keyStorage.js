'use strict';

/**
 * Storage contract for PushCommKey records.
 * Future database or secret-manager adapters (e.g. KMS, Vault, Postgres, SQLite)
 * can implement these methods without changing keyManagementService.js.
 */
class BaseKeyStorage {
  async save(_record) {
    throw new Error('BaseKeyStorage.save() must be implemented by a concrete adapter.');
  }

  async findById(_keyId) {
    throw new Error('BaseKeyStorage.findById() must be implemented by a concrete adapter.');
  }

  async findByDeviceId(_deviceId) {
    throw new Error('BaseKeyStorage.findByDeviceId() must be implemented by a concrete adapter.');
  }

  async update(_keyId, _patch) {
    throw new Error('BaseKeyStorage.update() must be implemented by a concrete adapter.');
  }

  async listAll() {
    throw new Error('BaseKeyStorage.listAll() must be implemented by a concrete adapter.');
  }
}

function cloneRecord(record) {
  if (!record) {
    return null;
  }
  return { ...record };
}

/**
 * Local development & testing key storage adapter.
 *
 * LIMITATIONS (NOT PRODUCTION-READY):
 * - Volatile: all keys and status changes are lost when the process restarts.
 * - Single-process only: cannot share state across clustered instances or containers.
 * - No persistence, encryption at rest, or audit durability.
 *
 * Replace this adapter with a persistent, access-controlled secret store before production use.
 */
class InMemoryKeyStorage extends BaseKeyStorage {
  constructor() {
    super();
    this.recordsById = new Map();
    this.idsByDevice = new Map();
  }

  async save(record) {
    if (!record || !record.keyId || !record.deviceId) {
      throw new Error('Key record must include keyId and deviceId.');
    }

    const stored = cloneRecord(record);
    this.recordsById.set(stored.keyId, stored);

    if (!this.idsByDevice.has(stored.deviceId)) {
      this.idsByDevice.set(stored.deviceId, []);
    }
    const deviceIds = this.idsByDevice.get(stored.deviceId);
    if (!deviceIds.includes(stored.keyId)) {
      deviceIds.push(stored.keyId);
    }

    return cloneRecord(stored);
  }

  async findById(keyId) {
    return cloneRecord(this.recordsById.get(keyId) || null);
  }

  async findByDeviceId(deviceId) {
    const keyIds = this.idsByDevice.get(deviceId);
    if (!keyIds || keyIds.length === 0) {
      return [];
    }

    const results = [];
    for (const keyId of keyIds) {
      const record = this.recordsById.get(keyId);
      if (record) {
        results.push(cloneRecord(record));
      }
    }
    return results;
  }

  async update(keyId, patch) {
    const existing = this.recordsById.get(keyId);
    if (!existing) {
      return null;
    }

    const updated = {
      ...existing,
      ...patch,
      keyId: existing.keyId,
      deviceId: existing.deviceId,
    };
    this.recordsById.set(keyId, updated);
    return cloneRecord(updated);
  }

  async listAll() {
    return Array.from(this.recordsById.values(), cloneRecord);
  }
}

function createKeyStorage(storageConfig = {}, options = {}) {
  const driver = (storageConfig.driver || 'memory').trim().toLowerCase();
  if (driver === 'memory') {
    return new InMemoryKeyStorage();
  }

  if (driver === 'sqlite') {
    const { SqliteKeyStorage } = require('./sqliteKeyStorage');
    return new SqliteKeyStorage(options.connection);
  }

  throw new Error(`Unsupported key storage driver "${driver}".`);
}

module.exports = {
  BaseKeyStorage,
  InMemoryKeyStorage,
  createKeyStorage,
};
