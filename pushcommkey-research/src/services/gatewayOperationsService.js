'use strict';

const crypto = require('crypto');
const path = require('path');
const { checkDatabaseHealth } = require('../database/initialize');
const {
  verifyDatabaseIntegrity,
  createDatabaseBackup,
  listDatabaseBackups,
} = require('../database/backup');
const { redactHeaders, redactQuery, redactBody } = require('../middleware/requestLogger');
const { buildGatewayBaseUrl } = require('../virtual/virtualAdmsAdapter');

const DATA_EXPLORER_TABLES = Object.freeze({
  virtual_attendance_events: {
    label: 'Virtual Attendance',
    description: 'Simulated terminal punch records shown in Recent Terminal Scans.',
    primaryKey: 'id',
    orderBy: 'created_at DESC',
    columns: [
      'id',
      'device_serial',
      'employee_id',
      'employee_name',
      'direction',
      'event_timestamp',
      'outcome',
      'http_status',
      'source',
      'payload_sent',
      'error_message',
      'created_at',
    ],
    editableColumns: {
      employee_id: { type: 'text', maxLength: 64, label: 'Employee ID' },
      employee_name: { type: 'text', maxLength: 128, label: 'Employee Name' },
      direction: { type: 'enum', values: ['IN', 'OUT'], label: 'Direction' },
      event_timestamp: { type: 'text', maxLength: 64, label: 'Event Timestamp' },
      outcome: {
        type: 'enum',
        values: ['ACCEPTED', 'DUPLICATE', 'REJECTED', 'NETWORK_ERROR'],
        label: 'Outcome',
      },
      error_message: { type: 'nullable_text', maxLength: 512, label: 'Error / Note' },
    },
  },
  adms_events: {
    label: 'ADMS Events',
    description: 'Persisted gateway attendance events and delivery states.',
    primaryKey: 'id',
    orderBy: 'received_at DESC',
    columns: [
      'id',
      'device_serial',
      'event_origin',
      'endpoint',
      'table_name',
      'status',
      'delivery_status',
      'retry_count',
      'delivery_attempts',
      'last_error',
      'delivery_last_error',
      'received_at',
      'processed_at',
      'delivered_at',
    ],
    editableColumns: {
      status: {
        type: 'enum',
        values: ['RECEIVED', 'PENDING_PROCESSING', 'PROCESSING', 'PROCESSED', 'PROCESSING_FAILED'],
        label: 'Processing Status',
      },
      delivery_status: {
        type: 'enum',
        values: ['PENDING_DELIVERY', 'DELIVERING', 'DELIVERED', 'DELIVERY_FAILED'],
        label: 'Delivery Status',
      },
      last_error: { type: 'nullable_text', maxLength: 512, label: 'Processing Error' },
      delivery_last_error: { type: 'nullable_text', maxLength: 512, label: 'Delivery Error' },
    },
  },
  devices: {
    label: 'Devices',
    description: 'Registered physical and mirrored virtual gateway devices.',
    primaryKey: 'device_id',
    orderBy: 'device_id ASC',
    columns: [
      'device_id',
      'display_name',
      'serial_number',
      'manufacturer',
      'model',
      'firmware_version',
      'protocol',
      'device_origin',
      'registration_status',
      'last_communication_at',
      'updated_at',
    ],
    editableColumns: {
      display_name: { type: 'nullable_text', maxLength: 128, label: 'Display Name' },
      manufacturer: { type: 'nullable_text', maxLength: 128, label: 'Manufacturer' },
      model: { type: 'nullable_text', maxLength: 128, label: 'Model' },
      firmware_version: { type: 'nullable_text', maxLength: 64, label: 'Firmware Version' },
      registration_status: {
        type: 'enum',
        values: ['ENABLED', 'DISABLED'],
        label: 'Registration Status',
      },
    },
  },
  virtual_devices: {
    label: 'Virtual Devices',
    description: 'Simulated eSSL K30 Pro terminal configurations.',
    primaryKey: 'id',
    orderBy: 'created_at DESC',
    columns: [
      'id',
      'display_name',
      'serial_number',
      'manufacturer',
      'model',
      'firmware_version',
      'device_ip',
      'wifi_network_name',
      'gateway_host',
      'gateway_port',
      'lifecycle_state',
      'connection_state',
      'network_fault',
      'updated_at',
    ],
    editableColumns: {
      display_name: { type: 'text', maxLength: 128, label: 'Display Name' },
      firmware_version: { type: 'text', maxLength: 64, label: 'Firmware Version' },
      device_ip: { type: 'text', maxLength: 64, label: 'Device IP' },
      wifi_network_name: { type: 'text', maxLength: 64, label: 'Wi-Fi Network Name' },
      gateway_host: { type: 'loopback_host', maxLength: 64, label: 'Gateway Host' },
      gateway_port: { type: 'integer', min: 1, max: 65535, label: 'Gateway Port' },
    },
  },
  mock_ping_deliveries: {
    label: 'Mock Ping Deliveries',
    description: 'Development-only local Ping delivery ledger (view & delete).',
    primaryKey: 'id',
    orderBy: 'received_at DESC',
    columns: [
      'id',
      'gateway_event_id',
      'device_serial',
      'source',
      'http_status',
      'duplicate',
      'received_at',
    ],
    editableColumns: {},
  },
  communication_logs: {
    label: 'Communication Logs',
    description: 'Redacted inbound ADMS request logs (view & delete).',
    primaryKey: 'id',
    orderBy: 'timestamp DESC',
    columns: [
      'id',
      'timestamp',
      'device_serial',
      'method',
      'endpoint',
      'auth_outcome',
      'persistence_outcome',
      'status_code',
      'duration_ms',
      'error_category',
    ],
    editableColumns: {},
  },
  virtual_comm_logs: {
    label: 'Virtual Comm Logs',
    description: 'Redacted outbound virtual terminal logs (view & delete).',
    primaryKey: 'id',
    orderBy: 'timestamp DESC',
    columns: [
      'id',
      'device_serial',
      'timestamp',
      'operation',
      'method',
      'endpoint',
      'request_payload',
      'response_status',
      'success',
      'scenario',
      'error_message',
    ],
    editableColumns: {},
  },
  gateway_settings: {
    label: 'Gateway Settings',
    description: 'Non-secret operational key/value settings.',
    primaryKey: 'key',
    orderBy: 'key ASC',
    columns: ['key', 'value', 'updated_at'],
    editableColumns: {
      value: { type: 'text', maxLength: 256, label: 'Value' },
    },
  },
});

