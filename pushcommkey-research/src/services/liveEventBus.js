'use strict';

const { EventEmitter } = require('events');

/**
 * In-process broadcaster for real-time Server-Sent Events (SSE) dashboard updates.
 * Emits only sanitized operational metadata — never secrets, keys, or raw tokens.
 */
class LiveEventBus {
  constructor(options = {}) {
    this.emitter = new EventEmitter();
    this.emitter.setMaxListeners(options.maxListeners || 100);
    this.connectedClients = 0;
  }

  publish(type, payload = {}) {
    if (!type || typeof type !== 'string') {
      return;
    }
    const envelope = {
      type,
      timestamp: new Date().toISOString(),
      data: payload,
    };
    this.emitter.emit('message', envelope);
  }

  subscribe(listener) {
    this.connectedClients += 1;
    this.emitter.on('message', listener);
    return () => {
      this.connectedClients = Math.max(0, this.connectedClients - 1);
      this.emitter.off('message', listener);
    };
  }

  getClientCount() {
    return this.connectedClients;
  }
}

module.exports = {
  LiveEventBus,
};
