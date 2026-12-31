'use strict';

const fs = require('fs');
const path = require('path');

const REDACTED_VALUE = '[REDACTED]';
const SENSITIVE_KEY_PATTERN =
  /(authorization|cookie|token|secret|api[-_]?key|password|passwd|credential|session|push[-_]?comm[-_]?key|comm[-_]?key|registrycode|signature)/i;
const INLINE_SECRET_PATTERN =
  /\b(authorization|bearer|token|secret|api[-_]?key|password|passwd|credential|push[-_]?comm[-_]?key|dev[-_]?push[-_]?comm[-_]?key|comm[-_]?key|registrycode)\b(\s*[=:]\s*)([^\s&;,"']+)/gi;
const BEARER_PATTERN = /(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;

const LEVEL_RANK = Object.freeze({
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
});

function sanitizeText(value) {
  return String(value)
    .replace(BEARER_PATTERN, `$1${REDACTED_VALUE}`)
    .replace(INLINE_SECRET_PATTERN, `$1$2${REDACTED_VALUE}`);
}

function redactObject(value, depth = 0) {
  if (depth > 5) {
    return '[TRUNCATED]';
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return sanitizeText(value).slice(0, 2048);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactObject(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = REDACTED_VALUE;
      } else {
        out[k] = redactObject(v, depth + 1);
      }
    }
    return out;
  }
  return sanitizeText(String(value));
}

/**
 * Persistent structured JSON-lines logger with automatic size-based rotation,
 * retention cleanup, secret redaction, and safe tail reading.
 */
class RotatingLogger {
  constructor(options = {}) {
    this.logDir = options.logDir ? path.resolve(options.logDir) : null;
    this.fileName = options.fileName || 'gateway.log';
    this.maxFileSizeBytes =
      Number.isInteger(options.maxFileSizeBytes) && options.maxFileSizeBytes >= 1024
        ? options.maxFileSizeBytes
        : 10 * 1024 * 1024; // 10 MB default
    this.maxFiles =
      Number.isInteger(options.maxFiles) && options.maxFiles >= 1 ? options.maxFiles : 14;
    this.retentionDays =
      Number.isInteger(options.retentionDays) && options.retentionDays >= 1
        ? options.retentionDays
        : 30;
    this.level = LEVEL_RANK[options.level] ? options.level : 'info';
    this.mirrorToConsole = options.mirrorToConsole !== false;
    this.now = typeof options.now === 'function' ? options.now : () => new Date();

    this.activeFilePath = this.logDir ? path.resolve(this.logDir, this.fileName) : null;
    if (this.logDir && this.activeFilePath && !this.activeFilePath.startsWith(this.logDir + path.sep)) {
      throw new Error('Invalid log file name.');
    }

    if (this.logDir) {
      fs.mkdirSync(this.logDir, { recursive: true });
    }
  }

  shouldLog(level) {
    const min = LEVEL_RANK[this.level] || LEVEL_RANK.info;
    const current = LEVEL_RANK[level] || LEVEL_RANK.info;
    return current >= min;
  }

  rotateIfNeeded(incomingBytes) {
    if (!this.activeFilePath || !fs.existsSync(this.activeFilePath)) {
      return;
    }

    let size = 0;
    try {
      size = fs.statSync(this.activeFilePath).size;
    } catch {
      return;
    }

    if (size + incomingBytes <= this.maxFileSizeBytes) {
      return;
    }

    // Shift archived logs: .N-1 -> .N, ..., active -> .1
    for (let i = this.maxFiles - 1; i >= 1; i -= 1) {
      const src = i === 1 ? this.activeFilePath : `${this.activeFilePath}.${i - 1}`;
      const dst = `${this.activeFilePath}.${i}`;
      if (fs.existsSync(src)) {
        try {
          if (fs.existsSync(dst)) {
            fs.rmSync(dst, { force: true });
          }
          fs.renameSync(src, dst);
        } catch {
          // Ignore rotation errors during concurrent access; keep service alive.
        }
      }
    }

    this.pruneExpiredLogs();
  }

  pruneExpiredLogs() {
    if (!this.logDir || !fs.existsSync(this.logDir)) {
      return 0;
    }
    const cutoffMs = this.now().getTime() - this.retentionDays * 24 * 60 * 60 * 1000;
    let removed = 0;
    const prefix = `${this.fileName}.`;

    try {
      for (const name of fs.readdirSync(this.logDir)) {
        if (!name.startsWith(prefix)) {
          continue;
        }
        const fullPath = path.resolve(this.logDir, name);
        if (!fullPath.startsWith(this.logDir + path.sep)) {
          continue;
        }
        const stat = fs.statSync(fullPath);
        if (stat.mtimeMs < cutoffMs) {
          fs.rmSync(fullPath, { force: true });
          removed += 1;
        }
      }
    } catch {
      // Never crash service due to log retention cleanup.
    }
    return removed;
  }

  write(level, component, message, meta = undefined) {
    const normalizedLevel = LEVEL_RANK[level] ? level : 'info';
    if (!this.shouldLog(normalizedLevel)) {
      return null;
    }

    const entry = {
      timestamp: this.now().toISOString(),
      level: normalizedLevel,
      component: sanitizeText(component || 'gateway').slice(0, 64),
      message: sanitizeText(message || '').slice(0, 1024),
    };
    if (meta !== undefined && meta !== null) {
      entry.meta = redactObject(meta);
    }

    const line = `${JSON.stringify(entry)}\n`;

    if (this.activeFilePath) {
      try {
        fs.mkdirSync(this.logDir, { recursive: true });
        this.rotateIfNeeded(Buffer.byteLength(line, 'utf8'));
        fs.appendFileSync(this.activeFilePath, line, 'utf8');
      } catch {
        // Logging must never crash the gateway service.
      }
    }

    if (this.mirrorToConsole) {
      const output = `[${entry.component.toUpperCase()}] ${entry.message}`;
      if (normalizedLevel === 'error') {
        console.error(output);
      } else if (normalizedLevel === 'warn') {
        console.warn(output);
      } else {
        console.log(output);
      }
    }

    return entry;
  }

  debug(component, message, meta) {
    return this.write('debug', component, message, meta);
  }

  info(component, message, meta) {
    return this.write('info', component, message, meta);
  }

  warn(component, message, meta) {
    return this.write('warn', component, message, meta);
  }

  error(component, message, meta) {
    return this.write('error', component, message, meta);
  }

  /**
   * Read the most recent structured log lines safely from the active log file.
   */
  readRecentLogs(options = {}) {
    const limit = Math.min(Math.max(Number.parseInt(String(options.limit || 100), 10) || 100, 1), 500);
    const levelFilter = options.level && LEVEL_RANK[options.level] ? options.level : null;
    const componentFilter = options.component ? String(options.component).trim().toLowerCase() : null;

    if (!this.activeFilePath || !fs.existsSync(this.activeFilePath)) {
      return [];
    }

    try {
      const stat = fs.statSync(this.activeFilePath);
      const maxReadBytes = Math.min(stat.size, 512 * 1024);
      const startPos = Math.max(0, stat.size - maxReadBytes);
      const fd = fs.openSync(this.activeFilePath, 'r');
      let chunk = '';
      try {
        const buffer = Buffer.alloc(maxReadBytes);
        fs.readSync(fd, buffer, 0, maxReadBytes, startPos);
        chunk = buffer.toString('utf8');
      } finally {
        fs.closeSync(fd);
      }

      const lines = chunk.split(/\r?\n/).filter((l) => l.trim().length > 0);
      const parsed = [];
      for (let i = lines.length - 1; i >= 0 && parsed.length < limit; i -= 1) {
        try {
          const item = JSON.parse(lines[i]);
          if (levelFilter && item.level !== levelFilter) {
            continue;
          }
          if (componentFilter && String(item.component || '').toLowerCase() !== componentFilter) {
            continue;
          }
          parsed.push(item);
        } catch {
          // Skip partial leading line when reading from a byte offset.
        }
      }
      return parsed;
    } catch {
      return [];
    }
  }

  listLogFiles() {
    if (!this.logDir || !fs.existsSync(this.logDir)) {
      return [];
    }
    try {
      return fs
        .readdirSync(this.logDir)
        .filter((name) => name === this.fileName || name.startsWith(`${this.fileName}.`))
        .map((name) => {
          const fullPath = path.resolve(this.logDir, name);
          if (!fullPath.startsWith(this.logDir + path.sep)) {
            return null;
          }
          const stat = fs.statSync(fullPath);
          return {
            fileName: name,
            sizeBytes: stat.size,
            updatedAt: stat.mtime.toISOString(),
          };
        })
        .filter(Boolean)
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    } catch {
      return [];
    }
  }
}

module.exports = {
  RotatingLogger,
  redactObject,
  sanitizeText,
};
