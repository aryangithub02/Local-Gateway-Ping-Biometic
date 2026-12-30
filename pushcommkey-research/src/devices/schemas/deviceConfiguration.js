'use strict';

const net = require('net');

const DEVICE_PROTOCOLS = Object.freeze({
  ADMS: 'adms',
  TCP: 'tcp',
  UNKNOWN: 'unknown',
});

const SUPPORTED_REGISTRATION_PROTOCOLS = Object.freeze([
  DEVICE_PROTOCOLS.ADMS,
  DEVICE_PROTOCOLS.TCP,
  DEVICE_PROTOCOLS.UNKNOWN,
]);

const DEVICE_STATUSES = Object.freeze({
  ENABLED: 'ENABLED',
  DISABLED: 'DISABLED',
});

const DEVICE_CAPABILITIES = Object.freeze({
  ADMS_PUSH: 'ADMS_PUSH',
  TCP_PULL: 'TCP_PULL',
  WIFI_CONNECTIVITY: 'WIFI_CONNECTIVITY',
  DEVICE_AUTHENTICATION: 'DEVICE_AUTHENTICATION',
  ATTENDANCE_LOG_UPLOAD: 'ATTENDANCE_LOG_UPLOAD',
  COMMAND_POLLING: 'COMMAND_POLLING',
});

const FORBIDDEN_SECRET_FIELDS = new Set([
  'pushcommkey',
  'push_comm_key',
  'push-comm-key',
  'commkey',
  'comm_key',
  'password',
  'passwd',
  'secret',
  'token',
  'apitoken',
  'api_token',
  'keyhash',
  'key_hash',
  'keysalt',
  'key_salt',
]);

const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;

function isValidHost(host) {
  if (typeof host !== 'string') {
    return false;
  }
  const trimmed = host.trim();
  if (trimmed === '') {
    return false;
  }
  if (net.isIP(trimmed) !== 0) {
    return true;
  }
  return HOSTNAME_PATTERN.test(trimmed);
}

function isValidPort(port) {
  if (typeof port === 'number') {
    return Number.isInteger(port) && port >= 1 && port <= 65535;
  }
  if (typeof port === 'string' && /^\d+$/.test(port.trim())) {
    const parsed = Number.parseInt(port.trim(), 10);
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535;
  }
  return false;
}

function assertNoSecretFields(obj, prefix = 'device') {
  if (!obj || typeof obj !== 'object') {
    return;
  }
  for (const [key, value] of Object.entries(obj)) {
    if (FORBIDDEN_SECRET_FIELDS.has(key.toLowerCase())) {
      throw new Error(
        `Device configuration must not contain plaintext credential field "${prefix}.${key}". Use a non-secret authConfigRef instead.`
      );
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      assertNoSecretFields(value, `${prefix}.${key}`);
    }
  }
}

