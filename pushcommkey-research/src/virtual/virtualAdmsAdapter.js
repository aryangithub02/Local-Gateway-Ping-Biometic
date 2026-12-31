'use strict';

const { redactHeaders } = require('../middleware/requestLogger');

const ALLOWED_GATEWAY_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * Validate gateway target host and port so the virtual terminal only initiates HTTP requests
 * to the local gateway instance (prevents SSRF to arbitrary external or cloud metadata hosts).
 */
function buildGatewayBaseUrl(host, port, extraAllowedHosts = []) {
  const normalizedHost = String(host || '127.0.0.1').trim().toLowerCase();
  const allowed = new Set(ALLOWED_GATEWAY_HOSTS);
  for (const h of extraAllowedHosts) {
    if (h) {
      allowed.add(String(h).trim().toLowerCase());
    }
  }
  if (!allowed.has(normalizedHost)) {
    throw new Error(
      `Gateway host "${host}" is not allowed in local simulation mode. Use 127.0.0.1 or localhost.`
    );
  }
  const parsedPort = Number.parseInt(String(port), 10);
  if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    throw new Error(`Invalid gateway port "${port}". Expected an integer between 1 and 65535.`);
  }
  const formattedHost = normalizedHost.includes(':') && !normalizedHost.startsWith('[')
    ? `[${normalizedHost}]`
    : normalizedHost;
  return `http://${formattedHost}:${parsedPort}`;
}

const LOCAL_WALL_CLOCK_PATTERN = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/;

