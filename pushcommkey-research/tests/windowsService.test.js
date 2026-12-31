'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { InstanceLock } = require('../src/service/instanceLock');
const { RotatingLogger } = require('../src/service/rotatingLogger');
const { checkDiskSpace } = require('../src/service/diskMonitor');
const { HealthMonitor } = require('../src/service/healthMonitor');
const {
  WindowsServiceManager,
  parseScState,
  parseScStartupType,
} = require('../src/service/windowsServiceManager');
const { startGatewayService } = require('../src/service/serviceRunner');
const { createDatabaseConnection } = require('../src/database/connection');
const { initializeDatabase } = require('../src/database/initialize');
const { createDatabaseBackup, pruneOldBackups } = require('../src/database/backup');
const { buildConfig } = require('../src/config/config');

function makeTempDir(prefix = 'gw-svc-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupTempDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

test('InstanceLock blocks duplicate live instances and reclaims stale locks', () => {
  const dir = makeTempDir();
  try {
    const lockPath = path.join(dir, 'BiometricGateway.lock');
    const lock1 = new InstanceLock(lockPath, { serviceName: 'BiometricGateway' });
    const acquired = lock1.acquire();
    assert.equal(acquired.acquired, true);

    const lock2 = new InstanceLock(lockPath, {
      serviceName: 'BiometricGateway',
      isPidAlive: () => true,
    });
    assert.throws(() => lock2.acquire(), (err) => err.code === 'DUPLICATE_INSTANCE');

    lock1.release();
    assert.equal(fs.existsSync(lockPath), false);

    // Simulate a stale lock left behind by a crashed PID.
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, serviceName: 'BiometricGateway' }));
    const lock3 = new InstanceLock(lockPath, {
      serviceName: 'BiometricGateway',
      isPidAlive: () => false,
    });
    assert.equal(lock3.acquire().acquired, true);
    lock3.release();
  } finally {
    cleanupTempDir(dir);
  }
});

test('RotatingLogger rotates files, redacts secrets, and supports filtered tail reads', () => {
  const dir = makeTempDir();
  try {
    const logger = new RotatingLogger({
      logDir: dir,
      fileName: 'gateway.log',
      maxFileSizeBytes: 1024,
      maxFiles: 3,
      retentionDays: 30,
      mirrorToConsole: false,
    });

    for (let i = 0; i < 15; i += 1) {
      logger.info('service', `Entry ${i} Bearer super-secret-token-12345 pushcommkey=abc123`, {
        authorization: 'Bearer hidden',
        pingApiToken: 'secret-token',
        safeField: `ok-${i}`,
      });
    }
    logger.warn('health', 'Disk warning sample');

    const files = logger.listLogFiles();
    assert.ok(files.length >= 2, 'Expected log rotation to create archived log files');

    const rawActive = fs.readFileSync(path.join(dir, 'gateway.log'), 'utf8');
    assert.equal(rawActive.includes('super-secret-token-12345'), false);
    assert.equal(rawActive.includes('abc123'), false);
    assert.equal(rawActive.includes('secret-token'), false);
    assert.equal(rawActive.includes('[REDACTED]'), true);

    const warnings = logger.readRecentLogs({ level: 'warn', limit: 10 });
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].component, 'health');
  } finally {
    cleanupTempDir(dir);
  }
});

test('checkDiskSpace returns valid structured metrics and detects critical threshold', () => {
  const dir = makeTempDir();
  try {
    const okResult = checkDiskSpace(dir, { minFreeBytes: 1, warnFreeBytes: 2 });
    assert.equal(okResult.supported, true);
    assert.equal(okResult.status, 'ok');
    assert.ok(okResult.availableBytes > 0);

    const criticalResult = checkDiskSpace(dir, {
      minFreeBytes: Number.MAX_SAFE_INTEGER,
      warnFreeBytes: Number.MAX_SAFE_INTEGER,
    });
    assert.equal(criticalResult.status, 'critical');
  } finally {
    cleanupTempDir(dir);
  }
});