function toOptionalString(value) {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = String(value).trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * Validate per-device registration and network configuration.
 * - Rejects unsupported protocols and plaintext credentials.
 * - Does not require a static IP for ADMS devices (supports DHCP / reservation).
 * - Requires valid host and port for direct TCP protocol configurations.
 */
function validateDeviceConfiguration(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Device configuration must be a plain object.');
  }

  assertNoSecretFields(input);

  const serialNumber = toOptionalString(input.serialNumber);
  if (!serialNumber) {
    throw new Error('Device configuration requires a non-empty serialNumber.');
  }
  if (serialNumber.length > 128) {
    throw new Error('Device serialNumber exceeds maximum length (128 characters).');
  }

  // Default deviceId to serialNumber for seamless compatibility with Phase 2 key storage.
  const deviceId = toOptionalString(input.deviceId) || serialNumber;
  if (deviceId.length > 128) {
    throw new Error('Device deviceId exceeds maximum length (128 characters).');
  }

  const protocol = (toOptionalString(input.protocol) || DEVICE_PROTOCOLS.UNKNOWN).toLowerCase();
  if (!SUPPORTED_REGISTRATION_PROTOCOLS.includes(protocol)) {
    throw new Error(
      `Unsupported device protocol "${protocol}". Expected one of: ${SUPPORTED_REGISTRATION_PROTOCOLS.join(', ')}.`
    );
  }

  const registrationStatus = (
    toOptionalString(input.registrationStatus) || DEVICE_STATUSES.ENABLED
  ).toUpperCase();
  if (!Object.values(DEVICE_STATUSES).includes(registrationStatus)) {
    throw new Error(
      `Invalid registrationStatus "${registrationStatus}". Expected ENABLED or DISABLED.`
    );
  }

  const rawNet = input.networkConfig && typeof input.networkConfig === 'object' ? input.networkConfig : {};
  const host = toOptionalString(rawNet.host ?? input.host);
  const rawPort = rawNet.port ?? input.port;
  const rawTimeout = rawNet.connectionTimeoutMs ?? input.connectionTimeoutMs;
  const dhcpReservation =
    rawNet.dhcpReservation !== undefined ? Boolean(rawNet.dhcpReservation) : null;

  let port = null;
  if (rawPort !== undefined && rawPort !== null && String(rawPort).trim() !== '') {
    if (!isValidPort(rawPort)) {
      throw new Error(`Invalid device port "${rawPort}". Expected an integer between 1 and 65535.`);
    }
    port = Number.parseInt(String(rawPort).trim(), 10);
  }

  if (host !== null && !isValidHost(host)) {
    throw new Error(`Invalid device host "${host}". Expected a valid IP address or hostname.`);
  }

  let connectionTimeoutMs = null;
  if (rawTimeout !== undefined && rawTimeout !== null && String(rawTimeout).trim() !== '') {
    const parsedTimeout = Number.parseInt(String(rawTimeout).trim(), 10);
    if (!Number.isInteger(parsedTimeout) || parsedTimeout < 100 || parsedTimeout > 120000) {
      throw new Error(
        `Invalid connectionTimeoutMs "${rawTimeout}". Expected an integer between 100 and 120000.`
      );
    }
    connectionTimeoutMs = parsedTimeout;
  }

  // TCP direct connections require explicit host and port (never assume port 4370).
  if (protocol === DEVICE_PROTOCOLS.TCP) {
    if (!host) {
      throw new Error('TCP device configuration requires a valid host/IP address.');
    }
    if (port === null) {
      throw new Error('TCP device configuration requires an explicit port (1-65535).');
    }
  }

  return {
    deviceId,
    displayName: toOptionalString(input.displayName)
      ? toOptionalString(input.displayName).slice(0, 128)
      : null,
    serialNumber,
    manufacturer: toOptionalString(input.manufacturer),
    model: toOptionalString(input.model),
    firmwareVersion: toOptionalString(input.firmwareVersion),
    protocol,
    networkConfig: {
      host,
      port,
      dhcpReservation,
      connectionTimeoutMs,
    },
    registrationStatus,
    authConfigRef: toOptionalString(input.authConfigRef),
  };
}

/**
 * Parse optional single-device configuration from environment variables (non-secret).
 * Returns null if neither DEVICE_SERIAL nor DEVICE_ID is provided.
 */
function parseDeviceEnvConfig(env = process.env) {
  const serialNumber = toOptionalString(env.DEVICE_SERIAL);
  const deviceId = toOptionalString(env.DEVICE_ID);
  if (!serialNumber && !deviceId) {
    return null;
  }

  const rawEnabled = env.DEVICE_ENABLED;
  let registrationStatus = DEVICE_STATUSES.ENABLED;
  if (rawEnabled !== undefined && String(rawEnabled).trim() !== '') {
    const norm = String(rawEnabled).trim().toLowerCase();
    if (norm === 'false' || norm === '0' || norm === 'no') {
      registrationStatus = DEVICE_STATUSES.DISABLED;
    } else if (norm !== 'true' && norm !== '1' && norm !== 'yes') {
      throw new Error(`Invalid DEVICE_ENABLED value "${rawEnabled}". Expected true or false.`);
    }
  }

  return validateDeviceConfiguration({
    deviceId: deviceId || serialNumber,
    serialNumber: serialNumber || deviceId,
    model: env.DEVICE_MODEL,
    protocol: env.DEVICE_PROTOCOL || DEVICE_PROTOCOLS.UNKNOWN,
    host: env.DEVICE_HOST,
    port: env.DEVICE_PORT,
    connectionTimeoutMs: env.DEVICE_CONNECTION_TIMEOUT_MS,
    registrationStatus,
  });
}

module.exports = {
  DEVICE_PROTOCOLS,
  SUPPORTED_REGISTRATION_PROTOCOLS,
  DEVICE_STATUSES,
  DEVICE_CAPABILITIES,
  isValidHost,
  isValidPort,
  validateDeviceConfiguration,
  parseDeviceEnvConfig,
};