const COMMAND_CATALOG = Object.freeze([
  {
    commandType: 'DEVICE_INFO',
    label: 'Device Information',
    description: 'Query model, serial number, and firmware metadata.',
    category: 'Diagnostics',
    disruptive: false,
    parameters: [],
  },
  {
    commandType: 'DEVICE_STATUS',
    label: 'Device Status',
    description: 'Query operational health, memory, and connectivity state.',
    category: 'Diagnostics',
    disruptive: false,
    parameters: [],
  },
  {
    commandType: 'FETCH_ATTLOG',
    label: 'Retrieve Attendance Logs',
    description: 'Request pending or date-bounded attendance logs from the terminal.',
    category: 'Attendance',
    disruptive: false,
    parameters: [
      { name: 'since', label: 'Start Timestamp (ISO)', type: 'text', required: false },
    ],
  },
  {
    commandType: 'FETCH_USERS',
    label: 'Retrieve User List',
    description: 'Query enrolled employee identifiers (no biometric templates).',
    category: 'Directory',
    disruptive: false,
    parameters: [],
  },
  {
    commandType: 'SYNC_TIME',
    label: 'Synchronize Device Clock',
    description: 'Align terminal clock with the gateway UTC clock.',
    category: 'Maintenance',
    disruptive: true,
    parameters: [],
  },
  {
    commandType: 'QUERY_CONFIG',
    label: 'Query Device Configuration',
    description: 'Read non-secret network and server push configuration.',
    category: 'Diagnostics',
    disruptive: false,
    parameters: [],
  },
]);

const ALLOWED_SETTING_KEYS = new Set([
  'gatewayName',
  'siteLabel',
  'retentionDays',
  'refreshIntervalSeconds',
  'backupScheduleNote',
]);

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

function escapeCsvCell(value) {
  if (value === null || value === undefined) {
    return '';
  }
  const str = String(value);
  // Protect spreadsheets from formula injection on exported CSV cells.
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

function mapCommunicationRow(row) {
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    timestamp: row.timestamp,
    deviceSerial: row.device_serial,
    protocol: row.protocol,
    method: row.method,
    endpoint: row.endpoint,
    url: row.url,
    clientIp: row.client_ip,
    contentType: row.content_type,
    payloadBytes: row.payload_bytes,
    authOutcome: row.auth_outcome,
    persistenceOutcome: row.persistence_outcome,
    eventId: row.event_id,
    statusCode: row.status_code,
    durationMs: row.duration_ms,
    errorCategory: row.error_category,
    headers: safeJsonParse(row.headers_json, {}),
    query: safeJsonParse(row.query_json, {}),
    payloadPreview: safeJsonParse(row.payload_preview, row.payload_preview),
    response: safeJsonParse(row.response_json, null),
  };
}

