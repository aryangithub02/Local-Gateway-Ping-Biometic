'use strict';

const {
  AUTH_ERROR_CODES,
  AuthenticationError,
  buildAuthFailureResponse,
} = require('../utils/authenticationErrors');
const { extractDeviceSerial, sanitizeUrlForLogging } = require('./requestLogger');

function defaultAuthEventLogger(event) {
  try {
    console.log(JSON.stringify(event));
  } catch (error) {
    console.error(`[AUTH_LOG_ERROR] Failed to write auth event log: ${error.message}`);
  }
}

/**
 * Shared ADMS authentication middleware.
 *
 * Executes strictly before ADMS route handlers.
 * Never logs raw credential values.
 */
function createAuthenticationMiddleware(options = {}) {
  const {
    enabled = false,
    isProduction = false,
    extractor,
    keyManagementService,
    exposeFailureReasons = false,
    logEvents = true,
    onAuthEvent = defaultAuthEventLogger,
  } = options;

  if (isProduction && !enabled) {
    throw new Error('Authentication middleware cannot be disabled in production mode.');
  }

  if (enabled) {
    if (!extractor || typeof extractor.extract !== 'function') {
      throw new Error('Authentication middleware requires a valid credential extractor when enabled.');
    }
    if (
      !keyManagementService ||
      typeof keyManagementService.validateCredential !== 'function'
    ) {
      throw new Error(
        'Authentication middleware requires a valid keyManagementService when enabled.'
      );
    }
  }

  function emitEvent(req, details) {
    if (!logEvents) {
      return;
    }

    const event = {
      event: 'ADMS_AUTH_RESULT',
      timestamp: new Date().toISOString(),
      method: req.method,
      endpoint: req.baseUrl ? `${req.baseUrl}${req.path}` : req.path,
      url: sanitizeUrlForLogging(req.originalUrl || req.url),
      deviceId: details.deviceId || null,
      extractor: extractor ? extractor.name : null,
      outcome: details.outcome,
      reasonCode: details.reasonCode || null,
      keyId: details.keyId || null,
      keyVersion: details.keyVersion || null,
    };

    try {
      onAuthEvent(event);
    } catch (error) {
      console.error(`[AUTH_LOG_ERROR] Auth event hook failed: ${error.message}`);
    }
  }

  function sendFailure(req, res, authError, deviceId) {
    if (req.diagnosticContext) {
      req.diagnosticContext.authOutcome = 'rejected';
      req.diagnosticContext.errorCategory = authError.code || 'AUTH_REJECTED';
    }
    emitEvent(req, {
      deviceId,
      outcome: 'REJECTED',
      reasonCode: authError.code,
    });

    const failure = buildAuthFailureResponse(authError, { exposeFailureReasons });
    return res.status(failure.statusCode).json(failure.body);
  }

  return async function authenticateAdmsRequest(req, res, next) {
    // Development-only bypass; guarded above & in config.js so production cannot disable auth.
    if (!enabled) {
      req.authContext = {
        authenticated: false,
        mode: 'disabled',
        deviceId: extractDeviceSerial(req.query),
      };
      if (req.diagnosticContext) {
        req.diagnosticContext.authOutcome = 'bypassed_dev';
      }
      emitEvent(req, {
        deviceId: req.authContext.deviceId,
        outcome: 'SKIPPED',
        reasonCode: 'AUTH_DISABLED_DEV',
      });
      return next();
    }

    // 1. Identify device using available request information.
    const deviceId =
      (req.diagnosticContext && req.diagnosticContext.deviceSerial) ||
      extractDeviceSerial(req.query);

    let extracted;
    try {
      // 2. Extract credential through the configured pluggable extractor.
      extracted = extractor.extract(req);
    } catch (error) {
      const authError =
        error instanceof AuthenticationError
          ? error
          : new AuthenticationError(AUTH_ERROR_CODES.EXTRACTION_FAILED);
      return sendFailure(req, res, authError, deviceId);
    }

    if (!extracted || !extracted.present) {
      return sendFailure(
        req,
        res,
        new AuthenticationError(AUTH_ERROR_CODES.MISSING_CREDENTIAL),
        deviceId
      );
    }

    // 3. Validate credential against the key management service.
    let validation;
    try {
      validation = await keyManagementService.validateCredential(deviceId, extracted.credential);
    } catch (error) {
      console.error(
        `[AUTH_ERROR] Key validation service failed for ${req.method} ${sanitizeUrlForLogging(
          req.originalUrl || req.url
        )}: ${error.message}`
      );
      return sendFailure(
        req,
        res,
        new AuthenticationError(AUTH_ERROR_CODES.AUTH_SERVICE_ERROR),
        deviceId
      );
    }

    // 4. Reject invalid, unknown, malformed, rotated, or revoked credentials.
    if (!validation || !validation.valid) {
      const reasonCode =
        validation && validation.reasonCode
          ? validation.reasonCode
          : AUTH_ERROR_CODES.INVALID_CREDENTIAL;
      return sendFailure(req, res, new AuthenticationError(reasonCode), deviceId);
    }

    // 5. Attach sanitized authentication context and proceed to ADMS handler.
    req.authContext = {
      authenticated: true,
      mode: 'enforced',
      deviceId: validation.deviceId,
      keyId: validation.keyId,
      keyVersion: validation.version,
      keyStatus: validation.status,
      extractor: extractor.name,
      credentialSource: extracted.source,
    };

    if (req.diagnosticContext) {
      req.diagnosticContext.authOutcome = 'authenticated';
    }
    emitEvent(req, {
      deviceId: validation.deviceId,
      outcome: 'ACCEPTED',
      reasonCode: 'VALID_CREDENTIAL',
      keyId: validation.keyId,
      keyVersion: validation.version,
    });

    return next();
  };
}

module.exports = {
  createAuthenticationMiddleware,
};
