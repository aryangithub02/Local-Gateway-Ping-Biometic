'use strict';

const AUTH_ERROR_CODES = Object.freeze({
  MISSING_CREDENTIAL: 'MISSING_CREDENTIAL',
  MALFORMED_CREDENTIAL: 'MALFORMED_CREDENTIAL',
  INVALID_CREDENTIAL: 'INVALID_CREDENTIAL',
  UNKNOWN_DEVICE: 'UNKNOWN_DEVICE',
  REVOKED_CREDENTIAL: 'REVOKED_CREDENTIAL',
  ROTATED_CREDENTIAL: 'ROTATED_CREDENTIAL',
  EXTRACTION_FAILED: 'EXTRACTION_FAILED',
  AUTH_SERVICE_ERROR: 'AUTH_SERVICE_ERROR',
});

// Temporary HTTP status codes & controlled response messages.
// Protocol-specific eSSL ADMS rejection responses will be adapted once verified on target hardware.
const ERROR_DEFINITIONS = Object.freeze({
  [AUTH_ERROR_CODES.MISSING_CREDENTIAL]: {
    statusCode: 401,
    error: 'Unauthorized',
    message: 'Authentication credential is required.',
    exposeInProduction: true,
  },
  [AUTH_ERROR_CODES.MALFORMED_CREDENTIAL]: {
    statusCode: 400,
    error: 'Bad Request',
    message: 'Authentication credential is malformed.',
    exposeInProduction: true,
  },
  [AUTH_ERROR_CODES.INVALID_CREDENTIAL]: {
    statusCode: 401,
    error: 'Unauthorized',
    message: 'Authentication failed.',
    exposeInProduction: false,
  },
  [AUTH_ERROR_CODES.UNKNOWN_DEVICE]: {
    statusCode: 401,
    error: 'Unauthorized',
    message: 'Authentication failed.',
    exposeInProduction: false,
  },
  [AUTH_ERROR_CODES.REVOKED_CREDENTIAL]: {
    statusCode: 403,
    error: 'Forbidden',
    message: 'Authentication credential has been revoked.',
    exposeInProduction: false,
  },
  [AUTH_ERROR_CODES.ROTATED_CREDENTIAL]: {
    statusCode: 403,
    error: 'Forbidden',
    message: 'Authentication credential has been rotated.',
    exposeInProduction: false,
  },
  [AUTH_ERROR_CODES.EXTRACTION_FAILED]: {
    statusCode: 400,
    error: 'Bad Request',
    message: 'Unable to extract authentication credential from request.',
    exposeInProduction: true,
  },
  [AUTH_ERROR_CODES.AUTH_SERVICE_ERROR]: {
    statusCode: 500,
    error: 'Internal Server Error',
    message: 'Authentication service is temporarily unavailable.',
    exposeInProduction: true,
  },
});

class AuthenticationError extends Error {
  constructor(code, internalDetail) {
    const resolvedCode = ERROR_DEFINITIONS[code] ? code : AUTH_ERROR_CODES.AUTH_SERVICE_ERROR;
    const definition = ERROR_DEFINITIONS[resolvedCode];
    super(internalDetail || definition.message);
    this.name = 'AuthenticationError';
    this.code = resolvedCode;
    this.statusCode = definition.statusCode;
    this.httpError = definition.error;
    this.publicMessage = definition.message;
  }
}

function buildAuthFailureResponse(error, options = {}) {
  const exposeFailureReasons = options.exposeFailureReasons === true;
  const authError =
    error instanceof AuthenticationError
      ? error
      : new AuthenticationError(AUTH_ERROR_CODES.AUTH_SERVICE_ERROR);

  const definition = ERROR_DEFINITIONS[authError.code] || ERROR_DEFINITIONS[AUTH_ERROR_CODES.AUTH_SERVICE_ERROR];

  // In hardened mode (e.g. production), avoid letting callers enumerate unknown devices or key states.
  if (!exposeFailureReasons && !definition.exposeInProduction) {
    return {
      statusCode: 401,
      body: {
        error: 'Unauthorized',
        code: 'AUTHENTICATION_FAILED',
        message: 'Authentication failed.',
        diagnostic: true,
        note: 'Temporary Phase 2 authentication response; adapt to confirmed eSSL ADMS protocol expectations later.',
      },
    };
  }

  return {
    statusCode: definition.statusCode,
    body: {
      error: definition.error,
      code: authError.code,
      message: definition.message,
      diagnostic: true,
      note: 'Temporary Phase 2 authentication response; adapt to confirmed eSSL ADMS protocol expectations later.',
    },
  };
}

module.exports = {
  AUTH_ERROR_CODES,
  ERROR_DEFINITIONS,
  AuthenticationError,
  buildAuthFailureResponse,
};
