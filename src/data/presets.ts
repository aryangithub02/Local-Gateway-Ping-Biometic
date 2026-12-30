import type {SimulatorPreset} from '../types/adms';

export const SIMULATOR_PRESETS: SimulatorPreset[] = [
  {
    id: 'health',
    label: 'Health Check',
    description: 'Verify server availability and runtime environment.',
    method: 'GET',
    path: '/health',
    query: '',
    contentType: 'none',
    body: '',
    includeSensitiveHeaders: false,
  },
  {
    id: 'cdata-attlog',
    label: 'Attendance Log (Text)',
    description: 'Simulated eSSL tab-separated ATTLOG punch upload.',
    method: 'POST',
    path: '/iclock/cdata',
    query: 'SN=SYZ8241100123&table=ATTLOG&Stamp=9999',
    contentType: 'text/plain',
    body: '101\t2026-12-30 09:15:22\t0\t1\t0\t0\n102\t2026-12-30 09:16:04\t0\t15\t0\t0',
    includeSensitiveHeaders: false,
  },
  {
    id: 'cdata-json-redacted',
    label: 'Attendance Log (JSON + Auth)',
    description: 'Test JSON parsing and sensitive header redaction.',
    method: 'POST',
    path: '/iclock/cdata',
    query: 'SN=SYZ8241100123&table=ATTLOG',
    contentType: 'application/json',
    body: JSON.stringify(
      {
        pin: '101',
        timestamp: '2026-12-30 09:15:22',
        status: 0,
        verify: 1,
      },
      null,
      2,
    ),
    includeSensitiveHeaders: true,
  },
  {
    id: 'cdata-pushcommkey-query',
    label: 'Handshake Probe (pushcommkey)',
    description: 'Simulate ADMS handshake query param pushcommkey to verify redaction and location detection.',
    method: 'GET',
    path: '/iclock/cdata',
    query: 'SN=SYZ8241100123&options=all&pushcommkey=SIMULATED_DEVICE_KEY',
    contentType: 'none',
    body: '',
    includeSensitiveHeaders: false,
  },
  {
    id: 'getrequest',
    label: 'Command Poll',
    description: 'Simulated device polling request for queued commands.',
    method: 'GET',
    path: '/iclock/getrequest',
    query: 'SN=SYZ8241100123&INFO=Ver%206.60,120,0,480',
    contentType: 'none',
    body: '',
    includeSensitiveHeaders: false,
  },
  {
    id: 'devicecmd',
    label: 'Command Ack',
    description: 'URL-encoded acknowledgement after command execution.',
    method: 'POST',
    path: '/iclock/devicecmd',
    query: 'SN=SYZ8241100123',
    contentType: 'application/x-www-form-urlencoded',
    body: 'ID=42&Return=0&CMD=INFO',
    includeSensitiveHeaders: false,
  },
  {
    id: 'malformed-json',
    label: 'Malformed JSON (400)',
    description: 'Verify global error handler catches invalid JSON without crashing.',
    method: 'POST',
    path: '/iclock/cdata',
    query: 'SN=SYZ8241100123',
    contentType: 'application/json',
    body: '{"pin": "101", "broken": ',
    includeSensitiveHeaders: false,
  },
  {
    id: 'unknown-endpoint',
    label: 'Unknown Route (404)',
    description: 'Verify unknown endpoint returns HTTP 404 JSON.',
    method: 'GET',
    path: '/iclock/nonexistent',
    query: 'SN=SYZ8241100123',
    contentType: 'none',
    body: '',
    includeSensitiveHeaders: false,
  },
];

export const CURL_EXAMPLES = [
  {
    id: 'health',
    title: '1. Health Check',
    method: 'GET',
    endpoint: '/health',
    command: 'curl -i http://localhost:8080/health',
  },
  {
    id: 'cdata-text',
    title: '2a. Attendance Data (Plain Text ATTLOG)',
    method: 'POST',
    endpoint: '/iclock/cdata',
    command: `curl -i -X POST "http://localhost:8080/iclock/cdata?SN=SYZ8241100123&table=ATTLOG&Stamp=9999" \\
  -H "Content-Type: text/plain" \\
  --data-binary $'101\\t2026-12-30 09:15:22\\t0\\t1\\t0\\t0\\n102\\t2026-12-30 09:16:04\\t0\\t15\\t0\\t0'`,
  },
  {
    id: 'cdata-json',
    title: '2b. Attendance Data (JSON + Header Redaction Check)',
    method: 'POST',
    endpoint: '/iclock/cdata',
    command: `curl -i -X POST "http://localhost:8080/iclock/cdata?SN=SYZ8241100123&table=ATTLOG" \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer example-token-value" \\
  -d '{"pin":"101","timestamp":"2026-12-30 09:15:22","status":0,"verify":1}'`,
  },
  {
    id: 'getrequest',
    title: '3. Command Polling',
    method: 'GET',
    endpoint: '/iclock/getrequest',
    command: 'curl -i "http://localhost:8080/iclock/getrequest?SN=SYZ8241100123&INFO=Ver%206.60,120,0,480"',
  },
  {
    id: 'devicecmd',
    title: '4. Command Acknowledgement',
    method: 'POST',
    endpoint: '/iclock/devicecmd',
    command: `curl -i -X POST "http://localhost:8080/iclock/devicecmd?SN=SYZ8241100123" \\
  -H "Content-Type: application/x-www-form-urlencoded" \\
  -d "ID=42&Return=0&CMD=INFO"`,
  },
];

export const PHASE_1_CHECKLIST = [
  'Express HTTP server reads HOST (0.0.0.0) and PORT (8080) from .env',
  'JSON, URL-encoded, and plain-text body parsing enabled with 1 MB limit',
  'GET /health endpoint reports server availability',
  'POST /iclock/cdata, GET /iclock/getrequest, and POST /iclock/devicecmd implemented',
  'Device serial numbers extracted from query parameters (SN)',
  'Temporary diagnostic responses separated from request logging middleware',
  'Authorization, Cookie, API key, and token headers redacted before logging',
  'Global error handler catches malformed JSON without crashing the process',
  'Unknown routes return HTTP 404 JSON responses',
  '.env, .env.example, .gitignore, and logs/ directory included',
  'No PushCommKey auth, TCP/IP sockets, SQLite, or extra dependencies added',
];

export const EXPECTED_TERMINAL_OUTPUT = `PushCommKey Research (Phase 1) listening on http://0.0.0.0:8080 [development]
============================================================
[2026-12-30T09:15:22.104Z] POST /iclock/cdata?SN=SYZ8241100123&table=ATTLOG&Stamp=9999
Client IP      : ::1
Device SN      : SYZ8241100123
Status         : 200 (3ms)
Headers        : {
  "host": "localhost:8080",
  "user-agent": "curl/8.5.0",
  "accept": "*/*",
  "content-type": "text/plain",
  "content-length": "59"
}
Query Params   : {
  "SN": "SYZ8241100123",
  "table": "ATTLOG",
  "Stamp": "9999"
}
Request Body   : 101\t2026-12-30 09:15:22\t0\t1\t0\t0
102\t2026-12-30 09:16:04\t0\t15\t0\t0
============================================================`;
