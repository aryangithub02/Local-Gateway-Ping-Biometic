'use strict';

/**
 * Abstract credential extractor interface.
 *
 * Authentication middleware depends ONLY on this contract so future eSSL protocol
 * extractors (header, query parameter, request body, or hybrid) can be plugged in
 * without modifying authentication middleware or ADMS route handlers.
 */
class BaseCredentialExtractor {
  constructor(name) {
    this.name = name || 'base';
  }

  /**
   * Extract a raw credential from an Express request without logging it.
   *
   * Expected return shape:
   * - { present: false, credential: null, source: string }
   * - { present: true, credential: string, source: string }
   *
   * Implementations may throw AuthenticationError (e.g. MALFORMED_CREDENTIAL or EXTRACTION_FAILED).
   */
  extract(_req) {
    throw new Error('BaseCredentialExtractor.extract() must be implemented by a concrete strategy.');
  }
}

const extractorRegistry = new Map();

function registerCredentialExtractor(strategyName, factory) {
  if (typeof strategyName !== 'string' || strategyName.trim() === '') {
    throw new Error('Strategy name must be a non-empty string.');
  }
  if (typeof factory !== 'function') {
    throw new Error(`Factory for credential extractor "${strategyName}" must be a function.`);
  }
  extractorRegistry.set(strategyName.trim().toLowerCase(), factory);
}

function createCredentialExtractor(strategyName, options = {}) {
  const normalized = (strategyName || '').trim().toLowerCase();
  const factory = extractorRegistry.get(normalized);
  if (!factory) {
    throw new Error(
      `Unknown credential extractor strategy "${strategyName}". Registered strategies: ${
        Array.from(extractorRegistry.keys()).join(', ') || '(none)'
      }`
    );
  }
  return factory(options);
}

module.exports = {
  BaseCredentialExtractor,
  registerCredentialExtractor,
  createCredentialExtractor,
};
