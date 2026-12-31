'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Checks whether a PID appears to be alive on the current host.
 * Uses signal 0 which performs existence/permission checks without killing the process.
 */
function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists under another user/service account.
    if (error && error.code === 'EPERM') {
      return true;
    }
    return false;
  }
}

/**
 * Exclusive file-based instance lock to prevent duplicate Biometric Gateway service
 * processes and duplicate background workers from running concurrently.
 *
 * Uses atomic exclusive file creation (`wx` flag). If a stale lock exists whose PID
 * is no longer alive, it is safely reclaimed.
 */
class InstanceLock {
  constructor(lockFilePath, options = {}) {
    if (!lockFilePath || typeof lockFilePath !== 'string') {
      throw new Error('InstanceLock requires a valid lockFilePath.');
    }
    this.lockFilePath = path.resolve(lockFilePath);
    this.serviceName = options.serviceName || 'BiometricGateway';
    this.isPidAlive = typeof options.isPidAlive === 'function' ? options.isPidAlive : isProcessAlive;
    this.acquired = false;
    this.ownerPid = process.pid;
  }

  readExistingLock() {
    try {
      const raw = fs.readFileSync(this.lockFilePath, 'utf8');
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  acquire() {
    if (this.acquired) {
      return { acquired: true, pid: this.ownerPid, lockFilePath: this.lockFilePath };
    }

    fs.mkdirSync(path.dirname(this.lockFilePath), { recursive: true });

    const payload = JSON.stringify(
      {
        serviceName: this.serviceName,
        pid: this.ownerPid,
        startedAt: new Date().toISOString(),
        hostname: require('os').hostname(),
      },
      null,
      2
    );

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const fd = fs.openSync(this.lockFilePath, 'wx');
        try {
          fs.writeFileSync(fd, payload, 'utf8');
        } finally {
          fs.closeSync(fd);
        }
        this.acquired = true;
        return { acquired: true, pid: this.ownerPid, lockFilePath: this.lockFilePath };
      } catch (error) {
        if (!error || error.code !== 'EEXIST') {
          throw error;
        }

        const existing = this.readExistingLock();
        const existingPid = existing && Number.isInteger(existing.pid) ? existing.pid : null;

        if (existingPid !== null && this.isPidAlive(existingPid)) {
          const err = new Error(
            `Another ${this.serviceName} instance is already running (PID ${existingPid}).`
          );
          err.code = 'DUPLICATE_INSTANCE';
          err.existingPid = existingPid;
          throw err;
        }

        // Stale lock from a crashed process — remove and retry once.
        if (attempt === 0) {
          try {
            fs.unlinkSync(this.lockFilePath);
          } catch (unlinkErr) {
            if (unlinkErr && unlinkErr.code !== 'ENOENT') {
              throw unlinkErr;
            }
          }
          continue;
        }

        const err = new Error(
          `Unable to acquire instance lock for ${this.serviceName} after stale lock cleanup.`
        );
        err.code = 'LOCK_CONFLICT';
        throw err;
      }
    }

    const err = new Error(`Failed to acquire instance lock for ${this.serviceName}.`);
    err.code = 'LOCK_CONFLICT';
    throw err;
  }

  release() {
    if (!this.acquired) {
      return false;
    }
    try {
      const existing = this.readExistingLock();
      if (!existing || existing.pid === this.ownerPid) {
        fs.rmSync(this.lockFilePath, { force: true });
      }
      this.acquired = false;
      return true;
    } catch {
      this.acquired = false;
      return false;
    }
  }
}

module.exports = {
  InstanceLock,
  isProcessAlive,
};
