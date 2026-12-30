# PushCommKey Research — Phase 1 (ADMS Server Setup)

Lightweight local HTTP diagnostic server built with Node.js, Express, dotenv, and Nodemon (CommonJS) to receive, inspect, and log ADMS-compatible requests from an eSSL biometric attendance device.

Authentication (`PushCommKey`), TCP/IP sockets, SQLite persistence, Gateway-to-Ping integration, and employee management are intentionally excluded in Phase 1.

## Project Structure

```text
pushcommkey-research/
├── src/
│   ├── config/
│   │   └── config.js
│   ├── middleware/
│   │   └── requestLogger.js
│   ├── routes/
│   │   └── admsRoutes.js
│   └── server.js
├── logs/
├── .env
├── .env.example
├── .gitignore
└── package.json
```

## Installation

```bash
cd pushcommkey-research
npm install
```

## Startup

Development mode (with Nodemon auto-reload):

```bash
npm run dev
```

Standard Node.js run:

```bash
npm start
```

Default server URL: `http://0.0.0.0:8080` (configurable via `.env`).

## Endpoint Testing Commands

### 1. Health Check (`GET /health`)

```bash
curl -i http://localhost:8080/health
```

### 2. Attendance Data Upload (`POST /iclock/cdata`)

Plain-text tab-separated `ATTLOG` payload:

```bash
curl -i -X POST "http://localhost:8080/iclock/cdata?SN=SYZ8241100123&table=ATTLOG&Stamp=9999" \
  -H "Content-Type: text/plain" \
  --data-binary $'101\t2026-12-30 09:15:22\t0\t1\t0\t0\n102\t2026-12-30 09:16:04\t0\t15\t0\t0'
```

JSON payload with a sensitive header to verify redaction:

```bash
curl -i -X POST "http://localhost:8080/iclock/cdata?SN=SYZ8241100123&table=ATTLOG" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer example-token-value" \
  -d '{"pin":"101","timestamp":"2026-12-30 09:15:22","status":0,"verify":1}'
```

### 3. Command Polling (`GET /iclock/getrequest`)

```bash
curl -i "http://localhost:8080/iclock/getrequest?SN=SYZ8241100123&INFO=Ver%206.60,120,0,480"
```

### 4. Command Acknowledgement (`POST /iclock/devicecmd`)

```bash
curl -i -X POST "http://localhost:8080/iclock/devicecmd?SN=SYZ8241100123" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "ID=42&Return=0&CMD=INFO"
```

## Expected Terminal Output

```text
PushCommKey Research (Phase 1) listening on http://0.0.0.0:8080 [development]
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
Request Body   : 101	2026-12-30 09:15:22	0	1	0	0
102	2026-12-30 09:16:04	0	15	0	0
============================================================
```

## Phase 1 Completion Checklist

- [x] Express HTTP server listening on `HOST` (`0.0.0.0`) and `PORT` (`8080`)
- [x] JSON, URL-encoded, and plain-text body parsing with size limits
- [x] `/health` diagnostic endpoint
- [x] `POST /iclock/cdata`, `GET /iclock/getrequest`, `POST /iclock/devicecmd` endpoints
- [x] Device serial number extraction from query parameters
- [x] Temporary diagnostic responses kept separate from logging middleware
- [x] Centralized request logging with sensitive header, query, and body redaction
- [x] Global error handler and 404 handler for unknown endpoints
- [x] `.env`, `.env.example`, `.gitignore`, and `logs/` directory configured
- [x] No authentication, database persistence, TCP/IP sockets, or extra dependencies
