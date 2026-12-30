'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { buildConfig } = require('../src/config/config');
const { createApp } = require('../src/server');
const { createAdmsRouter } = require('../src/routes/admsRoutes');
const { InMemoryKeyStorage } = require('../src/storage/keyStorage');
const { KeyManagementService } = require('../src/services/keyManagementService');
const {
  DevelopmentCredentialExtractor,
} = require('../src/services/credentialExtractor/developmentExtractor');
const {
  createRequestLogger,
  sanitizeUrlForLogging,
} = require('../src/middleware/requestLogger');
const { AUTH_ERROR_CODES, AuthenticationError } = require('../src/utils/authenticationErrors');

async function withServer(app, fn) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function makeAuthConfig(overrides = {}) {
  return buildConfig({
    NODE_ENV: 'test',
    DB_PATH: ':memory:',
    KEY_STORAGE_DRIVER: 'memory',
    AUTH_ENABLED: 'true',
    AUTH_EXTRACTOR_STRATEGY: 'development',
    AUTH_DEV_EXTRACTOR_SOURCE: 'header',
    AUTH_DEV_HEADER_NAME: 'x-dev-pushcommkey',
    AUTH_DEV_QUERY_PARAM: 'dev_pushcommkey',
    AUTH_DEV_BODY_FIELD: 'dev_pushcommkey',
    LOG_REQUESTS: 'false',
    LOG_AUTH_EVENTS: 'true',
    AUTH_EXPOSE_FAILURE_REASONS: 'true',
    ...overrides,
  });
}

test('production mode refuses to start with authentication disabled', () => {
  assert.throws(
    () => buildConfig({ NODE_ENV: 'production', AUTH_ENABLED: 'false' }),
    /AUTH_ENABLED cannot be false when NODE_ENV is "production"/
  );

  const prodDefault = buildConfig({ NODE_ENV: 'production' });
  assert.equal(prodDefault.auth.enabled, true);
  assert.equal(prodDefault.auth.exposeFailureReasons, false);
});

test('authenticates valid credentials across all three ADMS endpoints and keeps /health open', async () => {
  const storage = new InMemoryKeyStorage();
  const keyService = new KeyManagementService(storage);
  const provisioned = await keyService.registerKey('SYZ8241100123');
  const authEvents = [];

  const app = createApp({
    config: makeAuthConfig(),
    keyStorage: storage,
    keyManagementService: keyService,
    printToConsole: false,
    onAuthEvent: (event) => authEvents.push(event),
  });

  await withServer(app, async (baseUrl) => {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    const healthJson = await health.json();
    assert.equal(healthJson.authEnabled, true);

    const headers = { 'x-dev-pushcommkey': provisioned.key };

    const cdata = await fetch(`${baseUrl}/iclock/cdata?SN=SYZ8241100123&table=ATTLOG`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'text/plain' },
      body: '101\t2026-12-30 09:15:22\t0\t1\t0\t0',
    });
    assert.equal(cdata.status, 200);
    const cdataBody = await cdata.json();
    assert.equal(cdataBody.endpoint, '/iclock/cdata');
    assert.equal(cdataBody.received.bodyType, 'text');

    const getReq = await fetch(`${baseUrl}/iclock/getrequest?SN=SYZ8241100123`, { headers });
    assert.equal(getReq.status, 200);
    const getReqBody = await getReq.json();
    assert.equal(getReqBody.endpoint, '/iclock/getrequest');

    const deviceCmd = await fetch(`${baseUrl}/iclock/devicecmd?SN=SYZ8241100123`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'ID=42&Return=0&CMD=INFO',
    });
    assert.equal(deviceCmd.status, 200);
    const deviceCmdBody = await deviceCmd.json();
    assert.equal(deviceCmdBody.endpoint, '/iclock/devicecmd');
  });

  assert.equal(authEvents.length, 3);
  for (const event of authEvents) {
    assert.equal(event.outcome, 'ACCEPTED');
    assert.equal(JSON.stringify(event).includes(provisioned.key), false);
  }
});

