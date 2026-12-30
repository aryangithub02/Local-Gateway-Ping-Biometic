'use strict';

const { AUTH_ERROR_CODES, AuthenticationError } = require('../../utils/authenticationErrors');
const {
  BaseCredentialExtractor,
  registerCredentialExtractor,
} = require('./credentialExtractor');

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

/**
 * DEVELOPMENT-ONLY credential extractor for simulated HTTP testing.
 *
 * IMPORTANT:
 * This extractor does NOT represent a verified eSSL PushCommKey wire format.
 * Do not assume the physical device sends credentials using these header, query, or body names.
 * Replace or register a protocol-specific extractor once physical hardware verification completes.
 */
class DevelopmentCredentialExtractor extends BaseCredentialExtractor {
  constructor(options = {}) {
    super('development');
    this.source = (options.source || 'header').trim().toLowerCase();
    this.headerName = (options.headerName || 'x-dev-pushcommkey').trim().toLowerCase();
    this.queryParam = (options.queryParam || 'dev_pushcommkey').trim();
    this.bodyField = (options.bodyField || 'dev_pushcommkey').trim();
    this.maxCredentialLength = Number.isInteger(options.maxCredentialLength)
      ? options.maxCredentialLength
      : 256;

    if (!['header', 'query', 'body'].includes(this.source)) {
      throw new Error(
        `Invalid development extractor source "${this.source}". Expected header, query, or body.`
      );
    }
  }

  validateValue(value, sourceLabel) {
    if (Array.isArray(value)) {
      throw new AuthenticationError(
        AUTH_ERROR_CODES.MALFORMED_CREDENTIAL,
        `Multiple credential values supplied via ${sourceLabel}.`
      );
    }

    if (typeof value !== 'string') {
      throw new AuthenticationError(
        AUTH_ERROR_CODES.MALFORMED_CREDENTIAL,
        `Non-string credential value supplied via ${sourceLabel}.`
      );
    }

    if (value.trim().length === 0) {
      return { present: false, credential: null, source: sourceLabel };
    }

    if (value.length > this.maxCredentialLength || CONTROL_CHAR_PATTERN.test(value)) {
      throw new AuthenticationError(
        AUTH_ERROR_CODES.MALFORMED_CREDENTIAL,
        `Credential supplied via ${sourceLabel} violates format constraints.`
      );
    }

    return {
      present: true,
      credential: value.trim(),
      source: sourceLabel,
    };
  }

  extract(req) {
    if (!req || typeof req !== 'object') {
      throw new AuthenticationError(
        AUTH_ERROR_CODES.EXTRACTION_FAILED,
        'Invalid request object passed to credential extractor.'
      );
    }

    if (this.source === 'header') {
      const headers = req.headers && typeof req.headers === 'object' ? req.headers : {};
      if (!Object.prototype.hasOwnProperty.call(headers, this.headerName)) {
        return { present: false, credential: null, source: `header:${this.headerName}` };
      }
      return this.validateValue(headers[this.headerName], `header:${this.headerName}`);
    }

    if (this.source === 'query') {
      const query = req.query && typeof req.query === 'object' ? req.query : {};
      if (!Object.prototype.hasOwnProperty.call(query, this.queryParam)) {
        return { present: false, credential: null, source: `query:${this.queryParam}` };
      }
      return this.validateValue(query[this.queryParam], `query:${this.queryParam}`);
    }

    // Body extraction supports object payloads (JSON / URL-encoded) only.
    const body = req.body;
    if (!body || typeof body !== 'object' || Buffer.isBuffer(body) || Array.isArray(body)) {
      return { present: false, credential: null, source: `body:${this.bodyField}` };
    }
    if (!Object.prototype.hasOwnProperty.call(body, this.bodyField)) {
      return { present: false, credential: null, source: `body:${this.bodyField}` };
    }
    return this.validateValue(body[this.bodyField], `body:${this.bodyField}`);
  }
}

registerCredentialExtractor('development', (options) => new DevelopmentCredentialExtractor(options));

module.exports = {
  DevelopmentCredentialExtractor,
};
