'use strict';

const { EventParserRegistry } = require('../../parsers/eventParser');
const { SyntheticDevEventParser } = require('../../parsers/syntheticDevParser');

/**
 * Helpers for registering protocol- or model-specific parsers into the EXISTING
 * central EventParserRegistry (avoiding duplicate parser registries).
 *
 * NOTE:
 * No eSSL-specific production parser is registered yet because physical device payload
 * captures have not been verified. Only the deterministic SyntheticDevEventParser is
 * registered by default for automated tests and synthetic fixtures.
 */
function registerDeviceParser(eventParserRegistry, parser, metadata = {}) {
  if (!eventParserRegistry || typeof eventParserRegistry.register !== 'function') {
    throw new Error('registerDeviceParser requires a valid EventParserRegistry instance.');
  }
  if (!parser || typeof parser.canParse !== 'function' || typeof parser.parse !== 'function') {
    throw new Error('Device parser must implement canParse(event) and parse(event).');
  }

  if (metadata && typeof metadata === 'object') {
    parser.deviceMetadata = {
      protocol: metadata.protocol ? String(metadata.protocol).trim().toLowerCase() : null,
      manufacturer: metadata.manufacturer ? String(metadata.manufacturer).trim() : null,
      model: metadata.model ? String(metadata.model).trim() : null,
      verificationStatus: metadata.verificationStatus || 'UNKNOWN',
    };
  }

  return eventParserRegistry.register(parser);
}

function createDefaultEventParserRegistry() {
  const registry = new EventParserRegistry();
  registerDeviceParser(registry, new SyntheticDevEventParser(), {
    protocol: 'synthetic',
    manufacturer: 'synthetic',
    model: 'dev-fixture-v1',
    verificationStatus: 'VERIFIED_SYNTHETIC_ONLY',
  });
  return registry;
}

module.exports = {
  registerDeviceParser,
  createDefaultEventParserRegistry,
};