function mapCommandRow(row) {
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    deviceId: row.device_id,
    deviceSerial: row.device_serial,
    protocol: row.protocol,
    commandType: row.command_type,
    parameters: safeJsonParse(row.parameters_json, {}),
    status: row.status,
    verificationNote: row.verification_note,
    requestedBy: row.requested_by,
    responsePayload: row.response_payload,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

/**
 * Unified operational service backing the production biometric gateway dashboard.
 * Reuses existing repositories and services — never fabricates metrics, device states,
 * logs, attendance records, or command outcomes.
 */
class GatewayOperationsService {
  constructor(options = {}) {
    if (!options.databaseConnection) {
      throw new Error('GatewayOperationsService requires databaseConnection.');
    }
    this.connection = options.databaseConnection;
    this.eventRepository = options.eventRepository;
    this.eventService = options.eventService;
    this.deviceRegistrationService = options.deviceRegistrationService;
    this.deviceAdapterRegistry = options.deviceAdapterRegistry;
    this.deviceManager = options.deviceManager;
    this.eventWorker = options.eventWorker || null;
    this.pingDeliveryWorker = options.pingDeliveryWorker || null;
    this.config = options.config || {};
    this.liveEventBus = options.liveEventBus || null;
    this.backupDir =
      options.backupDir ||
      (this.config.database && this.config.database.path && this.config.database.path !== ':memory:'
        ? path.join(path.dirname(this.config.database.path), 'backups')
        : path.resolve(process.cwd(), 'pushcommkey-research', 'data', 'backups'));
  }

  emit(type, payload) {
    if (this.liveEventBus && typeof this.liveEventBus.publish === 'function') {
      this.liveEventBus.publish(type, payload);
    }
  }

  getOverview() {
    const dbHealth = checkDatabaseHealth(this.connection);
    const db = this.connection.getInstance();

    const devices = this.deviceRegistrationService.listDevices();
    let enabledDevices = 0;
    let disabledDevices = 0;
    let seenPreviouslyDevices = 0;
    let unknownDevices = 0;
    for (const dev of devices) {
      if (dev.registrationStatus === 'DISABLED') {
        disabledDevices += 1;
      } else {
        enabledDevices += 1;
        if (dev.lastCommunicationAt) {
          seenPreviouslyDevices += 1;
        } else {
          unknownDevices += 1;
        }
      }
    }

    const startOfDayIso = new Date();
    startOfDayIso.setUTCHours(0, 0, 0, 0);
    const todayIso = startOfDayIso.toISOString();

    const eventCounts = db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN received_at >= ? THEN 1 ELSE 0 END) AS receivedToday,
           SUM(CASE WHEN status = 'PROCESSED' THEN 1 ELSE 0 END) AS processed,
           SUM(CASE WHEN status IN ('RECEIVED', 'PENDING_PROCESSING', 'PROCESSING') THEN 1 ELSE 0 END) AS pendingProcessing,
           SUM(CASE WHEN status = 'PROCESSING_FAILED' THEN 1 ELSE 0 END) AS processingFailed,
           SUM(CASE WHEN delivery_status IN ('PENDING_DELIVERY', 'DELIVERING') THEN 1 ELSE 0 END) AS pendingDelivery,
           SUM(CASE WHEN delivery_status = 'DELIVERED' THEN 1 ELSE 0 END) AS delivered,
           SUM(CASE WHEN delivery_status = 'DELIVERY_FAILED' THEN 1 ELSE 0 END) AS deliveryFailed
         FROM adms_events`
      )
      .get(todayIso);

    const recentComms = db
      .prepare('SELECT * FROM communication_logs ORDER BY timestamp DESC LIMIT 8')
      .all()
      .map(mapCommunicationRow);

    const recentEvents = this.eventRepository.listRecent(8).map((evt) => ({
      id: evt.id,
      deviceSerial: evt.deviceSerial,
      tableName: evt.tableName,
      status: evt.status,
      deliveryStatus: evt.deliveryStatus,
      eventOrigin: evt.eventOrigin || 'physical',
      lastError: evt.lastError,
      deliveryLastError: evt.deliveryLastError,
      receivedAt: evt.receivedAt,
      processedAt: evt.processedAt,
      deliveredAt: evt.deliveredAt,
    }));

    const workerStatus =
      this.eventWorker && typeof this.eventWorker.getStatus === 'function'
        ? this.eventWorker.getStatus()
        : { enabled: false, running: false, activeCount: 0 };
    const deliveryStatus =
      this.pingDeliveryWorker && typeof this.pingDeliveryWorker.getStatus === 'function'
        ? this.pingDeliveryWorker.getStatus()
        : { enabled: false, running: false, activeCount: 0 };
    const pingConfig = this.config.ping || {};

    return {
      timestamp: new Date().toISOString(),
      system: {
        gatewayStatus: dbHealth.ok ? 'healthy' : 'degraded',
        environment: this.config.nodeEnv || 'development',
        authEnabled: Boolean(this.config.auth && this.config.auth.enabled),
        database: {
          status: dbHealth.ok ? 'connected' : 'unavailable',
          driver: 'sqlite',
          walMode: dbHealth.pragmas ? dbHealth.pragmas.journalMode === 'wal' : false,
        },
        eventWorker: {
          enabled: workerStatus.enabled,
          running: workerStatus.running,
          activeCount: workerStatus.activeCount,
        },
        deliveryWorker: {
          enabled: deliveryStatus.enabled,
          running: deliveryStatus.running,
          activeCount: deliveryStatus.activeCount,
        },
        ping: {
          enabled: Boolean(pingConfig.enabled),
          mode: pingConfig.mode || 'mock',
          configured: Boolean(pingConfig.baseUrl),
          tokenConfigured: Boolean(pingConfig.token),
          productionReady:
            Boolean(pingConfig.enabled) &&
            pingConfig.mode === 'https' &&
            Boolean(pingConfig.baseUrl) &&
            Boolean(pingConfig.token),
        },
      },
      devices: {
        total: devices.length,
        enabled: enabledDevices,
        disabled: disabledDevices,
        seenPreviously: seenPreviouslyDevices,
        unknown: unknownDevices,
      },
      events: {
        total: Number(eventCounts?.total || 0),
        receivedToday: Number(eventCounts?.receivedToday || 0),
        processed: Number(eventCounts?.processed || 0),
        pendingProcessing: Number(eventCounts?.pendingProcessing || 0),
        processingFailed: Number(eventCounts?.processingFailed || 0),
        pendingDelivery: Number(eventCounts?.pendingDelivery || 0),
        delivered: Number(eventCounts?.delivered || 0),
        deliveryFailed: Number(eventCounts?.deliveryFailed || 0),
      },
      recentActivity: {
        communications: recentComms,
        events: recentEvents,
      },
    };
  }

  recordCommunicationLog(entry) {
    if (!entry || !this.connection.isOpen()) {
      return null;
    }

    const sanitizedHeaders = redactHeaders(entry.headers || {});
    const sanitizedQuery = redactQuery(entry.query || {});
    const rawPreview = entry.rawBody !== undefined && entry.rawBody !== null
      ? redactBody(entry.rawBody)
      : redactBody(entry.parsedBody);
    const sanitizedResponse = redactBody(entry.responseBody);

    const record = {
      id: entry.id || crypto.randomUUID(),
      timestamp: entry.timestamp || new Date().toISOString(),
      device_serial: entry.deviceSerial || null,
      protocol: entry.protocol || 'adms',
      method: entry.method || 'UNKNOWN',
      endpoint: entry.endpoint || '/',
      url: entry.url || entry.endpoint || '/',
      client_ip: entry.clientIp || null,
      content_type: entry.contentType || null,
      payload_bytes: Number.isInteger(entry.rawBodyByteLength) ? entry.rawBodyByteLength : 0,
      auth_outcome: entry.authOutcome || null,
      persistence_outcome: entry.persistenceOutcome || null,
      event_id: entry.eventId || null,
      status_code: Number.isInteger(entry.statusCode) ? entry.statusCode : null,
      duration_ms: Number.isInteger(entry.durationMs) ? entry.durationMs : null,
      error_category: entry.errorCategory || null,
      headers_json: JSON.stringify(sanitizedHeaders),
      query_json: JSON.stringify(sanitizedQuery),
      payload_preview: rawPreview === null ? null : JSON.stringify(rawPreview),
      response_json: sanitizedResponse === null ? null : JSON.stringify(sanitizedResponse),
    };

    const db = this.connection.getInstance();
    db.prepare(
      `INSERT OR REPLACE INTO communication_logs (
        id, timestamp, device_serial, protocol, method, endpoint, url, client_ip,
        content_type, payload_bytes, auth_outcome, persistence_outcome, event_id,
        status_code, duration_ms, error_category, headers_json, query_json,
        payload_preview, response_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.id,
      record.timestamp,
      record.device_serial,
      record.protocol,
      record.method,
      record.endpoint,
      record.url,
      record.client_ip,
      record.content_type,
      record.payload_bytes,
      record.auth_outcome,
      record.persistence_outcome,
      record.event_id,
      record.status_code,
      record.duration_ms,
      record.error_category,
      record.headers_json,
      record.query_json,
      record.payload_preview,
      record.response_json
    );

    const mapped = mapCommunicationRow(record);
    this.emit('communication', {
      id: mapped.id,
      timestamp: mapped.timestamp,
      deviceSerial: mapped.deviceSerial,
      method: mapped.method,
      endpoint: mapped.endpoint,
      statusCode: mapped.statusCode,
      eventId: mapped.eventId,
      persistenceOutcome: mapped.persistenceOutcome,
    });
    return mapped;
  }

  listCommunicationLogs(filters = {}) {
    const db = this.connection.getInstance();
    const conditions = [];
    const params = [];

    if (filters.device) {
      conditions.push('device_serial = ?');
      params.push(String(filters.device).trim());
    }
    if (filters.endpoint) {
      conditions.push('endpoint = ?');
      params.push(String(filters.endpoint).trim());
    }
    if (filters.method) {
      conditions.push('UPPER(method) = ?');
      params.push(String(filters.method).trim().toUpperCase());
    }
    if (filters.outcome === 'success') {
      conditions.push('status_code >= 200 AND status_code < 400');
    } else if (filters.outcome === 'error') {
      conditions.push('(status_code >= 400 OR error_category IS NOT NULL)');
    }
    if (filters.from) {
      conditions.push('timestamp >= ?');
      params.push(String(filters.from).trim());
    }
    if (filters.to) {
      conditions.push('timestamp <= ?');
      params.push(String(filters.to).trim());
    }
    if (filters.search) {
      const pattern = `%${String(filters.search).trim()}%`;
      conditions.push(
        '(device_serial LIKE ? OR endpoint LIKE ? OR url LIKE ? OR error_category LIKE ? OR event_id LIKE ?)'
      );
      params.push(pattern, pattern, pattern, pattern, pattern);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(Number.parseInt(String(filters.limit || '50'), 10) || 50, 200));
    const offset = Math.max(0, Number.parseInt(String(filters.offset || '0'), 10) || 0);

    const totalRow = db
      .prepare(`SELECT COUNT(*) AS count FROM communication_logs ${where}`)
      .get(...params);
    const rows = db
      .prepare(
        `SELECT * FROM communication_logs ${where} ORDER BY timestamp DESC LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset);

    return {
      items: rows.map(mapCommunicationRow),
      total: Number(totalRow?.count || 0),
      limit,
      offset,
    };
  }

  exportLogsCsv(filters = {}) {
    const { items } = this.listCommunicationLogs({ ...filters, limit: 200, offset: 0 });
    const header = [
      'timestamp',
      'deviceSerial',
      'protocol',
      'method',
      'endpoint',
      'contentType',
      'payloadBytes',
      'authOutcome',
      'persistenceOutcome',
      'eventId',
      'statusCode',
      'durationMs',
      'errorCategory',
    ].join(',');
    const lines = items.map((row) =>
      [
        row.timestamp,
        row.deviceSerial,
        row.protocol,
        row.method,
        row.endpoint,
        row.contentType,
        row.payloadBytes,
        row.authOutcome,
        row.persistenceOutcome,
        row.eventId,
        row.statusCode,
        row.durationMs,
        row.errorCategory,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
    return [header, ...lines].join('\n');
  }

  listDevicesWithDiagnostics(options = {}) {
    const rawOrigin = options && options.origin ? String(options.origin).trim().toLowerCase() : 'all';
    const origin = rawOrigin === 'physical' || rawOrigin === 'virtual' ? rawOrigin : 'all';
    const devices = this.deviceRegistrationService.listDevices({
      origin: origin === 'all' ? null : origin,
    });
    return devices.map((device) => {
      const diagnostics = this.deviceManager.getDeviceStatus(device.deviceId);
      return {
        deviceId: device.deviceId,
        displayName: device.displayName,
        serialNumber: device.serialNumber,
        manufacturer: device.manufacturer,
        model: device.model,
        firmwareVersion: device.firmwareVersion,
        protocol: device.protocol || 'unknown',
        deviceOrigin: device.deviceOrigin || 'physical',
        networkConfig: device.networkConfig,
        registrationStatus: device.registrationStatus,
        hasAuthConfigRef: Boolean(device.authConfigRef),
        connectivityStatus: diagnostics ? diagnostics.connectivityStatus : 'UNKNOWN',
        reachability: diagnostics ? diagnostics.reachability : 'UNKNOWN',
        adapterVerificationStatus:
          diagnostics && diagnostics.adapter ? diagnostics.adapter.verificationStatus : 'UNKNOWN',
        lastCommunicationAt: device.lastCommunicationAt,
        lastSuccessfulUploadAt: device.lastSuccessfulUploadAt,
        lastCommunicationError: device.lastCommunicationError,
        lastReceivedEventId: device.lastReceivedEventId,
        createdAt: device.createdAt,
        updatedAt: device.updatedAt,
      };
    });
  }

  listEvents(filters = {}) {
    const db = this.connection.getInstance();
    const conditions = [];
    const params = [];

    if (filters.device) {
      conditions.push('(device_serial = ? OR device_id = ?)');
      const d = String(filters.device).trim();
      params.push(d, d);
    }
    if (filters.status) {
      conditions.push('status = ?');
      params.push(String(filters.status).trim().toUpperCase());
    }
    if (filters.deliveryStatus) {
      conditions.push('delivery_status = ?');
      params.push(String(filters.deliveryStatus).trim().toUpperCase());
    }
    if (filters.from) {
      conditions.push('received_at >= ?');
      params.push(String(filters.from).trim());
    }
    if (filters.to) {
      conditions.push('received_at <= ?');
      params.push(String(filters.to).trim());
    }
    if (filters.employee) {
      conditions.push('normalized_events_json LIKE ?');
      params.push(`%${String(filters.employee).trim()}%`);
    }
    if (filters.origin === 'physical' || filters.origin === 'simulated') {
      conditions.push('event_origin = ?');
      params.push(filters.origin);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(Number.parseInt(String(filters.limit || '50'), 10) || 50, 200));
    const offset = Math.max(0, Number.parseInt(String(filters.offset || '0'), 10) || 0);

    const totalRow = db
      .prepare(`SELECT COUNT(*) AS count FROM adms_events ${where}`)
      .get(...params);
    const rows = db
      .prepare(`SELECT * FROM adms_events ${where} ORDER BY received_at DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset);

    const items = rows.map((row) => {
      const normalized = safeJsonParse(row.normalized_events_json, []);
      const firstRecord = Array.isArray(normalized) && normalized.length > 0 ? normalized[0] : null;
      return {
        id: row.id,
        deviceSerial: row.device_serial,
        deviceId: row.device_id,
        eventOrigin: row.event_origin || 'physical',
        endpoint: row.endpoint,
        tableName: row.table_name,
        employeeUserId: firstRecord ? firstRecord.employeeUserId || null : null,
        attendanceTimestamp: firstRecord ? firstRecord.attendanceTimestamp || null : null,
        verificationMethod: firstRecord ? firstRecord.verificationMethod || null : null,
        attendanceStatus: firstRecord ? firstRecord.attendanceStatus || null : null,
        normalizedRecordCount: Array.isArray(normalized) ? normalized.length : 0,
        status: row.status,
        deliveryStatus: row.delivery_status,
        retryCount: row.retry_count,
        maxRetries: row.max_retries,
        deliveryAttempts: row.delivery_attempts,
        deliveryMaxAttempts: row.delivery_max_attempts,
        parserName: row.parser_name,
        lastError: row.last_error,
        lastErrorCategory: row.last_error_category,
        deliveryLastError: row.delivery_last_error,
        deliveryLastErrorCategory: row.delivery_last_error_category,
        pingResponseReference: row.ping_response_reference,
        receivedAt: row.received_at,
        processedAt: row.processed_at,
        deliveredAt: row.delivered_at,
      };
    });

    return {
      items,
      total: Number(totalRow?.count || 0),
      limit,
      offset,
    };
  }

  getEventDetails(eventId) {
    const event = this.eventRepository.findById(eventId);
    if (!event) {
      return null;
    }
    return {
      ...event,
      rawPayload: event.rawPayload ? redactBody(event.rawPayload) : null,
      queryParams: redactQuery(event.queryParams || {}),
    };
  }

  exportEventsCsv(filters = {}) {
    const { items } = this.listEvents({ ...filters, limit: 200, offset: 0 });
    const header = [
      'id',
      'deviceSerial',
      'employeeUserId',
      'attendanceTimestamp',
      'verificationMethod',
      'attendanceStatus',
      'status',
      'deliveryStatus',
      'retryCount',
      'deliveryAttempts',
      'receivedAt',
      'processedAt',
      'deliveredAt',
    ].join(',');
    const lines = items.map((evt) =>
      [
        evt.id,
        evt.deviceSerial,
        evt.employeeUserId,
        evt.attendanceTimestamp,
        evt.verificationMethod,
        evt.attendanceStatus,
        evt.status,
        evt.deliveryStatus,
        evt.retryCount,
        evt.deliveryAttempts,
        evt.receivedAt,
        evt.processedAt,
        evt.deliveredAt,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
    return [header, ...lines].join('\n');
  }

  getCommandCapabilitiesForDevice(deviceId) {
    const device = this.deviceRegistrationService.getDeviceById(deviceId);
    if (!device) {
      return null;
    }
    const protocol = device.protocol || 'unknown';
    const adapterInfo = this.deviceAdapterRegistry.hasAdapter(protocol)
      ? this.deviceAdapterRegistry.getAdapter(protocol).getProtocolCapabilities()
      : { protocol, verificationStatus: 'UNKNOWN', capabilities: [] };

    const isVerified = adapterInfo.verificationStatus === 'VERIFIED';

    const commands = COMMAND_CATALOG.map((cmd) => ({
      ...cmd,
      supportStatus: isVerified ? 'VERIFIED' : 'NOT_VERIFIED',
      executable: false,
      reason: isVerified
        ? 'Command transport awaiting adapter queue wiring.'
        : `Protocol "${protocol}" for model "${device.model || 'unverified'}" has not been hardware-verified yet.`,
    }));

    return {
      deviceId: device.deviceId,
      serialNumber: device.serialNumber,
      model: device.model,
      protocol,
      registrationStatus: device.registrationStatus,
      verificationStatus: adapterInfo.verificationStatus,
      capabilities: adapterInfo.capabilities,
      commands,
    };
  }

  listCommands(filters = {}) {
    const db = this.connection.getInstance();
    const conditions = [];
    const params = [];

    if (filters.deviceId) {
      conditions.push('device_id = ?');
      params.push(String(filters.deviceId).trim());
    }
    if (filters.status) {
      conditions.push('status = ?');
      params.push(String(filters.status).trim().toUpperCase());
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(Number.parseInt(String(filters.limit || '50'), 10) || 50, 200));
    const rows = db
      .prepare(`SELECT * FROM device_commands ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, limit);
    return rows.map(mapCommandRow);
  }

  submitCommand(input = {}) {
    const deviceId = input.deviceId ? String(input.deviceId).trim() : '';
    const commandType = input.commandType ? String(input.commandType).trim().toUpperCase() : '';
    const confirmed = Boolean(input.confirmed);

    const device = this.deviceRegistrationService.getDeviceById(deviceId);
    if (!device) {
      const err = new Error(`Device "${deviceId}" is not registered.`);
      err.statusCode = 404;
      err.code = 'DEVICE_NOT_FOUND';
      throw err;
    }

    const spec = COMMAND_CATALOG.find((item) => item.commandType === commandType);
    if (!spec) {
      const err = new Error(`Unknown command type "${commandType}".`);
      err.statusCode = 400;
      err.code = 'INVALID_COMMAND';
      throw err;
    }

    if (device.registrationStatus === 'DISABLED') {
      const err = new Error(`Device "${deviceId}" is disabled.`);
      err.statusCode = 403;
      err.code = 'DEVICE_DISABLED';
      throw err;
    }

    if (spec.disruptive && !confirmed) {
      const err = new Error(`Command "${spec.label}" requires explicit administrator confirmation.`);
      err.statusCode = 400;
      err.code = 'CONFIRMATION_REQUIRED';
      throw err;
    }

    const cap = this.getCommandCapabilitiesForDevice(deviceId);
    const matching = cap.commands.find((c) => c.commandType === commandType);
    const nowIso = new Date().toISOString();
    const id = crypto.randomUUID();

    // Never fabricate command execution when hardware protocol support is not verified.
    if (!matching || !matching.executable) {
      const note =
        (matching && matching.reason) ||
        'Device protocol command support is not verified on physical hardware.';
      const db = this.connection.getInstance();
      db.prepare(
        `INSERT INTO device_commands (
          id, device_id, device_serial, protocol, command_type, parameters_json,
          status, verification_note, requested_by, response_payload, error_message,
          created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'UNSUPPORTED', ?, ?, NULL, ?, ?, ?, ?)`
      ).run(
        id,
        device.deviceId,
        device.serialNumber,
        device.protocol || 'unknown',
        commandType,
        JSON.stringify(redactBody(input.parameters || {}) || {}),
        note,
        input.requestedBy || 'administrator',
        'Blocked: protocol command execution has not been verified on physical hardware.',
        nowIso,
        nowIso,
        nowIso
      );

      const saved = mapCommandRow(
        db.prepare('SELECT * FROM device_commands WHERE id = ?').get(id)
      );
      this.emit('command', saved);
      return { executed: false, command: saved };
    }

    throw new Error('Verified command adapter dispatch is not yet attached.');
  }

  getGatewaySettings() {
    const db = this.connection.getInstance();
    const rows = db.prepare('SELECT key, value, updated_at FROM gateway_settings').all();
    const custom = {};
    for (const row of rows) {
      custom[row.key] = row.value;
    }

    const dbHealth = checkDatabaseHealth(this.connection);
    const pingConfig = this.config.ping || {};
    const workerConfig = this.config.worker || {};
    const pingWorkerConfig = this.config.pingWorker || {};

    return {
      identity: {
        gatewayName: custom.gatewayName || 'Local Biometric Gateway',
        siteLabel: custom.siteLabel || 'Primary Site',
        environment: this.config.nodeEnv || 'development',
        authEnabled: Boolean(this.config.auth && this.config.auth.enabled),
        diagnosticsTokenConfigured: Boolean(
          this.config.diagnostics && this.config.diagnostics.token
        ),
      },
      database: {
        status: dbHealth.ok ? 'connected' : 'unavailable',
        driver: 'sqlite',
        journalMode: dbHealth.pragmas ? dbHealth.pragmas.journalMode : null,
        foreignKeys: dbHealth.pragmas ? Boolean(dbHealth.pragmas.foreignKeys) : false,
        busyTimeoutMs: dbHealth.pragmas ? dbHealth.pragmas.busyTimeout : 5000,
        isInMemory:
          !this.config.database ||
          !this.config.database.path ||
          this.config.database.path === ':memory:',
      },
      network: {
        host: this.config.host || '0.0.0.0',
        port: this.config.port || 8080,
        bodyLimit: this.config.bodyLimit || '1mb',
      },
      ping: {
        enabled: Boolean(pingConfig.enabled),
        mode: pingConfig.mode || 'mock',
        baseUrlConfigured: Boolean(pingConfig.baseUrl),
        baseUrlHost: (() => {
          if (!pingConfig.baseUrl) return null;
          try {
            return new URL(pingConfig.baseUrl).origin;
          } catch {
            return null;
          }
        })(),
        ingestPath: pingConfig.ingestPath || '/api/v1/attendance/events',
        tokenConfigured: Boolean(pingConfig.token),
        timeoutMs: pingConfig.timeoutMs || 5000,
        httpsRequiredInProduction: true,
      },
      workers: {
        eventWorkerEnabled: Boolean(workerConfig.enabled),
        eventPollIntervalMs: workerConfig.pollIntervalMs || 1000,
        eventBatchSize: workerConfig.batchSize || 10,
        eventConcurrency: workerConfig.concurrency || 2,
        deliveryWorkerEnabled: Boolean(pingWorkerConfig.enabled),
        deliveryPollIntervalMs: pingWorkerConfig.pollIntervalMs || 2000,
        deliveryMaxRetries: pingWorkerConfig.maxRetries || 5,
      },
      logging: {
        printRequests: Boolean(this.config.logging && this.config.logging.printRequests),
        retentionDays: Number.parseInt(custom.retentionDays || '30', 10) || 30,
        refreshIntervalSeconds: Number.parseInt(custom.refreshIntervalSeconds || '15', 10) || 15,
      },
      backup: {
        backupScheduleNote: custom.backupScheduleNote || 'Manual / on-demand WAL-safe SQLite snapshot',
        backupsCount: listDatabaseBackups(this.backupDir).length,
      },
    };
  }

  updateGatewaySettings(patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('Settings update must be a plain object.');
    }

    const entries = [];
    for (const [key, value] of Object.entries(patch)) {
      if (!ALLOWED_SETTING_KEYS.has(key)) {
        continue;
      }
      if (key === 'retentionDays') {
        const parsed = Number.parseInt(String(value), 10);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 3650) {
          throw new Error('retentionDays must be an integer between 1 and 3650.');
        }
        entries.push([key, String(parsed)]);
      } else if (key === 'refreshIntervalSeconds') {
        const parsed = Number.parseInt(String(value), 10);
        if (!Number.isInteger(parsed) || parsed < 5 || parsed > 300) {
          throw new Error('refreshIntervalSeconds must be an integer between 5 and 300.');
        }
        entries.push([key, String(parsed)]);
      } else {
        const normalized = String(value ?? '').trim().slice(0, 128);
        entries.push([key, normalized]);
      }
    }

    if (entries.length > 0) {
      const nowIso = new Date().toISOString();
      this.connection.runInTransaction((db) => {
        const stmt = db.prepare(
          `INSERT INTO gateway_settings (key, value, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        );
        for (const [key, value] of entries) {
          stmt.run(key, value, nowIso);
        }
      });
    }

    return this.getGatewaySettings();
  }

  getBackupsStatus() {
    const integrity = verifyDatabaseIntegrity(this.connection);
    const backups = listDatabaseBackups(this.backupDir);
    return {
      integrity,
      backups,
    };
  }

  runBackup() {
    return createDatabaseBackup(this.connection, this.backupDir);
  }

  _getAllowedTableSpec(tableName) {
    const key = String(tableName || '').trim();
    if (!Object.prototype.hasOwnProperty.call(DATA_EXPLORER_TABLES, key)) {
      const err = new Error(`Table "${key}" is not exposed in the Data Explorer.`);
      err.statusCode = 404;
      err.code = 'TABLE_NOT_ALLOWED';
      throw err;
    }
    return { name: key, spec: DATA_EXPLORER_TABLES[key] };
  }

  listDataTables() {
    const db = this.connection.getInstance();
    return Object.entries(DATA_EXPLORER_TABLES).map(([name, spec]) => {
      const countRow = db.prepare(`SELECT COUNT(*) AS count FROM "${name}"`).get();
      return {
        name,
        label: spec.label,
        description: spec.description,
        primaryKey: spec.primaryKey,
        columns: spec.columns,
        editableColumns: spec.editableColumns,
        rowCount: Number(countRow?.count || 0),
      };
    });
  }

  getDataTableRows(tableName, options = {}) {
    const { name, spec } = this._getAllowedTableSpec(tableName);
    const db = this.connection.getInstance();
    const limit = Math.max(1, Math.min(Number.parseInt(String(options.limit || '50'), 10) || 50, 200));
    const offset = Math.max(0, Number.parseInt(String(options.offset || '0'), 10) || 0);
    const selectCols = spec.columns.map((c) => `"${c}"`).join(', ');
    const totalRow = db.prepare(`SELECT COUNT(*) AS count FROM "${name}"`).get();
    const rows = db
      .prepare(`SELECT ${selectCols} FROM "${name}" ORDER BY ${spec.orderBy} LIMIT ? OFFSET ?`)
      .all(limit, offset);
    return {
      table: {
        name,
        label: spec.label,
        description: spec.description,
        primaryKey: spec.primaryKey,
        columns: spec.columns,
        editableColumns: spec.editableColumns,
      },
      rows,
      total: Number(totalRow?.count || 0),
      limit,
      offset,
    };
  }

  updateDataTableRow(tableName, id, patch = {}) {
    const { name, spec } = this._getAllowedTableSpec(tableName);
    const editableEntries = Object.entries(spec.editableColumns);
    if (editableEntries.length === 0) {
      const err = new Error(`Table "${name}" is read-only (rows may be viewed or deleted).`);
      err.statusCode = 400;
      err.code = 'TABLE_READ_ONLY';
      throw err;
    }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      const err = new Error('Update payload must be a plain object.');
      err.statusCode = 400;
      throw err;
    }

    const db = this.connection.getInstance();
    const existing = db
      .prepare(`SELECT * FROM "${name}" WHERE "${spec.primaryKey}" = ?`)
      .get(String(id));
    if (!existing) {
      const err = new Error(`Row "${id}" not found in "${name}".`);
      err.statusCode = 404;
      throw err;
    }

    const sets = [];
    const params = [];
    const validatedValues = {};

    for (const [col, rule] of editableEntries) {
      if (!Object.prototype.hasOwnProperty.call(patch, col)) {
        continue;
      }
      const raw = patch[col];
      let val;
      if (rule.type === 'enum') {
        val = String(raw ?? '').trim().toUpperCase();
        if (!rule.values.includes(val)) {
          const err = new Error(`Invalid value "${val}" for ${col}. Expected one of: ${rule.values.join(', ')}.`);
          err.statusCode = 400;
          throw err;
        }
      } else if (rule.type === 'integer') {
        const parsed = Number.parseInt(String(raw), 10);
        if (!Number.isInteger(parsed) || parsed < rule.min || parsed > rule.max) {
          const err = new Error(`${col} must be an integer between ${rule.min} and ${rule.max}.`);
          err.statusCode = 400;
          throw err;
        }
        val = parsed;
      } else if (rule.type === 'loopback_host') {
        val = String(raw ?? '').trim();
        buildGatewayBaseUrl(val, existing.gateway_port || 3000);
      } else if (rule.type === 'nullable_text') {
        const trimmed = raw === null || raw === undefined ? '' : String(raw).trim();
        val = trimmed === '' ? null : trimmed.slice(0, rule.maxLength || 256);
      } else {
        const trimmed = String(raw ?? '').trim();
        if (!trimmed) {
          const err = new Error(`${col} cannot be empty.`);
          err.statusCode = 400;
          throw err;
        }
        val = trimmed.slice(0, rule.maxLength || 256);
      }
      sets.push(`"${col}" = ?`);
      params.push(val);
      validatedValues[col] = val;
    }

    if (sets.length === 0) {
      const err = new Error('No editable fields provided.');
      err.statusCode = 400;
      throw err;
    }

    if (name === 'virtual_attendance_events' && typeof existing.payload_sent === 'string') {
      const parts = existing.payload_sent.split('\t');
      if (parts.length >= 3) {
        if (validatedValues.employee_id !== undefined) {
          parts[0] = validatedValues.employee_id;
        }
        if (validatedValues.direction !== undefined) {
          parts[2] = validatedValues.direction === 'OUT' ? '1' : '0';
        }
        sets.push('"payload_sent" = ?');
        params.push(parts.join('\t'));
      }
    }

    if (spec.columns.includes('updated_at')) {
      sets.push('"updated_at" = ?');
      params.push(new Date().toISOString());
    }

    params.push(String(id));
    db.prepare(`UPDATE "${name}" SET ${sets.join(', ')} WHERE "${spec.primaryKey}" = ?`).run(...params);

    const selectCols = spec.columns.map((c) => `"${c}"`).join(', ');
    const updated = db
      .prepare(`SELECT ${selectCols} FROM "${name}" WHERE "${spec.primaryKey}" = ?`)
      .get(String(id));
    this.emit('data_updated', { table: name, id: String(id), action: 'updated' });
    return updated;
  }

  deleteDataTableRow(tableName, id) {
    const { name, spec } = this._getAllowedTableSpec(tableName);
    const db = this.connection.getInstance();
    const existing = db
      .prepare(`SELECT * FROM "${name}" WHERE "${spec.primaryKey}" = ?`)
      .get(String(id));
    if (!existing) {
      const err = new Error(`Row "${id}" not found in "${name}".`);
      err.statusCode = 404;
      throw err;
    }

    if (name === 'devices') {
      const hasEvents = db.prepare('SELECT 1 FROM adms_events WHERE device_id = ? LIMIT 1').get(String(id));
      if (hasEvents) {
        const err = new Error('Cannot delete a device that still has linked adms_events records. Delete those events first or disable the device.');
        err.statusCode = 409;
        throw err;
      }
      db.prepare('DELETE FROM push_comm_keys WHERE device_id = ?').run(String(id));
    }

    this.connection.runInTransaction((txDb) => {
      txDb.prepare(`DELETE FROM "${name}" WHERE "${spec.primaryKey}" = ?`).run(String(id));

      const linkedEventId =
        name === 'virtual_attendance_events'
          ? existing.gateway_event_id
          : name === 'adms_events'
            ? existing.id
            : null;

      if (linkedEventId) {
        txDb.prepare('DELETE FROM mock_ping_deliveries WHERE gateway_event_id = ?').run(linkedEventId);
        txDb.prepare('DELETE FROM communication_logs WHERE event_id = ?').run(linkedEventId);
        txDb.prepare('DELETE FROM virtual_comm_logs WHERE gateway_event_id = ?').run(linkedEventId);
        if (name === 'virtual_attendance_events') {
          txDb
            .prepare("DELETE FROM adms_events WHERE id = ? AND event_origin = 'simulated'")
            .run(linkedEventId);
        } else if (name === 'adms_events') {
          txDb
            .prepare('DELETE FROM virtual_attendance_events WHERE gateway_event_id = ?')
            .run(linkedEventId);
        }
        txDb
          .prepare(
            'UPDATE devices SET last_received_event_id = NULL WHERE last_received_event_id = ?'
          )
          .run(linkedEventId);
      }
    });

    this.emit('data_updated', { table: name, id: String(id), action: 'deleted' });
    return { deleted: true, table: name, id: String(id) };
  }

  exportDataTableJson(tableName) {
    const { name, spec } = this._getAllowedTableSpec(tableName);
    const db = this.connection.getInstance();
    const selectCols = spec.columns.map((c) => `"${c}"`).join(', ');
    const rows = db
      .prepare(`SELECT ${selectCols} FROM "${name}" ORDER BY ${spec.orderBy} LIMIT 1000`)
      .all();
    return {
      table: name,
      exportedAt: new Date().toISOString(),
      count: rows.length,
      rows,
    };
  }
}

module.exports = {
  COMMAND_CATALOG,
  DATA_EXPLORER_TABLES,
  GatewayOperationsService,
};
