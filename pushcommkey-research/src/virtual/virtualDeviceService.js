'use strict';

const crypto = require('crypto');
const net = require('net');
const { DEVICE_STATUSES } = require('../devices/schemas/deviceConfiguration');
const { VirtualAdmsAdapter, buildGatewayBaseUrl } = require('./virtualAdmsAdapter');

const DEFAULT_VIRTUAL_DEVICE = Object.freeze({
  displayName: 'Main Entrance Terminal',
  manufacturer: 'eSSL',
  model: 'K30 Pro',
  serialNumber: 'SIM-K30PRO-001',
  connectivity: 'Built-in Wi-Fi',
  firmwareVersion: 'Unverified',
  protocolMode: 'synthetic-adms',
  hardwareProtocolStatus: 'UNKNOWN',
  deviceIp: '192.168.1.120',
  wifiNetworkName: 'Office-WiFi-SIM',
  authConfigRef: 'MAIN-ENTRANCE-KEY-01',
});

const TEST_EMPLOYEES = Object.freeze([
  { id: '101', name: 'Rahul Sharma', department: 'Operations' },
  { id: '102', name: 'Priya Patil', department: 'Engineering' },
  { id: '103', name: 'Amit Verma', department: 'Administration' },
]);

const VALID_FAULTS = new Set(['NONE', 'WIFI_DISCONNECTED', 'GATEWAY_UNREACHABLE', 'TIMEOUT']);