function formatSyntheticTimestamp(rawTimestamp) {
  if (typeof rawTimestamp === 'string') {
    const trimmed = rawTimestamp.trim();
    const wallClockMatch = LOCAL_WALL_CLOCK_PATTERN.exec(trimmed);
    if (wallClockMatch) {
      return `${wallClockMatch[1]} ${wallClockMatch[2]}:${wallClockMatch[3] || '00'}`;
    }
  }
  const date = rawTimestamp ? new Date(rawTimestamp) : new Date();
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid attendance timestamp "${rawTimestamp}".`);
  }
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * Modular Synthetic ADMS communication adapter for the Virtual eSSL K30 Pro terminal.
 *
 * IMPORTANT:
 * - Implements an explicitly labelled synthetic ADMS simulation (`synthetic-adms`).
 * - The physical eSSL K30 Pro hardware protocol, PushCommKey format, endpoints, and command
 *   set remain UNKNOWN until verified against physical hardware or vendor documentation.
 * - Designed as a swappable adapter so a verified physical protocol can replace it later.
 */
class VirtualAdmsAdapter {
  constructor(options = {}) {
    this.protocolMode = 'synthetic-adms';
    this.hardwareProtocolStatus = 'UNKNOWN';
    this.authHeaderName = (options.authHeaderName || 'x-dev-pushcommkey').trim().toLowerCase();
    this.fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : global.fetch;
    this.defaultTimeoutMs =
      Number.isInteger(options.defaultTimeoutMs) && options.defaultTimeoutMs > 0
        ? options.defaultTimeoutMs
        : 4000;
    this.extraAllowedHosts = Array.isArray(options.extraAllowedHosts)
      ? options.extraAllowedHosts
      : [];
  }

  getAdapterInfo() {
    return {
      protocolMode: this.protocolMode,
      label: 'Synthetic ADMS (Unverified K30 Pro Simulation)',
      hardwareProtocolStatus: this.hardwareProtocolStatus,
      endpoints: [
        'POST /iclock/cdata',
        'GET /iclock/getrequest',
        'POST /iclock/devicecmd',
      ],
    };
  }

  buildAttendancePayload({ employeeId, timestamp, direction }) {
    const formattedTs = formatSyntheticTimestamp(timestamp);
    const statusCode = String(direction || 'IN').toUpperCase() === 'OUT' ? '1' : '0';
    // Tab-delimited ATTLOG format:
    // employeeUserId \t YYYY-MM-DD HH:mm:ss \t statusCode(0=IN,1=OUT) \t verifyMode(1) \t workCode(0)
    return `${String(employeeId).trim()}\t${formattedTs}\t${statusCode}\t1\t0`;
  }

  async sendHttpRequest({
    gatewayHost,
    gatewayPort,
    method,
    endpoint,
    query = {},
    headers = {},
    body = null,
    networkFault = 'NONE',
    timeoutMs = null,
    retries = 0,
    retryDelayMs = 150,
  }) {
    const baseUrl = buildGatewayBaseUrl(gatewayHost, gatewayPort, this.extraAllowedHosts);
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') {
        qs.set(k, String(v));
      }
    }
    const queryString = qs.toString();
    const fullEndpoint = queryString ? `${endpoint}?${queryString}` : endpoint;
    const url = `${baseUrl}${fullEndpoint}`;

    const sanitizedHeaders = redactHeaders(headers);

    // Simulated Wi-Fi disconnection stops outbound HTTP before leaving the virtual terminal.
    if (networkFault === 'WIFI_DISCONNECTED') {
      return {
        ok: false,
        method,
        endpoint: fullEndpoint,
        destination: `${gatewayHost}:${gatewayPort}`,
        requestHeaders: sanitizedHeaders,
        requestPayload: body,
        responseStatus: null,
        responseBody: null,
        durationMs: 0,
        errorMessage: 'Simulated Wi-Fi disconnected: terminal has no active network link.',
        attempts: 1,
      };
    }

    // Simulated gateway unreachable prevents successful transport honestly.
    if (networkFault === 'GATEWAY_UNREACHABLE') {
      return {
        ok: false,
        method,
        endpoint: fullEndpoint,
        destination: `${gatewayHost}:${gatewayPort}`,
        requestHeaders: sanitizedHeaders,
        requestPayload: body,
        responseStatus: null,
        responseBody: null,
        durationMs: 12,
        errorMessage: `Simulated gateway unreachable: connection refused at ${gatewayHost}:${gatewayPort}.`,
        attempts: 1,
      };
    }

    // Simulated request timeout via AbortController (never fabricates a 200 OK).
    if (networkFault === 'TIMEOUT') {
      const simulatedTimeout = 80;
      const started = Date.now();
      await new Promise((resolve) => setTimeout(resolve, simulatedTimeout));
      return {
        ok: false,
        method,
        endpoint: fullEndpoint,
        destination: `${gatewayHost}:${gatewayPort}`,
        requestHeaders: sanitizedHeaders,
        requestPayload: body,
        responseStatus: null,
        responseBody: null,
        durationMs: Math.max(simulatedTimeout, Date.now() - started),
        errorMessage: `Simulated request timeout after ${simulatedTimeout}ms waiting for gateway response.`,
        attempts: 1,
      };
    }

    const effectiveTimeout = timeoutMs || this.defaultTimeoutMs;
    const maxAttempts = Math.max(1, Math.min(Number.parseInt(String(retries), 10) + 1 || 1, 3));
    let lastResult = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const started = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), effectiveTimeout);

      try {
        const fetchOptions = {
          method,
          headers,
          signal: controller.signal,
        };
        if (body !== null && body !== undefined && method !== 'GET' && method !== 'HEAD') {
          fetchOptions.body = body;
        }

        const response = await this.fetchImpl(url, fetchOptions);
        const durationMs = Math.max(0, Date.now() - started);
        const rawText = await response.text();
        let parsedBody = null;
        if (rawText) {
          try {
            parsedBody = JSON.parse(rawText);
          } catch {
            parsedBody = rawText;
          }
        }

        lastResult = {
          ok: response.ok,
          method,
          endpoint: fullEndpoint,
          destination: `${gatewayHost}:${gatewayPort}`,
          requestHeaders: sanitizedHeaders,
          requestPayload: body,
          responseStatus: response.status,
          responseBody: parsedBody,
          durationMs,
          errorMessage: response.ok
            ? null
            : (parsedBody && typeof parsedBody === 'object' && parsedBody.message) ||
              `Gateway responded with HTTP ${response.status}.`,
          attempts: attempt,
        };

        // Retry only transient 5xx responses when retries are enabled.
        if (response.status >= 500 && attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
          continue;
        }
        return lastResult;
      } catch (error) {
        const durationMs = Math.max(0, Date.now() - started);
        const isTimeout = error && (error.name === 'AbortError' || error.code === 'ABORT_ERR');
        lastResult = {
          ok: false,
          method,
          endpoint: fullEndpoint,
          destination: `${gatewayHost}:${gatewayPort}`,
          requestHeaders: sanitizedHeaders,
          requestPayload: body,
          responseStatus: null,
          responseBody: null,
          durationMs,
          errorMessage: isTimeout
            ? `Request timed out after ${effectiveTimeout}ms.`
            : `Gateway connection error: ${error ? error.message : 'unknown error'}`,
          attempts: attempt,
        };
        if (attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
          continue;
        }
      } finally {
        clearTimeout(timer);
      }
    }

    return lastResult;
  }

  async uploadAttendance({
    device,
    serialNumber,
    credential,
    employeeId,
    direction,
    timestamp,
    stamp,
    malformed = false,
    networkFault = 'NONE',
    retries = 1,
  }) {
    const payload = malformed
      ? '{"broken_simulated_payload":'
      : this.buildAttendancePayload({ employeeId, timestamp, direction });
    const contentType = malformed ? 'application/json' : 'text/plain; charset=utf-8';
    const headers = {
      'Content-Type': contentType,
      'User-Agent': 'eSSL-K30Pro-Virtual-Simulator/1.0 (synthetic-adms)',
      'X-Simulated-Device': 'true',
    };
    if (credential) {
      headers[this.authHeaderName] = credential;
    }

    return this.sendHttpRequest({
      gatewayHost: device.gatewayHost,
      gatewayPort: device.gatewayPort,
      method: 'POST',
      endpoint: '/iclock/cdata',
      query: {
        SN: serialNumber,
        table: 'ATTLOG',
        Stamp: String(stamp),
      },
      headers,
      body: payload,
      networkFault,
      retries,
    });
  }

  async pollCommands({
    device,
    serialNumber,
    credential,
    networkFault = 'NONE',
  }) {
    const headers = {
      Accept: 'application/json',
      'User-Agent': 'eSSL-K30Pro-Virtual-Simulator/1.0 (synthetic-adms)',
      'X-Simulated-Device': 'true',
    };
    if (credential) {
      headers[this.authHeaderName] = credential;
    }

    return this.sendHttpRequest({
      gatewayHost: device.gatewayHost,
      gatewayPort: device.gatewayPort,
      method: 'GET',
      endpoint: '/iclock/getrequest',
      query: { SN: serialNumber },
      headers,
      body: null,
      networkFault,
    });
  }

  async sendCommandResult({
    device,
    serialNumber,
    credential,
    commandId,
    status,
    note,
    networkFault = 'NONE',
  }) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'eSSL-K30Pro-Virtual-Simulator/1.0 (synthetic-adms)',
      'X-Simulated-Device': 'true',
    };
    if (credential) {
      headers[this.authHeaderName] = credential;
    }
    const payload = JSON.stringify({
      commandId,
      status,
      simulated: true,
      note: note || null,
    });

    return this.sendHttpRequest({
      gatewayHost: device.gatewayHost,
      gatewayPort: device.gatewayPort,
      method: 'POST',
      endpoint: '/iclock/devicecmd',
      query: { SN: serialNumber },
      headers,
      body: payload,
      networkFault,
    });
  }
}

module.exports = {
  VirtualAdmsAdapter,
  buildGatewayBaseUrl,
  formatSyntheticTimestamp,
};