test('pruneOldBackups keeps newest snapshot and removes excess older snapshots', () => {
  const dir = makeTempDir();
  try {
    const conn = createDatabaseConnection({ path: path.join(dir, 'test.sqlite') });
    initializeDatabase(conn);
    const backupDir = path.join(dir, 'backups');

    // Create 3 distinct backup files with staggered timestamps.
    createDatabaseBackup(conn, backupDir);
    const files1 = fs.readdirSync(backupDir);
    fs.renameSync(path.join(backupDir, files1[0]), path.join(backupDir, 'gateway-backup-old-1.sqlite'));
    const oldTime = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    fs.utimesSync(path.join(backupDir, 'gateway-backup-old-1.sqlite'), oldTime, oldTime);

    createDatabaseBackup(conn, backupDir);
    const res = pruneOldBackups(backupDir, { retentionDays: 30, maxBackups: 5 });
    assert.equal(res.removed.length, 1);
    assert.equal(res.removed[0], 'gateway-backup-old-1.sqlite');
    assert.equal(fs.readdirSync(backupDir).length, 1);
    conn.close();
  } finally {
    cleanupTempDir(dir);
  }
});

test('HealthMonitor auto-restarts stopped worker up to loop protection limit', () => {
  const dir = makeTempDir();
  try {
    const conn = createDatabaseConnection({ path: path.join(dir, 'hm.sqlite') });
    initializeDatabase(conn);

    let starts = 0;
    let running = false;
    const fakeWorker = {
      getStatus: () => ({ enabled: true, running, activeCount: 0 }),
      start: () => {
        starts += 1;
        running = true;
      },
    };

    const monitor = new HealthMonitor({
      databaseConnection: conn,
      eventWorker: fakeWorker,
      config: { worker: { enabled: true }, ping: { enabled: false }, pingWorker: { enabled: false } },
      dataDir: dir,
      maxWorkerRestarts: 2,
      restartWindowMs: 60000,
    });
    monitor.running = true;

    // 1st stop -> restarted
    monitor.runCheck({ autoRecover: true });
    assert.equal(starts, 1);
    assert.equal(running, true);

    // 2nd stop -> restarted
    running = false;
    monitor.runCheck({ autoRecover: true });
    assert.equal(starts, 2);

    // 3rd stop within window -> halted to avoid restart loop
    running = false;
    const snap = monitor.runCheck({ autoRecover: true });
    assert.equal(starts, 2);
    assert.equal(snap.status, 'degraded');

    conn.close();
  } finally {
    cleanupTempDir(dir);
  }
});

test('WindowsServiceManager parses sc.exe output and enforces platform/control safeguards', async () => {
  assert.equal(parseScState('STATE              : 4  RUNNING'), 'RUNNING');
  assert.equal(parseScState('STATE              : 1  STOPPED'), 'STOPPED');
  assert.equal(parseScStartupType('START_TYPE         : 2   AUTO_START  (DELAYED)'), 'Automatic (Delayed Start)');

  const linuxMgr = new WindowsServiceManager({ platform: 'linux', allowControl: true });
  const linuxInfo = await linuxMgr.getServiceInfo();
  assert.equal(linuxInfo.supported, false);
  assert.equal(linuxInfo.controlAvailable, false);
  await assert.rejects(() => linuxMgr.controlService('restart'), (err) => err.code === 'WINDOWS_ONLY');

  const winDisabled = new WindowsServiceManager({
    platform: 'win32',
    allowControl: false,
    execFile: (_cmd, args, _opts, cb) => {
      if (args[0] === 'query') cb(null, 'STATE : 4 RUNNING', '');
      else cb(null, 'START_TYPE : 2 AUTO_START (DELAYED)', '');
    },
  });
  const winInfo = await winDisabled.getServiceInfo();
  assert.equal(winInfo.supported, true);
  assert.equal(winInfo.state, 'RUNNING');
  assert.equal(winInfo.startupType, 'Automatic (Delayed Start)');
  assert.equal(winInfo.controlAvailable, false);
  await assert.rejects(() => winDisabled.controlService('stop'), (err) => err.code === 'SERVICE_CONTROL_DISABLED');
  await assert.rejects(() => winDisabled.controlService('delete'), (err) => err.code === 'INVALID_SERVICE_ACTION');
});