function safeJsonParse(raw, fallback = null) {
  if (!raw || typeof raw !== 'string') {
    return fallback;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function isValidIpOrHost(value) {
  if (!value || typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  return net.isIP(trimmed) !== 0 || /^[a-zA-Z0-9.-]+$/.test(trimmed);
}

function extractAttendanceDate(rawTimestamp, payloadSent) {
  if (typeof payloadSent === 'string') {
    const parts = payloadSent.split('\t');
    if (parts.length >= 2) {
      const m = /^(\d{4}-\d{2}-\d{2})/.exec(parts[1].trim());
      if (m) return m[1];
    }
  }
  if (typeof rawTimestamp === 'string') {
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(rawTimestamp.trim());
    if (m) return m[1];
  }
  return null;
}

function mapVirtualDeviceRow(row, hasRuntimeKey, gatewayDisabled) {
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    displayName: row.display_name,
    manufacturer: row.manufacturer,
    model: row.model,
    serialNumber: row.serial_number,
    isSimulatedSerial: true,
    connectivity: row.connectivity,
    firmwareVersion: row.firmware_version,
    protocolMode: row.protocol_mode,
    protocolLabel: 'Unknown – Unverified (Simulated via Synthetic ADMS)',
    hardwareProtocolStatus: row.hardware_protocol_status,
    gatewayHost: row.gateway_host,
    gatewayPort: row.gateway_port,
    deviceIp: row.device_ip,
    wifiNetworkName: row.wifi_network_name,
    wifiState: row.wifi_state,
    networkFault: row.network_fault,
    authConfigRef: row.auth_config_ref,
    lifecycleState: row.lifecycle_state,
    connectionState: row.connection_state,
    gatewayRegistrationDisabled: Boolean(gatewayDisabled),
    hasProvisionedKey: Boolean(hasRuntimeKey),
    lastStamp: row.last_stamp,
    lastCommunicationAt: row.last_communication_at,
    lastSuccessfulCommunicationAt: row.last_successful_communication_at,
    lastError: row.last_error,
    failureCount: row.failure_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapCommLogRow(row) {
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    virtualDeviceId: row.virtual_device_id,
    deviceSerial: row.device_serial,
    timestamp: row.timestamp,
    source: row.source,
    destination: row.destination,
    operation: row.operation,
    method: row.method,
    endpoint: row.endpoint,
    requestHeaders: safeJsonParse(row.request_headers_json, {}),
    requestPayload: row.request_payload,
    responseStatus: row.response_status,
    responseBody: safeJsonParse(row.response_body_json, row.response_body_json),
    durationMs: row.duration_ms,
    success: Boolean(row.success),
    errorMessage: row.error_message,
    scenario: row.scenario,
    gatewayEventId: row.gateway_event_id,
  };
}

function mapAttendanceRow(row) {
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    virtualDeviceId: row.virtual_device_id,
    deviceSerial: row.device_serial,
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    direction: row.direction,
    verificationMethod: row.verification_method,
    eventTimestamp: row.event_timestamp,
    stamp: row.stamp,
    source: row.source,
    payloadSent: row.payload_sent,
    gatewayEventId: row.gateway_event_id,
    httpStatus: row.http_status,
    duplicate: Boolean(row.duplicate),
    outcome: row.outcome,
    errorMessage: row.error_message,
    createdAt: row.created_at,
  };
}

function mapCommandRow(row) {
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    virtualDeviceId: row.virtual_device_id,
    deviceSerial: row.device_serial,
    commandType: row.command_type,
    status: row.status,
    payload: safeJsonParse(row.payload_json, null),
    response: safeJsonParse(row.response_json, null),
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Manages Virtual eSSL K30 Pro terminals strictly separate from physical devices.
 *
 * All attendance uploads, command polls, and callbacks travel over HTTP into the real
 * Local Biometric Gateway entry points (/iclock/cdata, /iclock/getrequest, /iclock/devicecmd)
 * so authentication, device validation, SQLite persistence, async event processing, and
 * outbound Ping delivery are exercised end-to-end.
 *
 * Credentials generated via KeyManagementService are stored ONLY as salted scrypt hashes in
 * SQLite and held transiently in server-side memory — never returned over HTTP or logged.
 */
class VirtualDeviceService {
  constructor(options = {}) {
    if (!options.databaseConnection) {
      throw new Error('VirtualDeviceService requires databaseConnection.');
    }
    this.connection = options.databaseConnection;
    this.deviceRegistrationService = options.deviceRegistrationService;
    this.keyManagementService = options.keyManagementService || null;
    this.eventRepository = options.eventRepository || null;
    this.liveEventBus = options.liveEventBus || null;
    this.defaultGatewayPort = Number.isInteger(options.defaultGatewayPort)
      ? options.defaultGatewayPort
      : 3000;
    this.defaultGatewayHost = options.defaultGatewayHost || '127.0.0.1';
    this.adapter =
      options.adapter ||
      new VirtualAdmsAdapter({
        authHeaderName: options.authHeaderName || 'x-dev-pushcommkey',
        extraAllowedHosts: options.extraAllowedHosts || [],
      });

    // Server-side in-memory simulation credentials keyed by virtual device ID (never persisted in plaintext).
    this.runtimeCredentials = new Map();
    // Remember last accepted attendance punch per virtual device to support Duplicate Event testing.
    this.lastScanByDevice = new Map();
    this.mockPingState = {
      available: true,
      mode: 'accept',
    };
  }

  emit(type, payload) {
    if (this.liveEventBus && typeof this.liveEventBus.publish === 'function') {
      this.liveEventBus.publish(type, payload);
    }
  }

  getEmployees() {
    return TEST_EMPLOYEES;
  }

  getDefaults() {
    return {
      ...DEFAULT_VIRTUAL_DEVICE,
      gatewayHost: this.defaultGatewayHost,
      gatewayPort: this.defaultGatewayPort,
      adapter: this.adapter.getAdapterInfo(),
    };
  }

  _ensureGatewayDeviceRow(virtualRow) {
    if (!this.deviceRegistrationService) {
      return null;
    }
    const existing = this.deviceRegistrationService.getDeviceBySerial(virtualRow.serial_number);
    if (existing) {
      return existing;
    }
    return this.deviceRegistrationService.registerDevice({
      deviceId: virtualRow.serial_number,
      serialNumber: virtualRow.serial_number,
      displayName: `${virtualRow.display_name} (Virtual)`,
      manufacturer: virtualRow.manufacturer,
      model: virtualRow.model,
      firmwareVersion: virtualRow.firmware_version,
      protocol: 'adms',
      deviceOrigin: 'virtual',
      networkConfig: {
        host: virtualRow.device_ip || null,
      },
      authConfigRef: virtualRow.auth_config_ref,
      registrationStatus: DEVICE_STATUSES.ENABLED,
    });
  }

  async _ensureRuntimeKey(virtualRow, forceRotate = false) {
    if (!this.keyManagementService) {
      return null;
    }
    this._ensureGatewayDeviceRow(virtualRow);

    const cached = this.runtimeCredentials.get(virtualRow.id);
    if (cached && !forceRotate) {
      return cached;
    }

    const keyStatus = await this.keyManagementService.getKeyStatus(virtualRow.serial_number);
    const provisioned =
      keyStatus && keyStatus.hasActiveKey
        ? await this.keyManagementService.rotateKey(virtualRow.serial_number)
        : await this.keyManagementService.registerKey(virtualRow.serial_number);

    this.runtimeCredentials.set(virtualRow.id, provisioned.key);
    return provisioned.key;
  }

  _getDeviceRow(id) {
    const db = this.connection.getInstance();
    return db.prepare('SELECT * FROM virtual_devices WHERE id = ?').get(id);
  }

  _hydrateDevice(row) {
    if (!row) {
      return null;
    }
    const gatewayDev = this.deviceRegistrationService
      ? this.deviceRegistrationService.getDeviceBySerial(row.serial_number)
      : null;
    return mapVirtualDeviceRow(
      row,
      this.runtimeCredentials.has(row.id),
      gatewayDev ? gatewayDev.registrationStatus === DEVICE_STATUSES.DISABLED : false
    );
  }

  listDevices() {
    const db = this.connection.getInstance();
    const rows = db.prepare('SELECT * FROM virtual_devices ORDER BY created_at DESC').all();
    return rows.map((row) => this._hydrateDevice(row));
  }

  getDevice(id) {
    const row = this._getDeviceRow(id);
    return this._hydrateDevice(row);
  }

  async createDevice(input = {}) {
    const displayName = String(input.displayName || DEFAULT_VIRTUAL_DEVICE.displayName)
      .trim()
      .slice(0, 128);
    const serialNumber = String(input.serialNumber || DEFAULT_VIRTUAL_DEVICE.serialNumber)
      .trim()
      .slice(0, 128);
    const deviceIp = String(input.deviceIp || DEFAULT_VIRTUAL_DEVICE.deviceIp).trim();
    const gatewayHost = String(input.gatewayHost || this.defaultGatewayHost).trim();
    const gatewayPort = Number.parseInt(String(input.gatewayPort || this.defaultGatewayPort), 10);
    const wifiNetworkName = String(input.wifiNetworkName || DEFAULT_VIRTUAL_DEVICE.wifiNetworkName)
      .trim()
      .slice(0, 64);
    const authConfigRef = String(input.authConfigRef || DEFAULT_VIRTUAL_DEVICE.authConfigRef)
      .trim()
      .slice(0, 128);
    const firmwareVersion = String(input.firmwareVersion || DEFAULT_VIRTUAL_DEVICE.firmwareVersion)
      .trim()
      .slice(0, 64);

    if (!displayName) {
      throw new Error('Device name is required.');
    }
    if (!serialNumber) {
      throw new Error('Serial number is required.');
    }
    if (!isValidIpOrHost(deviceIp)) {
      throw new Error(`Invalid device IP address "${deviceIp}".`);
    }
    // Validate gateway host/port against SSRF allowlist immediately on creation.
    buildGatewayBaseUrl(gatewayHost, gatewayPort, this.adapter.extraAllowedHosts);

    const db = this.connection.getInstance();
    const existing = db
      .prepare('SELECT id FROM virtual_devices WHERE serial_number = ?')
      .get(serialNumber);
    if (existing) {
      const err = new Error(`Virtual device serial "${serialNumber}" already exists.`);
      err.statusCode = 409;
      throw err;
    }

    // Refuse colliding with a real physical device serial.
    if (this.deviceRegistrationService) {
      const existingPhys = this.deviceRegistrationService.getDeviceBySerial(serialNumber);
      if (existingPhys && existingPhys.deviceOrigin !== 'virtual') {
        const err = new Error(
          `Serial number "${serialNumber}" belongs to a physical device record. Choose a simulated serial.`
        );
        err.statusCode = 409;
        throw err;
      }
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO virtual_devices (
        id, display_name, manufacturer, model, serial_number, connectivity,
        firmware_version, protocol_mode, hardware_protocol_status, gateway_host,
        gateway_port, device_ip, wifi_network_name, wifi_state, network_fault,
        auth_config_ref, lifecycle_state, connection_state, last_stamp,
        failure_count, created_at, updated_at
      ) VALUES (?, ?, 'eSSL', 'K30 Pro', ?, 'Built-in Wi-Fi', ?, 'synthetic-adms', 'UNKNOWN', ?, ?, ?, ?, 'CONNECTED', 'NONE', ?, 'STOPPED', 'DISCONNECTED', 1000, 0, ?, ?)`
    ).run(
      id,
      displayName,
      serialNumber,
      firmwareVersion,
      gatewayHost,
      gatewayPort,
      deviceIp,
      wifiNetworkName,
      authConfigRef,
      nowIso,
      nowIso
    );

    const row = this._getDeviceRow(id);
    this._ensureGatewayDeviceRow(row);
    await this._ensureRuntimeKey(row);

    const hydrated = this._hydrateDevice(row);
    this.emit('virtual_device', { action: 'created', deviceId: id, serialNumber });
    this.emit('device', { action: 'registered', deviceId: serialNumber, deviceOrigin: 'virtual' });
    return hydrated;
  }

  updateDevice(id, patch = {}) {
    const existing = this._getDeviceRow(id);
    if (!existing) {
      const err = new Error(`Virtual device "${id}" not found.`);
      err.statusCode = 404;
      throw err;
    }

    const displayName =
      patch.displayName !== undefined
        ? String(patch.displayName).trim().slice(0, 128)
        : existing.display_name;
    const deviceIp =
      patch.deviceIp !== undefined ? String(patch.deviceIp).trim() : existing.device_ip;
    const gatewayHost =
      patch.gatewayHost !== undefined ? String(patch.gatewayHost).trim() : existing.gateway_host;
    const gatewayPort =
      patch.gatewayPort !== undefined
        ? Number.parseInt(String(patch.gatewayPort), 10)
        : existing.gateway_port;
    const wifiNetworkName =
      patch.wifiNetworkName !== undefined
        ? String(patch.wifiNetworkName).trim().slice(0, 64)
        : existing.wifi_network_name;
    const authConfigRef =
      patch.authConfigRef !== undefined
        ? String(patch.authConfigRef).trim().slice(0, 128)
        : existing.auth_config_ref;
    const firmwareVersion =
      patch.firmwareVersion !== undefined
        ? String(patch.firmwareVersion).trim().slice(0, 64)
        : existing.firmware_version;

    if (!displayName) {
      throw new Error('Device name cannot be empty.');
    }
    if (!isValidIpOrHost(deviceIp)) {
      throw new Error(`Invalid device IP address "${deviceIp}".`);
    }
    buildGatewayBaseUrl(gatewayHost, gatewayPort, this.adapter.extraAllowedHosts);

    const nowIso = new Date().toISOString();
    const db = this.connection.getInstance();
    db.prepare(
      `UPDATE virtual_devices
       SET display_name = ?,
           firmware_version = ?,
           gateway_host = ?,
           gateway_port = ?,
           device_ip = ?,
           wifi_network_name = ?,
           auth_config_ref = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      displayName,
      firmwareVersion || 'Unverified',
      gatewayHost,
      gatewayPort,
      deviceIp,
      wifiNetworkName || 'Office-WiFi-SIM',
      authConfigRef || existing.auth_config_ref,
      nowIso,
      id
    );

    if (this.deviceRegistrationService) {
      const mirrored = this.deviceRegistrationService.getDeviceBySerial(existing.serial_number);
      if (mirrored && mirrored.deviceOrigin === 'virtual') {
        this.deviceRegistrationService.updateDevice(mirrored.deviceId, {
          displayName: `${displayName} (Virtual)`,
          firmwareVersion: firmwareVersion || 'Unverified',
          authConfigRef: authConfigRef || existing.auth_config_ref,
          networkConfig: { host: deviceIp },
        });
      }
    }

    const updated = this._hydrateDevice(this._getDeviceRow(id));
    this.emit('virtual_device', { action: 'updated', deviceId: id });
    this.emit('device', { action: 'updated', deviceId: existing.serial_number, deviceOrigin: 'virtual' });
    return updated;
  }

  deleteDevice(id) {
    const existing = this._getDeviceRow(id);
    if (!existing) {
      const err = new Error(`Virtual device "${id}" not found.`);
      err.statusCode = 404;
      throw err;
    }

    this.runtimeCredentials.delete(id);
    this.lastScanByDevice.delete(id);
    const db = this.connection.getInstance();
    db.prepare('DELETE FROM virtual_devices WHERE id = ?').run(id);

    if (this.deviceRegistrationService) {
      const mirrored = this.deviceRegistrationService.getDeviceBySerial(existing.serial_number);
      if (mirrored && mirrored.deviceOrigin === 'virtual') {
        const eventRef = db
          .prepare('SELECT 1 FROM adms_events WHERE device_id = ? LIMIT 1')
          .get(mirrored.deviceId);
        if (eventRef) {
          this.deviceRegistrationService.setDeviceStatus(
            mirrored.deviceId,
            DEVICE_STATUSES.DISABLED
          );
        } else {
          db.prepare('DELETE FROM push_comm_keys WHERE device_id = ?').run(mirrored.deviceId);
          db.prepare('DELETE FROM devices WHERE device_id = ? AND device_origin = ?').run(
            mirrored.deviceId,
            'virtual'
          );
        }
      }
    }

    this.emit('virtual_device', { action: 'deleted', deviceId: id });
    this.emit('device', { action: 'deleted', deviceId: existing.serial_number, deviceOrigin: 'virtual' });
    return { deleted: true, id };
  }

  async startDevice(id) {
    const row = this._getDeviceRow(id);
    if (!row) {
      const err = new Error(`Virtual device "${id}" not found.`);
      err.statusCode = 404;
      throw err;
    }
    await this._ensureRuntimeKey(row);
    const db = this.connection.getInstance();
    db.prepare(
      "UPDATE virtual_devices SET lifecycle_state = 'RUNNING', updated_at = ? WHERE id = ?"
    ).run(new Date().toISOString(), id);

    const updated = this._hydrateDevice(this._getDeviceRow(id));
    this.emit('virtual_device', { action: 'started', deviceId: id });
    return updated;
  }

  stopDevice(id) {
    const row = this._getDeviceRow(id);
    if (!row) {
      const err = new Error(`Virtual device "${id}" not found.`);
      err.statusCode = 404;
      throw err;
    }
    const db = this.connection.getInstance();
    db.prepare(
      "UPDATE virtual_devices SET lifecycle_state = 'STOPPED', connection_state = 'DISCONNECTED', updated_at = ? WHERE id = ?"
    ).run(new Date().toISOString(), id);

    const updated = this._hydrateDevice(this._getDeviceRow(id));
    this.emit('virtual_device', { action: 'stopped', deviceId: id });
    return updated;
  }

  async connectDevice(id) {
    const row = this._getDeviceRow(id);
    if (!row) {
      const err = new Error(`Virtual device "${id}" not found.`);
      err.statusCode = 404;
      throw err;
    }
    if (row.lifecycle_state !== 'RUNNING') {
      await this.startDevice(id);
    }
    const pollResult = await this.pollCommands(id, { scenario: 'connect_handshake' });
    const db = this.connection.getInstance();
    const newConnState = pollResult.log.success ? 'CONNECTED' : 'ERROR';
    db.prepare(
      'UPDATE virtual_devices SET connection_state = ?, updated_at = ? WHERE id = ?'
    ).run(newConnState, new Date().toISOString(), id);

    return {
      device: this._hydrateDevice(this._getDeviceRow(id)),
      handshake: pollResult.log,
    };
  }

  disconnectDevice(id) {
    const row = this._getDeviceRow(id);
    if (!row) {
      const err = new Error(`Virtual device "${id}" not found.`);
      err.statusCode = 404;
      throw err;
    }
    const db = this.connection.getInstance();
    db.prepare(
      "UPDATE virtual_devices SET connection_state = 'DISCONNECTED', updated_at = ? WHERE id = ?"
    ).run(new Date().toISOString(), id);
    const updated = this._hydrateDevice(this._getDeviceRow(id));
    this.emit('virtual_device', { action: 'disconnected', deviceId: id });
    return updated;
  }

  setWifiFault(id, fault) {
    const row = this._getDeviceRow(id);
    if (!row) {
      const err = new Error(`Virtual device "${id}" not found.`);
      err.statusCode = 404;
      throw err;
    }
    const normalized = String(fault || 'NONE').trim().toUpperCase();
    if (!VALID_FAULTS.has(normalized)) {
      throw new Error(`Invalid network fault "${fault}".`);
    }
    const wifiState = normalized === 'WIFI_DISCONNECTED' ? 'DISCONNECTED' : 'CONNECTED';
    const connState = normalized === 'NONE' ? row.connection_state : 'ERROR';
    const db = this.connection.getInstance();
    db.prepare(
      'UPDATE virtual_devices SET network_fault = ?, wifi_state = ?, connection_state = ?, updated_at = ? WHERE id = ?'
    ).run(normalized, wifiState, connState, new Date().toISOString(), id);

    const updated = this._hydrateDevice(this._getDeviceRow(id));
    this.emit('virtual_device', { action: 'fault_updated', deviceId: id, fault: normalized });
    return updated;
  }

  setGatewayRegistrationDisabled(id, disabled) {
    const row = this._getDeviceRow(id);
    if (!row) {
      const err = new Error(`Virtual device "${id}" not found.`);
      err.statusCode = 404;
      throw err;
    }
    this._ensureGatewayDeviceRow(row);
    if (this.deviceRegistrationService) {
      this.deviceRegistrationService.setDeviceStatus(
        row.serial_number,
        disabled ? DEVICE_STATUSES.DISABLED : DEVICE_STATUSES.ENABLED
      );
    }
    const updated = this._hydrateDevice(this._getDeviceRow(id));
    this.emit('virtual_device', { action: 'gateway_status_toggled', deviceId: id, disabled: Boolean(disabled) });
    return updated;
  }

  async rotateSimulationKey(id) {
    const row = this._getDeviceRow(id);
    if (!row) {
      const err = new Error(`Virtual device "${id}" not found.`);
      err.statusCode = 404;
      throw err;
    }
    await this._ensureRuntimeKey(row, true);
    const updated = this._hydrateDevice(this._getDeviceRow(id));
    this.emit('virtual_device', { action: 'key_rotated', deviceId: id });
    return updated;
  }

  _persistCommLog(row, result, scenario, gatewayEventId = null) {
    const db = this.connection.getInstance();
    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO virtual_comm_logs (
        id, virtual_device_id, device_serial, timestamp, source, destination,
        operation, method, endpoint, request_headers_json, request_payload,
        response_status, response_body_json, duration_ms, success, error_message,
        scenario, gateway_event_id
      ) VALUES (?, ?, ?, ?, ?, ?, 'HTTP', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      row.id,
      row.serial_number,
      nowIso,
      `${row.device_ip} (${row.serial_number})`,
      result.destination,
      result.method,
      result.endpoint,
      JSON.stringify(result.requestHeaders || {}),
      result.requestPayload,
      result.responseStatus,
      result.responseBody === null || result.responseBody === undefined
        ? null
        : JSON.stringify(result.responseBody),
      result.durationMs,
      result.ok ? 1 : 0,
      result.errorMessage,
      scenario || 'normal',
      gatewayEventId
    );

    if (result.ok) {
      db.prepare(
        `UPDATE virtual_devices
         SET last_communication_at = ?,
             last_successful_communication_at = ?,
             last_error = NULL,
             connection_state = CASE WHEN lifecycle_state = 'RUNNING' THEN 'CONNECTED' ELSE connection_state END,
             updated_at = ?
         WHERE id = ?`
      ).run(nowIso, nowIso, nowIso, row.id);
    } else {
      db.prepare(
        `UPDATE virtual_devices
         SET last_communication_at = ?,
             last_error = ?,
             failure_count = failure_count + 1,
             connection_state = 'ERROR',
             updated_at = ?
         WHERE id = ?`
      ).run(nowIso, result.errorMessage || 'Communication failed', nowIso, row.id);
    }

    const saved = mapCommLogRow(db.prepare('SELECT * FROM virtual_comm_logs WHERE id = ?').get(id));
    this.emit('virtual_comm', saved);
    return saved;
  }

  async scanAttendance(id, options = {}) {
    const row = this._getDeviceRow(id);
    if (!row) {
      const err = new Error(`Virtual device "${id}" not found.`);
      err.statusCode = 404;
      throw err;
    }
    if (row.lifecycle_state !== 'RUNNING') {
      const err = new Error('Start the virtual terminal before scanning attendance.');
      err.statusCode = 409;
      throw err;
    }

    const scenario = String(options.scenario || 'normal').trim().toLowerCase();
    const isDuplicateScenario = scenario === 'duplicate_event';
    const lastScan = this.lastScanByDevice.get(id);

    const employee =
      TEST_EMPLOYEES.find((emp) => emp.id === String(options.employeeId || '').trim()) ||
      TEST_EMPLOYEES[0];

    const direction =
      isDuplicateScenario && lastScan
        ? lastScan.direction
        : String(options.direction || 'IN').toUpperCase() === 'OUT'
          ? 'OUT'
          : 'IN';

    const wallClockPattern = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/;
    const rawDeviceTs =
      typeof options.deviceTimestamp === 'string' && wallClockPattern.test(options.deviceTimestamp.trim())
        ? options.deviceTimestamp.trim()
        : typeof options.timestamp === 'string' && wallClockPattern.test(options.timestamp.trim())
          ? options.timestamp.trim()
          : null;

    const eventTimestamp =
      isDuplicateScenario && lastScan
        ? lastScan.eventTimestamp
        : options.timestamp
          ? new Date(options.timestamp).toISOString()
          : new Date().toISOString();

    if (Number.isNaN(new Date(eventTimestamp).getTime())) {
      throw new Error('Invalid custom timestamp supplied.');
    }

    const payloadTimestamp =
      isDuplicateScenario && lastScan
        ? lastScan.deviceTimestamp || lastScan.eventTimestamp
        : rawDeviceTs || eventTimestamp;

    const db = this.connection.getInstance();

    // Business rule: an employee cannot have more than 1 accepted IN punch on the same calendar day.
    // Protocol-level scenarios (duplicate_event, invalid_auth, network faults, etc.) bypass this check.
    if (scenario === 'normal' && direction === 'IN') {
      const scanDate = extractAttendanceDate(eventTimestamp, `${employee.id}\t${payloadTimestamp}`);
      if (scanDate) {
        const existingRows = db
          .prepare(
            `SELECT id, device_serial, event_timestamp, payload_sent
             FROM virtual_attendance_events
             WHERE employee_id = ?
               AND direction = 'IN'
               AND outcome = 'ACCEPTED'
             ORDER BY created_at DESC`
          )
          .all(employee.id);
        const alreadyCheckedIn = existingRows.find(
          (r) => extractAttendanceDate(r.event_timestamp, r.payload_sent) === scanDate
        );

        if (alreadyCheckedIn) {
          const rejectMsg = `Employee ${employee.id} (${employee.name}) already has an IN punch recorded on ${scanDate}. Only 1 IN punch per day is allowed.`;
          const nowIso = new Date().toISOString();
          const logId = crypto.randomUUID();
          const attId = crypto.randomUUID();
          const responsePayload = {
            accepted: false,
            code: 'DAILY_IN_LIMIT_REACHED',
            message: rejectMsg,
            existingEventId: alreadyCheckedIn.id,
          };

          db.prepare(
            `INSERT INTO virtual_comm_logs (
              id, virtual_device_id, device_serial, timestamp, source, destination,
              operation, method, endpoint, request_headers_json, request_payload,
              response_status, response_body_json, duration_ms, success, error_message,
              scenario, gateway_event_id
            ) VALUES (?, ?, ?, ?, ?, ?, 'RULE_CHECK', 'POST', '/iclock/cdata', ?, ?, 409, ?, 0, 0, ?, 'daily_in_limit', NULL)`
          ).run(
            logId,
            row.id,
            row.serial_number,
            nowIso,
            `${row.device_ip} (${row.serial_number})`,
            `${row.gateway_host}:${row.gateway_port}`,
            JSON.stringify({}),
            `${employee.id}\t${payloadTimestamp}\t0\t1\t0`,
            JSON.stringify(responsePayload),
            rejectMsg
          );

          db.prepare(
            `INSERT INTO virtual_attendance_events (
              id, virtual_device_id, device_serial, employee_id, employee_name, direction,
              verification_method, event_timestamp, stamp, source, payload_sent,
              gateway_event_id, http_status, duplicate, outcome, error_message, created_at
            ) VALUES (?, ?, ?, ?, ?, 'IN', 'Fingerprint (Simulated)', ?, NULL, 'SIMULATED', ?, NULL, 409, 0, 'REJECTED', ?, ?)`
          ).run(
            attId,
            row.id,
            row.serial_number,
            employee.id,
            employee.name,
            eventTimestamp,
            `${employee.id}\t${payloadTimestamp}\t0\t1\t0`,
            rejectMsg,
            nowIso
          );

          const log = mapCommLogRow(db.prepare('SELECT * FROM virtual_comm_logs WHERE id = ?').get(logId));
          const attendance = mapAttendanceRow(
            db.prepare('SELECT * FROM virtual_attendance_events WHERE id = ?').get(attId)
          );
          this.emit('virtual_comm', log);
          this.emit('virtual_attendance', attendance);

          return {
            device: this._hydrateDevice(this._getDeviceRow(id)),
            attendance,
            log,
            gatewayResponse: responsePayload,
          };
        }
      }
    }

    let stamp;
    if (isDuplicateScenario && lastScan) {
      stamp = lastScan.stamp;
    } else {
      stamp = row.last_stamp + 1;
      db.prepare('UPDATE virtual_devices SET last_stamp = ?, updated_at = ? WHERE id = ?').run(
        stamp,
        new Date().toISOString(),
        id
      );
    }

    let credential = await this._ensureRuntimeKey(row);
    let targetSerial = row.serial_number;
    let malformed = false;
    let networkFault = row.network_fault;

    if (scenario === 'invalid_auth') {
      credential = 'INVALID-SIM-CREDENTIAL';
    } else if (scenario === 'unknown_device') {
      targetSerial = 'UNKNOWN-K30PRO-999';
    } else if (scenario === 'malformed_payload') {
      malformed = true;
    } else if (scenario === 'wifi_disconnected') {
      networkFault = 'WIFI_DISCONNECTED';
    } else if (scenario === 'gateway_unreachable') {
      networkFault = 'GATEWAY_UNREACHABLE';
    } else if (scenario === 'timeout') {
      networkFault = 'TIMEOUT';
    }

    const result = await this.adapter.uploadAttendance({
      device: {
        gatewayHost: row.gateway_host,
        gatewayPort: row.gateway_port,
      },
      serialNumber: targetSerial,
      credential,
      employeeId: employee.id,
      direction,
      timestamp: payloadTimestamp,
      stamp,
      malformed,
      networkFault,
      retries: scenario === 'normal' ? 1 : 0,
    });

    const persistence =
      result.responseBody && typeof result.responseBody === 'object'
        ? result.responseBody.persistence || null
        : null;
    const gatewayEventId = persistence ? persistence.eventId || null : null;
    const isDuplicate = Boolean(persistence && persistence.duplicate);

    const log = this._persistCommLog(row, result, scenario, gatewayEventId);

    const outcome = result.ok
      ? isDuplicate
        ? 'DUPLICATE'
        : 'ACCEPTED'
      : result.responseStatus !== null
        ? 'REJECTED'
        : 'NETWORK_ERROR';

    const attId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO virtual_attendance_events (
        id, virtual_device_id, device_serial, employee_id, employee_name, direction,
        verification_method, event_timestamp, stamp, source, payload_sent,
        gateway_event_id, http_status, duplicate, outcome, error_message, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'Fingerprint (Simulated)', ?, ?, 'SIMULATED', ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      attId,
      row.id,
      targetSerial,
      employee.id,
      employee.name,
      direction,
      eventTimestamp,
      String(stamp),
      result.requestPayload,
      gatewayEventId,
      result.responseStatus,
      isDuplicate ? 1 : 0,
      outcome,
      result.errorMessage,
      nowIso
    );

    if (result.ok && !malformed && scenario === 'normal') {
      this.lastScanByDevice.set(id, {
        employeeId: employee.id,
        direction,
        eventTimestamp,
        deviceTimestamp: payloadTimestamp,
        stamp,
      });
    }

    const attendance = mapAttendanceRow(
      db.prepare('SELECT * FROM virtual_attendance_events WHERE id = ?').get(attId)
    );
    this.emit('virtual_attendance', attendance);

    return {
      device: this._hydrateDevice(this._getDeviceRow(id)),
      attendance,
      log,
      gatewayResponse: result.responseBody,
    };
  }

  async pollCommands(id, options = {}) {
    const row = this._getDeviceRow(id);
    if (!row) {
      const err = new Error(`Virtual device "${id}" not found.`);
      err.statusCode = 404;
      throw err;
    }

    const scenario = String(options.scenario || 'command_poll').trim().toLowerCase();
    let credential = await this._ensureRuntimeKey(row);
    let networkFault = row.network_fault;
    if (scenario === 'invalid_auth') {
      credential = 'INVALID-SIM-CREDENTIAL';
    } else if (scenario === 'wifi_disconnected') {
      networkFault = 'WIFI_DISCONNECTED';
    } else if (scenario === 'gateway_unreachable') {
      networkFault = 'GATEWAY_UNREACHABLE';
    } else if (scenario === 'timeout') {
      networkFault = 'TIMEOUT';
    }

    const result = await this.adapter.pollCommands({
      device: {
        gatewayHost: row.gateway_host,
        gatewayPort: row.gateway_port,
      },
      serialNumber: row.serial_number,
      credential,
      networkFault,
    });

    const log = this._persistCommLog(row, result, scenario, null);
    return {
      device: this._hydrateDevice(this._getDeviceRow(id)),
      log,
      commandsQueued:
        result.responseBody && typeof result.responseBody === 'object'
          ? Number(result.responseBody.commandsQueued || 0)
          : 0,
    };
  }

  async sendCommandAckCallback(id, input = {}) {
    const row = this._getDeviceRow(id);
    if (!row) {
      const err = new Error(`Virtual device "${id}" not found.`);
      err.statusCode = 404;
      throw err;
    }

    const commandId = String(input.commandId || `cmd-${crypto.randomUUID().slice(0, 8)}`).trim();
    const commandType = String(input.commandType || 'DIAGNOSTIC_ACK').trim().toUpperCase();
    const db = this.connection.getInstance();
    const nowIso = new Date().toISOString();

    const note =
      'Synthetic callback sent to /iclock/devicecmd. No K30 Pro binary/proprietary command execution is claimed.';

    const credential = await this._ensureRuntimeKey(row);
    const result = await this.adapter.sendCommandResult({
      device: {
        gatewayHost: row.gateway_host,
        gatewayPort: row.gateway_port,
      },
      serialNumber: row.serial_number,
      credential,
      commandId,
      status: 'ACKNOWLEDGED',
      note,
      networkFault: row.network_fault,
    });

    const log = this._persistCommLog(row, result, 'command_callback', null);
    const status = result.ok ? 'ACKNOWLEDGED' : 'FAILED';

    db.prepare(
      `INSERT INTO virtual_device_commands (
        id, virtual_device_id, device_serial, command_type, status,
        payload_json, response_json, note, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      commandId,
      row.id,
      row.serial_number,
      commandType,
      status,
      result.requestPayload,
      result.responseBody ? JSON.stringify(result.responseBody) : null,
      result.ok ? note : result.errorMessage,
      nowIso,
      nowIso
    );

    const command = mapCommandRow(
      db.prepare('SELECT * FROM virtual_device_commands WHERE id = ?').get(commandId)
    );
    this.emit('virtual_command', command);
    return { command, log };
  }

  listCommLogs(id, limit = 100) {
    const db = this.connection.getInstance();
    const safeLimit = Math.max(1, Math.min(Number.parseInt(String(limit), 10) || 100, 300));
    const rows = db
      .prepare(
        'SELECT * FROM virtual_comm_logs WHERE virtual_device_id = ? ORDER BY timestamp DESC LIMIT ?'
      )
      .all(id, safeLimit);
    return rows.map(mapCommLogRow);
  }

  listAttendance(id, limit = 100) {
    const db = this.connection.getInstance();
    const safeLimit = Math.max(1, Math.min(Number.parseInt(String(limit), 10) || 100, 300));
    const rows = db
      .prepare(
        'SELECT * FROM virtual_attendance_events WHERE virtual_device_id = ? ORDER BY created_at DESC LIMIT ?'
      )
      .all(id, safeLimit);
    return rows.map(mapAttendanceRow);
  }

  listCommands(id, limit = 100) {
    const db = this.connection.getInstance();
    const safeLimit = Math.max(1, Math.min(Number.parseInt(String(limit), 10) || 100, 300));
    const rows = db
      .prepare(
        'SELECT * FROM virtual_device_commands WHERE virtual_device_id = ? ORDER BY created_at DESC LIMIT ?'
      )
      .all(id, safeLimit);
    return rows.map(mapCommandRow);
  }

  getPipelineEvents(deviceSerial, limit = 30) {
    const db = this.connection.getInstance();
    const safeLimit = Math.max(1, Math.min(Number.parseInt(String(limit), 10) || 30, 100));
    const rows = db
      .prepare(
        `SELECT id, device_serial, status, delivery_status, event_origin,
                retry_count, delivery_attempts, last_error, delivery_last_error,
                ping_response_reference, received_at, processed_at, delivered_at
         FROM adms_events
         WHERE device_serial = ?
         ORDER BY received_at DESC
         LIMIT ?`
      )
      .all(deviceSerial, safeLimit);
    return rows.map((r) => ({
      id: r.id,
      deviceSerial: r.device_serial,
      status: r.status,
      deliveryStatus: r.delivery_status,
      eventOrigin: r.event_origin || 'simulated',
      retryCount: r.retry_count,
      deliveryAttempts: r.delivery_attempts,
      lastError: r.last_error,
      deliveryLastError: r.delivery_last_error,
      pingResponseReference: r.ping_response_reference,
      receivedAt: r.received_at,
      processedAt: r.processed_at,
      deliveredAt: r.delivered_at,
    }));
  }

  recordMockPingDelivery(entry) {
    const db = this.connection.getInstance();
    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const deviceSerial =
      entry.payload && typeof entry.payload === 'object' ? entry.payload.deviceSerial || null : null;
    const gatewayEventId =
      entry.payload && typeof entry.payload === 'object' ? entry.payload.eventId || null : null;
    let source = 'PHYSICAL';
    if (deviceSerial && this.deviceRegistrationService) {
      const dev = this.deviceRegistrationService.getDeviceBySerial(deviceSerial);
      if (dev && dev.deviceOrigin === 'virtual') {
        source = 'SIMULATED';
      }
    }

    db.prepare(
      `INSERT OR IGNORE INTO mock_ping_deliveries (
        id, idempotency_key, gateway_event_id, device_serial, source,
        payload_json, http_status, response_json, duplicate, received_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      entry.idempotencyKey || null,
      gatewayEventId,
      deviceSerial,
      source,
      JSON.stringify(entry.payload || {}),
      entry.httpStatus || 202,
      JSON.stringify(entry.response || {}),
      entry.duplicate ? 1 : 0,
      nowIso
    );

    this.emit('mock_ping', {
      id,
      gatewayEventId,
      deviceSerial,
      source,
      duplicate: Boolean(entry.duplicate),
      httpStatus: entry.httpStatus || 202,
      receivedAt: nowIso,
    });
  }

  listMockPingDeliveries(limit = 50) {
    const db = this.connection.getInstance();
    const safeLimit = Math.max(1, Math.min(Number.parseInt(String(limit), 10) || 50, 200));
    const rows = db
      .prepare('SELECT * FROM mock_ping_deliveries ORDER BY received_at DESC LIMIT ?')
      .all(safeLimit);
    return rows.map((r) => ({
      id: r.id,
      idempotencyKey: r.idempotency_key,
      gatewayEventId: r.gateway_event_id,
      deviceSerial: r.device_serial,
      source: r.source,
      payload: safeJsonParse(r.payload_json, {}),
      httpStatus: r.http_status,
      response: safeJsonParse(r.response_json, {}),
      duplicate: Boolean(r.duplicate),
      receivedAt: r.received_at,
    }));
  }
}

module.exports = {
  DEFAULT_VIRTUAL_DEVICE,
  TEST_EMPLOYEES,
  VirtualDeviceService,
};
