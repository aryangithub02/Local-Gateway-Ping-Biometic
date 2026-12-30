'use strict';

const { BaseKeyStorage } = require('./keyStorage');

function mapRowToRecord(row) {
  if (!row) {
    return null;
  }

  return {
    keyId: row.key_id,
    deviceId: row.device_id,
    status: row.status,
    version: row.version,
    hashAlgorithm: row.hash_algorithm,
    keySalt: row.key_salt,
    keyHash: row.key_hash,
    createdAt: row.created_at,
    rotatedAt: row.rotated_at,
    revokedAt: row.revoked_at,
    previousKeyId: row.previous_key_id,
  };
}

/**
 * Persistent SQLite-backed PushCommKey storage implementing BaseKeyStorage.
 * Stores salted scrypt hashes and lifecycle metadata only — never plaintext keys.
 * Uses parameterized queries and atomic transactions for device registration + key writes.
 */
class SqliteKeyStorage extends BaseKeyStorage {
  constructor(connection) {
    super();
    if (!connection || typeof connection.runInTransaction !== 'function') {
      throw new Error('SqliteKeyStorage requires a valid DatabaseConnection instance.');
    }
    this.connection = connection;
  }

  async save(record) {
    if (!record || !record.keyId || !record.deviceId) {
      throw new Error('Key record must include keyId and deviceId.');
    }

    const nowIso = record.createdAt || new Date().toISOString();

    this.connection.runInTransaction((db) => {
      db.prepare(
        `INSERT INTO devices (device_id, created_at, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET updated_at = excluded.updated_at`
      ).run(record.deviceId, nowIso, nowIso);

      db.prepare(
        `INSERT INTO push_comm_keys (
          key_id,
          device_id,
          status,
          version,
          hash_algorithm,
          key_salt,
          key_hash,
          created_at,
          rotated_at,
          revoked_at,
          previous_key_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        record.keyId,
        record.deviceId,
        record.status,
        record.version,
        record.hashAlgorithm,
        record.keySalt,
        record.keyHash,
        record.createdAt,
        record.rotatedAt || null,
        record.revokedAt || null,
        record.previousKeyId || null
      );
    });

    return this.findById(record.keyId);
  }

  async findById(keyId) {
    const db = this.connection.getInstance();
    const row = db
      .prepare('SELECT * FROM push_comm_keys WHERE key_id = ?')
      .get(keyId);
    return mapRowToRecord(row);
  }

  async findByDeviceId(deviceId) {
    const db = this.connection.getInstance();
    const rows = db
      .prepare('SELECT * FROM push_comm_keys WHERE device_id = ? ORDER BY version ASC')
      .all(deviceId);
    return rows.map(mapRowToRecord);
  }

  async update(keyId, patch) {
    const existing = await this.findById(keyId);
    if (!existing) {
      return null;
    }

    const merged = {
      status: patch.status !== undefined ? patch.status : existing.status,
      rotatedAt: patch.rotatedAt !== undefined ? patch.rotatedAt : existing.rotatedAt,
      revokedAt: patch.revokedAt !== undefined ? patch.revokedAt : existing.revokedAt,
      hashAlgorithm:
        patch.hashAlgorithm !== undefined ? patch.hashAlgorithm : existing.hashAlgorithm,
      keySalt: patch.keySalt !== undefined ? patch.keySalt : existing.keySalt,
      keyHash: patch.keyHash !== undefined ? patch.keyHash : existing.keyHash,
      previousKeyId:
        patch.previousKeyId !== undefined ? patch.previousKeyId : existing.previousKeyId,
    };

    const db = this.connection.getInstance();
    db.prepare(
      `UPDATE push_comm_keys
       SET status = ?,
           rotated_at = ?,
           revoked_at = ?,
           hash_algorithm = ?,
           key_salt = ?,
           key_hash = ?,
           previous_key_id = ?
       WHERE key_id = ?`
    ).run(
      merged.status,
      merged.rotatedAt || null,
      merged.revokedAt || null,
      merged.hashAlgorithm,
      merged.keySalt,
      merged.keyHash,
      merged.previousKeyId || null,
      keyId
    );

    return this.findById(keyId);
  }

  async listAll() {
    const db = this.connection.getInstance();
    const rows = db
      .prepare('SELECT * FROM push_comm_keys ORDER BY device_id ASC, version ASC')
      .all();
    return rows.map(mapRowToRecord);
  }
}

module.exports = {
  SqliteKeyStorage,
};