test('rejects missing, invalid, unknown-device, malformed, revoked, and rotated credentials without reaching route handlers', async () => {
  const storage = new InMemoryKeyStorage();
  const keyService = new KeyManagementService(storage);
  const v1 = await keyService.registerKey('DEV-ROTATE');
  const v2 = await keyService.rotateKey('DEV-ROTATE');
  const revokedProvision = await keyService.registerKey('DEV-REVOKE');
  await keyService.revokeKey('DEV-REVOKE');

  let handlerInvocations = 0;
  const spyRouter = express.Router();
  spyRouter.post('/cdata', (_req, res) => {
    handlerInvocations += 1;
    res.status(200).json({ reached: true });
  });

  const authEvents = [];
  const cfg = makeAuthConfig();
  const app = createApp({
    config: cfg,
    keyStorage: storage,
    keyManagementService: keyService,
    printToConsole: false,
    onAuthEvent: (event) => authEvents.push(event),
    admsRouter: createAdmsRouter({
      authMiddleware: require('../src/middleware/authenticationMiddleware').createAuthenticationMiddleware({
        enabled: true,
        isProduction: false,
        extractor: new DevelopmentCredentialExtractor(cfg.auth.developmentExtractor),
        keyManagementService: keyService,
        exposeFailureReasons: true,
        logEvents: true,
        onAuthEvent: (event) => authEvents.push(event),
      }),
    }),
  });

  // Mount an isolated app with spy router to prove rejected requests never execute route handlers.
  const spyApp = createApp({
    config: cfg,
    keyStorage: storage,
    keyManagementService: keyService,
    printToConsole: false,
    onAuthEvent: (event) => authEvents.push(event),
  });
  // Directly verify handler invocation guard via a standalone spy Express route.
  const guardedApp = express();
  const guardMiddleware = require('../src/middleware/authenticationMiddleware').createAuthenticationMiddleware({
    enabled: true,
    isProduction: false,
    extractor: new DevelopmentCredentialExtractor(cfg.auth.developmentExtractor),
    keyManagementService: keyService,
    exposeFailureReasons: true,
    logEvents: false,
  });
  guardedApp.use('/iclock', guardMiddleware, spyRouter);

  await withServer(app, async (baseUrl) => {
    // Missing credential
    const missing = await fetch(`${baseUrl}/iclock/cdata?SN=DEV-ROTATE`, { method: 'POST' });
    assert.equal(missing.status, 401);
    assert.equal((await missing.json()).code, AUTH_ERROR_CODES.MISSING_CREDENTIAL);

    // Invalid credential
    const invalid = await fetch(`${baseUrl}/iclock/cdata?SN=DEV-ROTATE`, {
      method: 'POST',
      headers: { 'x-dev-pushcommkey': 'wrong-key-value' },
    });
    assert.equal(invalid.status, 401);
    assert.equal((await invalid.json()).code, AUTH_ERROR_CODES.INVALID_CREDENTIAL);

    // Unknown device
    const unknown = await fetch(`${baseUrl}/iclock/getrequest?SN=NO-SUCH-DEVICE`, {
      headers: { 'x-dev-pushcommkey': v2.key },
    });
    assert.equal(unknown.status, 401);
    assert.equal((await unknown.json()).code, AUTH_ERROR_CODES.UNKNOWN_DEVICE);

    // Malformed credential (exceeds max length)
    const malformed = await fetch(`${baseUrl}/iclock/devicecmd?SN=DEV-ROTATE`, {
      method: 'POST',
      headers: { 'x-dev-pushcommkey': 'z'.repeat(300) },
    });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).code, AUTH_ERROR_CODES.MALFORMED_CREDENTIAL);

    // Revoked credential
    const revoked = await fetch(`${baseUrl}/iclock/cdata?SN=DEV-REVOKE`, {
      method: 'POST',
      headers: { 'x-dev-pushcommkey': revokedProvision.key },
    });
    assert.equal(revoked.status, 403);
    assert.equal((await revoked.json()).code, AUTH_ERROR_CODES.REVOKED_CREDENTIAL);

    // Rotated credential
    const rotated = await fetch(`${baseUrl}/iclock/cdata?SN=DEV-ROTATE`, {
      method: 'POST',
      headers: { 'x-dev-pushcommkey': v1.key },
    });
    assert.equal(rotated.status, 403);
    assert.equal((await rotated.json()).code, AUTH_ERROR_CODES.ROTATED_CREDENTIAL);
  });

  await withServer(guardedApp, async (baseUrl) => {
    const blocked = await fetch(`${baseUrl}/iclock/cdata?SN=DEV-ROTATE`, {
      method: 'POST',
      headers: { 'x-dev-pushcommkey': v1.key },
    });
    assert.equal(blocked.status, 403);
    assert.equal(handlerInvocations, 0);

    const allowed = await fetch(`${baseUrl}/iclock/cdata?SN=DEV-ROTATE`, {
      method: 'POST',
      headers: { 'x-dev-pushcommkey': v2.key },
    });
    assert.equal(allowed.status, 200);
    assert.equal(handlerInvocations, 1);
  });

  // Confirm spyApp also constructed cleanly and no secret values entered auth events.
  assert.ok(spyApp);
  const serializedEvents = JSON.stringify(authEvents);
  assert.equal(serializedEvents.includes(v1.key), false);
  assert.equal(serializedEvents.includes(v2.key), false);
  assert.equal(serializedEvents.includes(revokedProvision.key), false);
  assert.equal(serializedEvents.includes('wrong-key-value'), false);
});