test('startGatewayService runs full lifecycle, exposes /api/v1/service/*, blocks duplicate instance, and shuts down cleanly', async () => {
  const dir = makeTempDir();
  const dataDir = path.join(dir, 'data');
  const logDir = path.join(dir, 'logs');
  const dbPath = path.join(dataDir, 'gateway.sqlite');
  const lockFilePath = path.join(dataDir, 'BiometricGateway.lock');

  const cfg = buildConfig({
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: '8080',
    DB_PATH: dbPath,
    DATA_DIR: dataDir,
    LOG_DIR: logDir,
    AUTH_ENABLED: 'false',
    EVENT_WORKER_ENABLED: 'true',
    PING_API_ENABLED: 'false',
    PING_WORKER_ENABLED: 'false',
    LOG_REQUESTS: 'false',
  });
  cfg.port = 0;

  let svc = null;
  try {
    svc = await startGatewayService({
      config: cfg,
      dataDir,
      logDir,
      lockFilePath,
      mirrorToConsole: false,
      registerSignalHandlers: false,
      exitOnShutdown: false,
      enableBackupScheduler: false,
    });

    const { port } = svc.server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Verify duplicate instance is blocked while running.
    await assert.rejects(
      () =>
        startGatewayService({
          config: cfg,
          dataDir,
          logDir,
          lockFilePath,
          mirrorToConsole: false,
          registerSignalHandlers: false,
          exitOnShutdown: false,
          enableBackupScheduler: false,
        }),
      (err) => err.code === 'DUPLICATE_INSTANCE'
    );

    const rootJsonRes = await fetch(`${baseUrl}/`, { headers: { Accept: 'application/json' } });
    assert.equal(rootJsonRes.status, 200);
    assert.equal((await rootJsonRes.json()).status, 'ok');

    const rootHtmlRes = await fetch(`${baseUrl}/`, { headers: { Accept: 'text/html' } });
    assert.equal(rootHtmlRes.status, 200);
    assert.match(await rootHtmlRes.text(), /Biometric Gateway Service/);

    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    assert.equal((await healthRes.json()).status, 'ok');

    const statusRes = await fetch(`${baseUrl}/api/v1/service/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.health.database.ok, true);
    assert.equal(statusJson.health.httpServer.listening, true);

    const logsRes = await fetch(`${baseUrl}/api/v1/service/logs?limit=20`);
    assert.equal(logsRes.status, 200);
    const logsJson = await logsRes.json();
    assert.equal(logsJson.persistent, true);
    assert.ok(logsJson.items.length > 0);

    const diagRes = await fetch(`${baseUrl}/api/v1/service/diagnostics`, { method: 'POST' });
    assert.equal(diagRes.status, 200);
    const diagJson = await diagRes.json();
    assert.ok(Array.isArray(diagJson.checks));
    assert.ok(diagJson.checks.some((c) => c.name === 'SQLite Integrity' && c.status === 'PASS'));

    const ctrlRes = await fetch(`${baseUrl}/api/v1/service/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'restart' }),
    });
    assert.equal(ctrlRes.status, 501); // Honestly returns WINDOWS_ONLY on Linux

    await svc.shutdown('SIGTERM');
    svc = null;
    assert.equal(fs.existsSync(lockFilePath), false);
  } finally {
    if (svc) {
      await svc.shutdown('SIGTERM');
    }
    cleanupTempDir(dir);
  }
});
