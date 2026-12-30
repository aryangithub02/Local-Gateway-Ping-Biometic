'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { InMemoryKeyStorage, createKeyStorage } = require('../src/storage/keyStorage');
const { KeyManagementService, KEY_STATES } = require('../src/services/keyManagementService');
const { AUTH_ERROR_CODES } = require('../src/utils/authenticationErrors');

function createTestService() {
  const storage = new InMemoryKeyStorage();
  const service = new KeyManagementService(storage, { keyByteLength: 32, maxCredentialLength: 256 });
  return { storage, service };
}

test('generates cryptographically unique keys and never persists plaintext', async () => {
  const { storage, service } = createTestService();
  const keyA = service.generateKey();
  const keyB = service.generateKey();

  assert.equal(keyA.length, 64);
  assert.equal(keyB.length, 64);
  assert.notEqual(keyA, keyB);

  const provisioned = await service.registerKey('DEV-SN-001');
  assert.equal(provisioned.status, KEY_STATES.ACTIVE);
  assert.equal(provisioned.version, 1);
  assert.equal(typeof provisioned.key, 'string');

  const stored = await storage.findById(provisioned.keyId);
  assert.ok(stored);
  assert.equal(stored.hashAlgorithm, 'scrypt');
  assert.ok(stored.keySalt);
  assert.ok(stored.keyHash);
  assert.equal(Object.prototype.hasOwnProperty.call(stored, 'key'), false);
  assert.notEqual(stored.keyHash, provisioned.key);
});

test('validates active credential and rejects wrong or unknown device credentials', async () => {
  const { service } = createTestService();
  const provisioned = await service.registerKey('DEV-SN-002');

  const ok = await service.validateCredential('DEV-SN-002', provisioned.key);
  assert.equal(ok.valid, true);
  assert.equal(ok.keyId, provisioned.keyId);
  assert.equal(ok.status, KEY_STATES.ACTIVE);

  const wrong = await service.validateCredential('DEV-SN-002', service.generateKey());
  assert.equal(wrong.valid, false);
  assert.equal(wrong.reasonCode, AUTH_ERROR_CODES.INVALID_CREDENTIAL);

  const unknown = await service.validateCredential('UNKNOWN-SN', provisioned.key);
  assert.equal(unknown.valid, false);
  assert.equal(unknown.reasonCode, AUTH_ERROR_CODES.UNKNOWN_DEVICE);
});

test('rotates key cleanly, marks old key ROTATED, and blocks rotated credential', async () => {
  const { service } = createTestService();
  const v1 = await service.registerKey('DEV-SN-003');
  const v2 = await service.rotateKey('DEV-SN-003');

  assert.equal(v2.version, 2);
  assert.equal(v2.status, KEY_STATES.ACTIVE);
  assert.equal(v2.previousKeyId, v1.keyId);
  assert.notEqual(v2.key, v1.key);

  const oldValidation = await service.validateCredential('DEV-SN-003', v1.key);
  assert.equal(oldValidation.valid, false);
  assert.equal(oldValidation.reasonCode, AUTH_ERROR_CODES.ROTATED_CREDENTIAL);

  const newValidation = await service.validateCredential('DEV-SN-003', v2.key);
  assert.equal(newValidation.valid, true);
  assert.equal(newValidation.version, 2);

  const status = await service.getKeyStatus('DEV-SN-003');
  assert.equal(status.hasActiveKey, true);
  assert.equal(status.history.length, 2);
  assert.equal(status.history[1].status, KEY_STATES.ROTATED);
  assert.ok(status.history[1].rotatedAt);
});

test('revokes active key and prevents revoked credential from authenticating', async () => {
  const { service } = createTestService();
  const provisioned = await service.registerKey('DEV-SN-004');
  const revocation = await service.revokeKey('DEV-SN-004');

  assert.equal(revocation.revokedCount, 1);
  assert.equal(revocation.revokedKeys[0].status, KEY_STATES.REVOKED);
  assert.ok(revocation.revokedKeys[0].revokedAt);

  const validation = await service.validateCredential('DEV-SN-004', provisioned.key);
  assert.equal(validation.valid, false);
  assert.equal(validation.reasonCode, AUTH_ERROR_CODES.REVOKED_CREDENTIAL);

  const status = await service.getKeyStatus('DEV-SN-004');
  assert.equal(status.hasActiveKey, false);
});

test('rejects malformed credentials and prevents duplicate active keys', async () => {
  const { service } = createTestService();
  await service.registerKey('DEV-SN-005');

  await assert.rejects(() => service.registerKey('DEV-SN-005'), /already has an ACTIVE key/);

  const badControl = await service.validateCredential('DEV-SN-005', 'abc\u0000def');
  assert.equal(badControl.valid, false);
  assert.equal(badControl.reasonCode, AUTH_ERROR_CODES.MALFORMED_CREDENTIAL);

  const tooLong = await service.validateCredential('DEV-SN-005', 'x'.repeat(300));
  assert.equal(tooLong.valid, false);
  assert.equal(tooLong.reasonCode, AUTH_ERROR_CODES.MALFORMED_CREDENTIAL);

  const nonString = await service.validateCredential('DEV-SN-005', 12345);
  assert.equal(nonString.valid, false);
  assert.equal(nonString.reasonCode, AUTH_ERROR_CODES.MALFORMED_CREDENTIAL);
});

test('storage abstraction returns isolated clones and rejects unsupported drivers', async () => {
  const storage = createKeyStorage({ driver: 'memory' });
  await storage.save({ keyId: 'k1', deviceId: 'd1', status: KEY_STATES.ACTIVE });

  const fetched = await storage.findById('k1');
  fetched.status = KEY_STATES.REVOKED;

  const refetched = await storage.findById('k1');
  assert.equal(refetched.status, KEY_STATES.ACTIVE);

  assert.throws(() => createKeyStorage({ driver: 'unsupported' }), /Unsupported key storage driver/);
});