test('supports pluggable query and body development extractor strategies', async () => {
  const storage = new InMemoryKeyStorage();
  const keyService = new KeyManagementService(storage);
  const provisioned = await keyService.registerKey('DEV-PLUG');

  const queryApp = createApp({
    config: makeAuthConfig({ AUTH_DEV_EXTRACTOR_SOURCE: 'query', AUTH_DEV_QUERY_PARAM: 'dev_pushcommkey' }),
    keyStorage: storage,
    keyManagementService: keyService,
    printToConsole: false,
  });

  await withServer(queryApp, async (baseUrl) => {
    const res = await fetch(
      `${baseUrl}/iclock/getrequest?SN=DEV-PLUG&dev_pushcommkey=${encodeURIComponent(provisioned.key)}`
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.received.url.includes(provisioned.key), false);
  });

  const bodyApp = createApp({
    config: makeAuthConfig({ AUTH_DEV_EXTRACTOR_SOURCE: 'body', AUTH_DEV_BODY_FIELD: 'dev_pushcommkey' }),
    keyStorage: storage,
    keyManagementService: keyService,
    printToConsole: false,
  });

  await withServer(bodyApp, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/iclock/cdata?SN=DEV-PLUG`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '101', dev_pushcommkey: provisioned.key }),
    });
    assert.equal(res.status, 200);
  });
});

test('handles credential extraction failure and internal authentication service errors safely', async () => {
  const failingExtractor = {
    name: 'failing-test-extractor',
    extract() {
      throw new AuthenticationError(AUTH_ERROR_CODES.EXTRACTION_FAILED, 'simulated extract crash');
    },
  };

  const failingExtractApp = createApp({
    config: makeAuthConfig(),
    credentialExtractor: failingExtractor,
    printToConsole: false,
  });

  await withServer(failingExtractApp, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/iclock/cdata?SN=DEV-ERR`, { method: 'POST' });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.code, AUTH_ERROR_CODES.EXTRACTION_FAILED);
    assert.equal(JSON.stringify(body).includes('simulated extract crash'), false);
  });

  const crashingKeyService = {
    async validateCredential() {
      throw new Error('sensitive internal database failure detail');
    },
  };

  const serviceErrorApp = createApp({
    config: makeAuthConfig(),
    keyManagementService: crashingKeyService,
    printToConsole: false,
  });

  await withServer(serviceErrorApp, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/iclock/getrequest?SN=DEV-ERR`, {
      headers: { 'x-dev-pushcommkey': 'any-value' },
    });
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.code, AUTH_ERROR_CODES.AUTH_SERVICE_ERROR);
    assert.equal(JSON.stringify(body).includes('sensitive internal database failure detail'), false);
  });
});

test('redacts push_comm_key and push-comm-key variants in logs and HTTP responses', async () => {
  const logger = createRequestLogger({ printToConsole: false });
  assert.equal(
    JSON.stringify(logger.redactBody({ push_comm_key: 'SECRET_A', 'push-comm-key': 'SECRET_B' })).includes(
      'SECRET_'
    ),
    false
  );
  assert.equal(
    sanitizeUrlForLogging('/iclock/cdata?SN=1&push_comm_key=SECRET_C').includes('SECRET_C'),
    false
  );

  const app = createApp({
    config: makeAuthConfig({ AUTH_ENABLED: 'false' }),
    printToConsole: false,
  });

  await withServer(app, async (baseUrl) => {
    const res404 = await fetch(`${baseUrl}/iclock/unknown?SN=1&push_comm_key=SECRET_404`);
    assert.equal(res404.status, 404);
    const text404 = await res404.text();
    assert.equal(text404.includes('SECRET_404'), false);

    const resPost = await fetch(`${baseUrl}/iclock/cdata?SN=1&pushcommkey=SECRET_POST`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '101', push_comm_key: 'SECRET_BODY' }),
    });
    assert.equal(resPost.status, 200);
    const textPost = await resPost.text();
    assert.equal(textPost.includes('SECRET_POST'), false);
    assert.equal(textPost.includes('SECRET_BODY'), false);
  });
});
