'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_MIN_FREE_BYTES = 250 * 1024 * 1024; // 250 MB critical floor
const DEFAULT_WARN_FREE_BYTES = 1024 * 1024 * 1024; // 1 GB warning threshold

/**
 * Inspect free/total disk space for the directory holding the SQLite database or logs.
 * Uses Node.js built-in fs.statfsSync and degrades safely on unsupported filesystems.
 */
function checkDiskSpace(targetPath, options = {}) {
  const minFreeBytes = Number.isFinite(options.minFreeBytes)
    ? options.minFreeBytes
    : DEFAULT_MIN_FREE_BYTES;
  const warnFreeBytes = Number.isFinite(options.warnFreeBytes)
    ? options.warnFreeBytes
    : DEFAULT_WARN_FREE_BYTES;

  if (!targetPath || targetPath === ':memory:') {
    return {
      supported: false,
      status: 'unknown',
      totalBytes: null,
      freeBytes: null,
      availableBytes: null,
      usedPercent: null,
      minFreeBytes,
    };
  }

  let probePath = path.resolve(targetPath);
  while (!fs.existsSync(probePath)) {
    const parent = path.dirname(probePath);
    if (parent === probePath) {
      break;
    }
    probePath = parent;
  }

  if (typeof fs.statfsSync !== 'function') {
    return {
      supported: false,
      status: 'unknown',
      totalBytes: null,
      freeBytes: null,
      availableBytes: null,
      usedPercent: null,
      minFreeBytes,
    };
  }

  try {
    const stats = fs.statfsSync(probePath);
    const blockSize = Number(stats.bsize || 4096);
    const totalBytes = Number(stats.blocks || 0) * blockSize;
    const freeBytes = Number(stats.bfree || 0) * blockSize;
    const availableBytes = Number(stats.bavail ?? stats.bfree ?? 0) * blockSize;
    const usedPercent =
      totalBytes > 0 ? Math.round(((totalBytes - availableBytes) / totalBytes) * 1000) / 10 : null;

    let status = 'ok';
    if (availableBytes < minFreeBytes) {
      status = 'critical';
    } else if (availableBytes < warnFreeBytes) {
      status = 'warning';
    }

    return {
      supported: true,
      status,
      totalBytes,
      freeBytes,
      availableBytes,
      usedPercent,
      minFreeBytes,
    };
  } catch (error) {
    return {
      supported: false,
      status: 'unknown',
      error: error.message,
      totalBytes: null,
      freeBytes: null,
      availableBytes: null,
      usedPercent: null,
      minFreeBytes,
    };
  }
}

module.exports = {
  checkDiskSpace,
  DEFAULT_MIN_FREE_BYTES,
  DEFAULT_WARN_FREE_BYTES,
};
