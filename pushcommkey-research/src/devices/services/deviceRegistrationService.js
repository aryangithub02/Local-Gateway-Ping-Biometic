'use strict';

const {
  DEVICE_STATUSES,
  validateDeviceConfiguration,
} = require('../schemas/deviceConfiguration');

function mapRowToDevice(row) {
  if (!row) {
    return null;
  }

  let networkConfig = {
    host: null,
    port: null,
    dhcpReservation: null,
    connectionTimeoutMs: null,
  };
  if (row.network_config_json) {
    try {
      const parsed = JSON.parse(row.network_config_json);
      if (parsed && typeof parsed === 'object') {
        networkConfig = {
          host: parsed.host ?? null,
          port: parsed.port ?? null,
          dhcpReservation: parsed.dhcpReservation ?? null,
          connectionTimeoutMs: parsed.connectionTimeoutMs ?? null,
        };
      }
    } catch {
      // Preserve safe defaults if JSON cannot be parsed.
    }
  }

  return {
    deviceId: row.device_id,
    displayName: row.display_name ?? null,
    serialNumber: row.serial_number ?? null,
    manufacturer: row.manufacturer ?? null,
    model: row.model ?? null,
    firmwareVersion: row.firmware_version ?? null,
    protocol: row.protocol ?? null,
    networkConfig,
    registrationStatus: row.registration_status || DEVICE_STATUSES.ENABLED,
    deviceOrigin: row.device_origin || 'physical',
    authConfigRef: row.auth_config_ref ?? null,
    lastCommunicationAt: row.last_communication_at ?? null,
    lastSuccessfulUploadAt: row.last_successful_upload_at ?? null,
    lastCommunicationError: row.last_communication_error ?? null,
    lastReceivedEventId: row.last_received_event_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isUniqueConstraintError(error) {
  const message = String((error && error.message) || '');
  return message.includes('UNIQUE constraint failed') || error?.errcode === 2067 || error?.errcode === 1555;
}

/**
 * Persistent SQLite-backed device registration and diagnostic metadata service.
 * Reuses the existing `devices` table so Phase 2 key management and foreign keys remain intact.
 *
 * Security invariants:
 * - Never stores plaintext PushCommKey, TCP Comm Key, hashes, or API tokens.
 * - Device serial identification is NEVER treated as authentication.
 * - Uses parameterized SQL throughout.
 */
class DeviceRegistrationService {
  constructor(connection) {
    if (!connection || typeof connection.runInTransaction !== 'function') {
      throw new Error('DeviceRegistrationService requires a valid DatabaseConnection instance.');
    }
    this.connection = connection;
  }

  registerDevice(input) {
    const validated = validateDeviceConfiguration(input);
    const nowIso = new Date().toISOString();

    try {
      return this.connection.runInTransaction((db) => {
        const existingSerial = db
          .prepare('SELECT device_id FROM devices WHERE serial_number = ?')
          .get(validated.serialNumber);
        if (existingSerial) {
          throw new Error(
            `Device serial number "${validated.serialNumber}" is already registered.`
          );
        }

        const existingId = db
          .prepare('SELECT device_id, serial_number FROM devices WHERE device_id = ?')
          .get(validated.deviceId);
        if (existingId && existingId.serial_number) {
          throw new Error(`Device ID "${validated.deviceId}" is already registered.`);
        }

        const netJson = JSON.stringify(validated.networkConfig);
        const deviceOrigin = input && input.deviceOrigin === 'virtual' ? 'virtual' : 'physical';

        if (existingId) {
          // Upgrade legacy Phase 2/3 device row created during key provisioning.
          db.prepare(
            `UPDATE devices
             SET display_name = ?,
                 serial_number = ?,
                 manufacturer = ?,
                 model = ?,
                 firmware_version = ?,
                 protocol = ?,
                 network_config_json = ?,
                 registration_status = ?,
                 device_origin = ?,
                 auth_config_ref = ?,
                 updated_at = ?
             WHERE device_id = ?`
          ).run(
            validated.displayName,
            validated.serialNumber,
            validated.manufacturer,
            validated.model,
            validated.firmwareVersion,
            validated.protocol,
            netJson,
            validated.registrationStatus,
            deviceOrigin,
            validated.authConfigRef,
            nowIso,
            validated.deviceId
          );
        } else {
          db.prepare(
            `INSERT INTO devices (
              device_id,
              display_name,
              serial_number,
              manufacturer,
              model,
              firmware_version,
              protocol,
              network_config_json,
              registration_status,
              device_origin,
              auth_config_ref,
              created_at,
              updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            validated.deviceId,
            validated.displayName,
            validated.serialNumber,
            validated.manufacturer,
            validated.model,
            validated.firmwareVersion,
            validated.protocol,
            netJson,
            validated.registrationStatus,
            deviceOrigin,
            validated.authConfigRef,
            nowIso,
            nowIso
          );
        }

        const stored = db
          .prepare('SELECT * FROM devices WHERE device_id = ?')
          .get(validated.deviceId);
        return mapRowToDevice(stored);
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new Error(
          `Device registration conflict: duplicate deviceId or serialNumber "${validated.serialNumber}".`
        );
      }
      throw error;
    }
  }

  getDeviceById(deviceId) {
    if (!deviceId || typeof deviceId !== 'string') {
      return null;
    }
    const db = this.connection.getInstance();
    const row = db.prepare('SELECT * FROM devices WHERE device_id = ?').get(deviceId.trim());
    return mapRowToDevice(row);
  }

  getDeviceBySerial(serialNumber) {
    if (!serialNumber || typeof serialNumber !== 'string') {
      return null;
    }
    const normalized = serialNumber.trim();
    const db = this.connection.getInstance();
    const row = db
      .prepare('SELECT * FROM devices WHERE serial_number = ? OR device_id = ? LIMIT 1')
      .get(normalized, normalized);
    return mapRowToDevice(row);
  }

  listDevices(options = {}) {
    const db = this.connection.getInstance();
    const origin = options && options.origin ? String(options.origin).toLowerCase() : null;
    let rows;
    if (origin === 'physical' || origin === 'virtual') {
      rows = db
        .prepare('SELECT * FROM devices WHERE device_origin = ? ORDER BY device_id ASC')
        .all(origin);
    } else {
      rows = db.prepare('SELECT * FROM devices ORDER BY device_id ASC').all();
    }
    return rows.map(mapRowToDevice);
  }

  setDeviceStatus(deviceId, status) {
    const normalized = String(status || '').trim().toUpperCase();
    if (!Object.values(DEVICE_STATUSES).includes(normalized)) {
      throw new Error(`Invalid device status "${status}". Expected ENABLED or DISABLED.`);
    }

    return this.connection.runInTransaction((db) => {
      const existing = db.prepare('SELECT device_id FROM devices WHERE device_id = ?').get(deviceId);
      if (!existing) {
        throw new Error(`Device "${deviceId}" not found.`);
      }

      const nowIso = new Date().toISOString();
      db.prepare(
        'UPDATE devices SET registration_status = ?, updated_at = ? WHERE device_id = ?'
      ).run(normalized, nowIso, deviceId);

      const updated = db.prepare('SELECT * FROM devices WHERE device_id = ?').get(deviceId);
      return mapRowToDevice(updated);
    });
  }

  updateFirmwareMetadata(deviceId, metadata = {}) {
    return this.connection.runInTransaction((db) => {
      const existing = db.prepare('SELECT * FROM devices WHERE device_id = ?').get(deviceId);
      if (!existing) {
        throw new Error(`Device "${deviceId}" not found.`);
      }

      const firmwareVersion =
        metadata.firmwareVersion !== undefined
          ? metadata.firmwareVersion
            ? String(metadata.firmwareVersion).trim().slice(0, 128)
            : null
          : existing.firmware_version;
      const model =
        metadata.model !== undefined
          ? metadata.model
            ? String(metadata.model).trim().slice(0, 128)
            : null
          : existing.model;
      const manufacturer =
        metadata.manufacturer !== undefined
          ? metadata.manufacturer
            ? String(metadata.manufacturer).trim().slice(0, 128)
            : null
          : existing.manufacturer;
      const nowIso = new Date().toISOString();

      db.prepare(
        `UPDATE devices
         SET manufacturer = ?,
             model = ?,
             firmware_version = ?,
             updated_at = ?
         WHERE device_id = ?`
      ).run(manufacturer, model, firmwareVersion, nowIso, deviceId);

      const updated = db.prepare('SELECT * FROM devices WHERE device_id = ?').get(deviceId);
      return mapRowToDevice(updated);
    });
  }

  updateDevice(deviceId, patch = {}) {
    return this.connection.runInTransaction((db) => {
      const existingRow = db.prepare('SELECT * FROM devices WHERE device_id = ?').get(deviceId);
      if (!existingRow) {
        throw new Error(`Device "${deviceId}" not found.`);
      }
      const existing = mapRowToDevice(existingRow);

      const merged = validateDeviceConfiguration({
        deviceId: existing.deviceId,
        serialNumber: existing.serialNumber || existing.deviceId,
        displayName: patch.displayName !== undefined ? patch.displayName : existing.displayName,
        manufacturer: patch.manufacturer !== undefined ? patch.manufacturer : existing.manufacturer,
        model: patch.model !== undefined ? patch.model : existing.model,
        firmwareVersion:
          patch.firmwareVersion !== undefined ? patch.firmwareVersion : existing.firmwareVersion,
        protocol: patch.protocol !== undefined ? patch.protocol : existing.protocol,
        networkConfig:
          patch.networkConfig !== undefined
            ? { ...existing.networkConfig, ...patch.networkConfig }
            : existing.networkConfig,
        registrationStatus:
          patch.registrationStatus !== undefined
            ? patch.registrationStatus
            : existing.registrationStatus,
        authConfigRef:
          patch.authConfigRef !== undefined ? patch.authConfigRef : existing.authConfigRef,
      });

      const nowIso = new Date().toISOString();
      db.prepare(
        `UPDATE devices
         SET display_name = ?,
             manufacturer = ?,
             model = ?,
             firmware_version = ?,
             protocol = ?,
             network_config_json = ?,
             registration_status = ?,
             auth_config_ref = ?,
             updated_at = ?
         WHERE device_id = ?`
      ).run(
        merged.displayName,
        merged.manufacturer,
        merged.model,
        merged.firmwareVersion,
        merged.protocol,
        JSON.stringify(merged.networkConfig),
        merged.registrationStatus,
        merged.authConfigRef,
        nowIso,
        deviceId
      );

      const updated = db.prepare('SELECT * FROM devices WHERE device_id = ?').get(deviceId);
      return mapRowToDevice(updated);
    });
  }

  /**
   * Record diagnostic communication telemetry for an already-registered device.
   * Safe no-op for unregistered serials so unknown probes never auto-register devices.
   */
  recordCommunication(deviceIdOrSerial, details = {}) {
    if (!deviceIdOrSerial || typeof deviceIdOrSerial !== 'string') {
      return null;
    }

    const device = this.getDeviceBySerial(deviceIdOrSerial);
    if (!device) {
      return null;
    }

    const nowIso = details.timestamp || new Date().toISOString();
    const lastSuccessfulUploadAt = details.successfulUpload
      ? nowIso
      : device.lastSuccessfulUploadAt;
    const lastCommunicationError =
      details.error !== undefined
        ? details.error
          ? String(details.error).split(/\r?\n/)[0].slice(0, 512)
          : null
        : device.lastCommunicationError;
    const lastReceivedEventId = details.eventId || device.lastReceivedEventId;

    const db = this.connection.getInstance();
    db.prepare(
      `UPDATE devices
       SET last_communication_at = ?,
           last_successful_upload_at = ?,
           last_communication_error = ?,
           last_received_event_id = ?,
           updated_at = ?
       WHERE device_id = ?`
    ).run(
      nowIso,
      lastSuccessfulUploadAt,
      lastCommunicationError,
      lastReceivedEventId,
      nowIso,
      device.deviceId
    );

    return this.getDeviceById(device.deviceId);
  }

  /**
   * Produce sanitized diagnostic status for a registered device.
   * Never exposes credentials, hashes, API tokens, or employee records.
   * Explicitly reports reachability as UNKNOWN when untested (never assumes offline).
   */
  getDeviceDiagnostics(deviceId) {
    const device = this.getDeviceById(deviceId);
    if (!device) {
      return null;
    }

    const hasEverCommunicated = Boolean(device.lastCommunicationAt);
    const connectivityStatus =
      device.registrationStatus === DEVICE_STATUSES.DISABLED
        ? 'DISABLED'
        : hasEverCommunicated
          ? 'SEEN_PREVIOUSLY'
          : 'UNKNOWN';

    return {
      deviceId: device.deviceId,
      displayName: device.displayName,
      serialNumber: device.serialNumber,
      registrationStatus: device.registrationStatus,
      connectivityStatus,
      reachability: 'UNKNOWN',
      protocol: device.protocol || 'unknown',
      manufacturer: device.manufacturer,
      model: device.model,
      firmwareVersion: device.firmwareVersion,
      hasAuthConfigRef: Boolean(device.authConfigRef),
      lastCommunicationAt: device.lastCommunicationAt,
      lastSuccessfulUploadAt: device.lastSuccessfulUploadAt,
      lastCommunicationError: device.lastCommunicationError,
      lastReceivedEventId: device.lastReceivedEventId,
      updatedAt: device.updatedAt,
    };
  }
}

module.exports = {
  DeviceRegistrationService,
};
