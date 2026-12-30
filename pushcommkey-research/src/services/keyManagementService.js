'use strict';

const crypto = require('crypto');
const { AUTH_ERROR_CODES, AuthenticationError } = require('../utils/authenticationErrors');

const KEY_STATES = Object.freeze({
  ACTIVE: 'ACTIVE',
  ROTATED: 'ROTATED',
  REVOKED: 'REVOKED',
});

const DEFAULT_KEY_BYTES = 32;
const DEFAULT_SALT_BYTES = 16;
const DEFAULT_MAX_CREDENTIAL_LENGTH = 256;
const SCRYPT_KEY_LENGTH = 32;
const SCRYPT_OPTIONS = Object.freeze({ N: 16384, r: 8, p: 1 });
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

function normalizeDeviceId(deviceId) {
  if (typeof deviceId !== 'string') {
    return null;
  }
  const trimmed = deviceId.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isMalformedCredential(credential, maxLength) {
  if (typeof credential !== 'string') {
    return true;
  }
  if (credential.length === 0 || credential.trim().length === 0) {
    return true;
  }
  if (credential.length > maxLength) {
    return true;
  }
  if (CONTROL_CHAR_PATTERN.test(credential)) {
    return true;
  }
  return false;
}

function hashCredential(rawCredential, existingSaltHex) {
  const saltHex = existingSaltHex || crypto.randomBytes(DEFAULT_SALT_BYTES).toString('hex');
  const saltBuffer = Buffer.from(saltHex, 'hex');
  const derivedBuffer = crypto.scryptSync(rawCredential, saltBuffer, SCRYPT_KEY_LENGTH, SCRYPT_OPTIONS);
  return {
    hashAlgorithm: 'scrypt',
    keySalt: saltHex,
    keyHash: derivedBuffer.toString('hex'),
  };
}

function timingSafeCompareHash(rawCredential, record) {
  if (!record || !record.keyHash || !record.keySalt) {
    return false;
  }

  const candidate = hashCredential(rawCredential, record.keySalt);
  const candidateBuf = Buffer.from(candidate.keyHash, 'hex');
  const storedBuf = Buffer.from(record.keyHash, 'hex');

  if (candidateBuf.length !== storedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(candidateBuf, storedBuf);
}

function sanitizeMetadata(record) {
  if (!record) {
    return null;
  }

  return {
    keyId: record.keyId,
    deviceId: record.deviceId,
    status: record.status,
    version: record.version,
    hashAlgorithm: record.hashAlgorithm,
    createdAt: record.createdAt,
    rotatedAt: record.rotatedAt,
    revokedAt: record.revokedAt,
    previousKeyId: record.previousKeyId,
  };
}

/**
 * Protocol-independent PushCommKey lifecycle service.
 * Stores salted scrypt hashes only — never plaintext credentials.
 * Note: This manages Device-to-Gateway credentials only, strictly separate
 * from any future Gateway-to-Ping API credentials.
 */
class KeyManagementService {
  constructor(storage, options = {}) {
    if (!storage || typeof storage.save !== 'function' || typeof storage.findByDeviceId !== 'function') {
      throw new Error('KeyManagementService requires a valid storage adapter.');
    }

    this.storage = storage;
    this.keyByteLength = Number.isInteger(options.keyByteLength) && options.keyByteLength >= 16
      ? options.keyByteLength
      : DEFAULT_KEY_BYTES;
    this.maxCredentialLength =
      Number.isInteger(options.maxCredentialLength) && options.maxCredentialLength >= 16
        ? options.maxCredentialLength
        : DEFAULT_MAX_CREDENTIAL_LENGTH;
  }

  generateKey() {
    return crypto.randomBytes(this.keyByteLength).toString('hex');
  }

  async registerKey(deviceId, options = {}) {
    const normalizedId = normalizeDeviceId(deviceId);
    if (!normalizedId) {
      throw new Error('A non-empty deviceId string is required to register a key.');
    }

    const existingRecords = await this.storage.findByDeviceId(normalizedId);
    const activeExisting = existingRecords.find((record) => record.status === KEY_STATES.ACTIVE);
    if (activeExisting) {
      throw new Error(
        `Device "${normalizedId}" already has an ACTIVE key. Use rotateKey() to replace it.`
      );
    }

    const rawKey = options.key !== undefined ? options.key : this.generateKey();
    if (isMalformedCredential(rawKey, this.maxCredentialLength)) {
      throw new AuthenticationError(
        AUTH_ERROR_CODES.MALFORMED_CREDENTIAL,
        'Provided credential fails format validation.'
      );
    }

    const maxVersion = existingRecords.reduce(
      (max, record) => (record.version > max ? record.version : max),
      0
    );
    const { hashAlgorithm, keySalt, keyHash } = hashCredential(rawKey);
    const nowIso = new Date().toISOString();

    const record = {
      keyId: crypto.randomUUID(),
      deviceId: normalizedId,
      status: KEY_STATES.ACTIVE,
      version: maxVersion + 1,
      hashAlgorithm,
      keySalt,
      keyHash,
      createdAt: nowIso,
      rotatedAt: null,
      revokedAt: null,
      previousKeyId: options.previousKeyId || null,
    };

    await this.storage.save(record);

    // Return plaintext key once on provisioning; only the salted hash is persisted.
    return {
      ...sanitizeMetadata(record),
      key: rawKey,
    };
  }

  async rotateKey(deviceId, options = {}) {
    const normalizedId = normalizeDeviceId(deviceId);
    if (!normalizedId) {
      throw new Error('A non-empty deviceId string is required to rotate a key.');
    }

    const records = await this.storage.findByDeviceId(normalizedId);
    if (records.length === 0) {
      throw new AuthenticationError(
        AUTH_ERROR_CODES.UNKNOWN_DEVICE,
        `No key records exist for device "${normalizedId}".`
      );
    }

    const activeRecord = records.find((record) => record.status === KEY_STATES.ACTIVE);
    if (!activeRecord) {
      throw new Error(`Device "${normalizedId}" has no ACTIVE key to rotate.`);
    }

    const nowIso = new Date().toISOString();
    await this.storage.update(activeRecord.keyId, {
      status: KEY_STATES.ROTATED,
      rotatedAt: nowIso,
    });

    const newKeyResult = await this.registerKey(normalizedId, {
      key: options.key,
      previousKeyId: activeRecord.keyId,
    });

    return {
      ...newKeyResult,
      rotatedKeyId: activeRecord.keyId,
      rotatedAt: nowIso,
    };
  }

  async revokeKey(deviceId) {
    const normalizedId = normalizeDeviceId(deviceId);
    if (!normalizedId) {
      throw new Error('A non-empty deviceId string is required to revoke a key.');
    }

    const records = await this.storage.findByDeviceId(normalizedId);
    if (records.length === 0) {
      throw new AuthenticationError(
        AUTH_ERROR_CODES.UNKNOWN_DEVICE,
        `No key records exist for device "${normalizedId}".`
      );
    }

    const nowIso = new Date().toISOString();
    const revoked = [];

    for (const record of records) {
      if (record.status === KEY_STATES.ACTIVE) {
        const updated = await this.storage.update(record.keyId, {
          status: KEY_STATES.REVOKED,
          revokedAt: nowIso,
        });
        revoked.push(sanitizeMetadata(updated));
      }
    }

    return {
      deviceId: normalizedId,
      revokedCount: revoked.length,
      revokedKeys: revoked,
    };
  }

  async getKeyStatus(deviceId) {
    const normalizedId = normalizeDeviceId(deviceId);
    if (!normalizedId) {
      return null;
    }

    const records = await this.storage.findByDeviceId(normalizedId);
    if (records.length === 0) {
      return null;
    }

    const sorted = records.slice().sort((a, b) => b.version - a.version);
    const active = sorted.find((record) => record.status === KEY_STATES.ACTIVE) || null;
    return {
      deviceId: normalizedId,
      hasActiveKey: active !== null,
      activeKey: sanitizeMetadata(active),
      history: sorted.map(sanitizeMetadata),
    };
  }

  async getKeyMetadataById(keyId) {
    const record = await this.storage.findById(keyId);
    return sanitizeMetadata(record);
  }

  async validateCredential(deviceId, rawCredential) {
    const normalizedId = normalizeDeviceId(deviceId);
    if (!normalizedId) {
      return {
        valid: false,
        reasonCode: AUTH_ERROR_CODES.UNKNOWN_DEVICE,
      };
    }

    if (isMalformedCredential(rawCredential, this.maxCredentialLength)) {
      return {
        valid: false,
        reasonCode: AUTH_ERROR_CODES.MALFORMED_CREDENTIAL,
      };
    }

    const records = await this.storage.findByDeviceId(normalizedId);
    if (records.length === 0) {
      return {
        valid: false,
        reasonCode: AUTH_ERROR_CODES.UNKNOWN_DEVICE,
      };
    }

    let matchedInactive = null;

    for (const record of records) {
      const matched = timingSafeCompareHash(rawCredential, record);
      if (!matched) {
        continue;
      }

      if (record.status === KEY_STATES.ACTIVE) {
        return {
          valid: true,
          keyId: record.keyId,
          version: record.version,
          status: record.status,
          deviceId: record.deviceId,
        };
      }

      matchedInactive = record;
    }

    if (matchedInactive) {
      return {
        valid: false,
        reasonCode:
          matchedInactive.status === KEY_STATES.REVOKED
            ? AUTH_ERROR_CODES.REVOKED_CREDENTIAL
            : AUTH_ERROR_CODES.ROTATED_CREDENTIAL,
        keyId: matchedInactive.keyId,
        version: matchedInactive.version,
        status: matchedInactive.status,
      };
    }

    return {
      valid: false,
      reasonCode: AUTH_ERROR_CODES.INVALID_CREDENTIAL,
    };
  }
}

module.exports = {
  KEY_STATES,
  KeyManagementService,
  isMalformedCredential,
};
