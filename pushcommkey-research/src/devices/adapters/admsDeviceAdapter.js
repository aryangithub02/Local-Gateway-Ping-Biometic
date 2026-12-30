'use strict';

const { BaseDeviceAdapter } = require('../deviceAdapter');
const {
  DEVICE_PROTOCOLS,
  DEVICE_STATUSES,
  DEVICE_CAPABILITIES,
} = require('../schemas/deviceConfiguration');
const {
  extractDeviceSerial,
  sanitizeUrlForLogging,
} = require('../../middleware/requestLogger');

/**
 * ADMS HTTP push device adapter integrating with the existing `/iclock/*` routes.
 *
 * NOTE:
 * Physical compatibility with specific eSSL models (e.g. WL20 WiFi, K30 Pro) and
 * exact PushCommKey transport details remain UNKNOWN until verified against real hardware.
 * This adapter handles device identification, registration association, disabled-device
 * rejection, metadata extraction, and delegation to the central EventParserRegistry.
 */
class AdmsDeviceAdapter extends BaseDeviceAdapter {
  constructor(options = {}) {
    super({
      protocol: DEVICE_PROTOCOLS.ADMS,
      // Marked UNKNOWN until verified with physical target hardware captures.
      verificationStatus: options.verificationStatus || 'UNKNOWN',
      capabilities: [
        DEVICE_CAPABILITIES.ADMS_PUSH,
        DEVICE_CAPABILITIES.ATTENDANCE_LOG_UPLOAD,
        DEVICE_CAPABILITIES.COMMAND_POLLING,
      ],
    });
    this.parserRegistry = options.parserRegistry || null;
  }

  identifyDevice(req) {
    if (req && req.authContext && req.authContext.deviceId) {
      return {
        deviceSerial: req.authContext.deviceId,
        source: 'authContext',
      };
    }
    if (req && req.diagnosticContext && req.diagnosticContext.deviceSerial) {
      return {
        deviceSerial: req.diagnosticContext.deviceSerial,
        source: 'diagnosticContext',
      };
    }
    return {
      deviceSerial: extractDeviceSerial(req ? req.query : null),
      source: 'query',
    };
  }

  /**
   * Validate registered-device association WITHOUT treating device serial as authentication.
   * Authentication MUST still be enforced by the shared Phase 2 authentication middleware.
   */
  validateDeviceRequest({ req, deviceRegistrationService } = {}) {
    const identified = this.identifyDevice(req);
    const serial = identified.deviceSerial;

    if (!serial) {
      return {
        allowed: true,
        registered: false,
        device: null,
        deviceSerial: null,
        reasonCode: 'SERIAL_NOT_PROVIDED',
      };
    }

    if (!deviceRegistrationService) {
      return {
        allowed: true,
        registered: false,
        device: null,
        deviceSerial: serial,
        reasonCode: 'REGISTRY_UNAVAILABLE',
      };
    }

    const device = deviceRegistrationService.getDeviceBySerial(serial);
    if (!device) {
      return {
        allowed: true,
        registered: false,
        device: null,
        deviceSerial: serial,
        reasonCode: 'UNREGISTERED_DEVICE',
      };
    }

    if (device.registrationStatus === DEVICE_STATUSES.DISABLED) {
      return {
        allowed: false,
        statusCode: 403,
        code: 'DEVICE_DISABLED',
        message: 'Device is disabled and cannot submit accepted events.',
        registered: true,
        device,
        deviceSerial: serial,
      };
    }

    return {
      allowed: true,
      registered: true,
      device,
      deviceSerial: serial,
      reasonCode: 'REGISTERED_ENABLED',
    };
  }

  extractDeviceMetadata(req) {
    const identified = this.identifyDevice(req);
    const rawBody = req ? req.body : null;
    let bodyType = 'empty';
    let bodyBytes = 0;

    if (typeof rawBody === 'string' && rawBody.length > 0) {
      bodyType = 'text';
      bodyBytes = Buffer.byteLength(rawBody, 'utf8');
    } else if (Buffer.isBuffer(rawBody) && rawBody.length > 0) {
      bodyType = 'buffer';
      bodyBytes = rawBody.length;
    } else if (rawBody && typeof rawBody === 'object' && Object.keys(rawBody).length > 0) {
      bodyType = 'object';
      bodyBytes = Buffer.byteLength(JSON.stringify(rawBody), 'utf8');
    }

    const query = (req && req.query) || {};
    return {
      requestId: req && req.diagnosticContext ? req.diagnosticContext.requestId : null,
      protocol: this.protocol,
      method: req ? req.method : 'UNKNOWN',
      url: sanitizeUrlForLogging((req && (req.originalUrl || req.url)) || '/'),
      deviceSerial: identified.deviceSerial,
      table: query.table ? String(query.table) : null,
      stamp: query.Stamp ? String(query.Stamp) : null,
      bodyType,
      bodyBytes,
    };
  }

  parseDevicePayload(event) {
    if (!this.parserRegistry || typeof this.parserRegistry.parse !== 'function') {
      throw new Error('AdmsDeviceAdapter requires a central EventParserRegistry to parse payloads.');
    }
    return this.parserRegistry.parse(event);
  }

  normalizeAttendanceRecords(parseResult) {
    if (!parseResult || !parseResult.ok) {
      return [];
    }
    return Array.isArray(parseResult.normalizedEvents) ? parseResult.normalizedEvents : [];
  }
}

module.exports = {
  AdmsDeviceAdapter,
};
