'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

let defaultConnection = null;

function ensureDirectoryExists(filePath) {
  if (filePath === ':memory:') {
    return;
  }
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Centralized SQLite connection wrapper using Node's built-in node:sqlite (DatabaseSync).
 * Enforces foreign keys, configures WAL mode for file-backed DBs, sets a busy timeout,
 * and exposes an atomic transaction helper (BEGIN IMMEDIATE / COMMIT / ROLLBACK).
 */
class DatabaseConnection {
  constructor(options = {}) {
    this.dbPath = options.path || ':memory:';
    this.busyTimeoutMs = Number.isInteger(options.busyTimeoutMs) ? options.busyTimeoutMs : 5000;
    this.walMode = options.walMode !== false;
    this.foreignKeys = options.foreignKeys !== false;
    this.db = null;
    this.closed = false;
  }

  open() {
    if (this.db && !this.closed) {
      return this.db;
    }

    ensureDirectoryExists(this.dbPath);
    const db = new DatabaseSync(this.dbPath);

    db.exec(`PRAGMA busy_timeout = ${this.busyTimeoutMs};`);
    if (this.foreignKeys) {
      db.exec('PRAGMA foreign_keys = ON;');
    }
    if (this.walMode && this.dbPath !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL;');
    }
    db.exec('PRAGMA synchronous = NORMAL;');

    this.db = db;
    this.closed = false;
    return this.db;
  }

  getInstance() {
    if (!this.db || this.closed) {
      throw new Error('Database connection is not open or has been closed.');
    }
    return this.db;
  }

  isOpen() {
    return Boolean(this.db) && !this.closed;
  }

  getPragmas() {
    const db = this.getInstance();
    return {
      journalMode: db.prepare('PRAGMA journal_mode;').get()?.journal_mode || null,
      foreignKeys: db.prepare('PRAGMA foreign_keys;').get()?.foreign_keys || 0,
      busyTimeout: db.prepare('PRAGMA busy_timeout;').get()?.timeout || 0,
    };
  }

  /**
   * Execute a synchronous callback inside an atomic SQLite transaction.
   * Rolls back on any thrown error so partial writes never persist.
   */
  runInTransaction(work) {
    const db = this.getInstance();
    db.exec('BEGIN IMMEDIATE;');
    try {
      const result = work(db);
      db.exec('COMMIT;');
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback failure if connection broke mid-transaction; surface original error.
      }
      throw error;
    }
  }

  close() {
    if (this.db && !this.closed) {
      this.db.close();
      this.closed = true;
      this.db = null;
    }
  }
}

function createDatabaseConnection(options) {
  const connection = new DatabaseConnection(options);
  connection.open();
  return connection;
}

function getDefaultConnection(options) {
  if (!defaultConnection || !defaultConnection.isOpen()) {
    defaultConnection = createDatabaseConnection(options);
  }
  return defaultConnection;
}

function closeDefaultConnection() {
  if (defaultConnection) {
    defaultConnection.close();
    defaultConnection = null;
  }
}

module.exports = {
  DatabaseConnection,
  createDatabaseConnection,
  getDefaultConnection,
  closeDefaultConnection,
};
