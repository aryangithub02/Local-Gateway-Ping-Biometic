# Phase 2: PushCommKey Research and Protocol Verification

> **Status:** `IN PROGRESS — HARDWARE TESTING BLOCKED`  
> Physical eSSL biometric attendance hardware is not yet available. All firmware-specific claims remain **UNVERIFIED** until validated with live captures from the target device.

---

## 1. Research Findings

Public eSSL and ZKTeco ADMS / iClock Push Protocol documentation and community references indicate the following:

- **Shared Firmware Ecosystem:** eSSL biometric attendance terminals commonly run ZKTeco-derived firmware using the HTTP-based **ADMS / iClock Push Protocol**, where the device initiates outbound requests to configured Cloud Server endpoints under `/iclock/*`.
- **Standard ADMS Endpoints:**
  - `GET /iclock/cdata?SN=<serial>&options=all` — Initial device handshake / configuration pull (not yet confirmed as a dedicated route in Phase 1; currently captured and logged as `404` so real probes remain visible).
  - `POST /iclock/cdata?SN=<serial>&table=ATTLOG|OPERLOG` — Attendance and operational log uploads.
  - `POST /iclock/registry?SN=<serial>` — Initial registration on newer Push SDK firmware (responds with `RegistryCode=...` in newer SDK flows).
  - `GET /iclock/getrequest?SN=<serial>` — Periodic device polling for queued server commands.
  - `POST /iclock/devicecmd?SN=<serial>` — Execution acknowledgement after running a server command.
- **`PushCommKey` vs. TCP/IP `CommKey`:**
  - Public ZKTeco Push Protocol documentation describes **`pushcommkey`** as an optional query parameter (`GET /iclock/cdata?SN=<SN>&options=all&pushcommkey=<KEY>`) used during the initial device handshake to bind the client terminal to a server.
  - Separately, eSSL/ZKTeco devices also have a **TCP/IP `Comm Key`** (typically a 1–6 digit PC Connection Password on port 4370). These must not be conflated.
  - Newer Push SDK implementations also document a separate **`RegistryCode` + `SessionID` MD5 token** mechanism in headers or cookies rather than (or in addition to) `pushcommkey`.
- **HTTPS / TLS Support:**
  - Many legacy eSSL ADMS firmwares default to plain HTTP (port `80` or custom port such as `8080`) and struggle with forced HTTP-to-HTTPS redirects or strict modern TLS cipher suites. Newer firmware may expose an explicit **HTTPS** toggle under *Cloud Server Settings*.

---

## 2. Verified vs. Indirect vs. Unverified Protocol Details

### A. Verified Information (Documented in Public References / Local Codebase)
1. Phase 1 diagnostic server captures `/health`, `POST /iclock/cdata`, `GET /iclock/getrequest`, and `POST /iclock/devicecmd`, plus logs any other `/iclock/*` path (including `GET /iclock/cdata` and `POST /iclock/registry`) before returning `404`.
2. eSSL/ZKTeco ADMS devices initiate outbound HTTP requests to `/iclock/*` paths configured via `Menu → Comm. → Cloud Server Setting` (or `ADMS`).
3. Serial numbers are conventionally sent via the `SN` query parameter.

### B. Indirect Evidence (Public Protocol Docs & Third-Party Integrations — Not Yet Confirmed on Target Hardware)
1. `pushcommkey` is referenced in ZKTeco iClock/ADMS Push Protocol docs as an optional query parameter on the initial handshake (`GET /iclock/cdata?SN=<SN>&options=all&pushcommkey=<KEY>`).
2. `POST /iclock/registry` and `RegistryCode=OK` appear in newer Push SDK versions.
3. Standard Push SDK responses are plain text (e.g., `OK` for `POST /iclock/cdata` and `GET /iclock/getrequest` when idle), **not** JSON diagnostic objects.
4. Forced HTTP→HTTPS redirects frequently break ADMS device handshakes.

### C. Unknown Information Requiring Physical Device Testing (`UNVERIFIED`)
1. Exact target eSSL **model number** and **firmware version**.
2. Whether `PushCommKey` exists in this firmware's *Cloud Server Setting* menu, and its allowed character set/length.
3. Whether `pushcommkey` is sent on:
   - Only `GET /iclock/cdata` (handshake), OR
   - Every `POST /iclock/cdata`, `GET /iclock/getrequest`, `POST /iclock/devicecmd`, and `POST /iclock/registry` request.
4. Exact parameter casing and location (query string vs. HTTP header vs. POST body vs. cookie) and whether it is plaintext, hashed, or encrypted.
5. Exact expected HTTP status code and response body format when authentication succeeds, fails, or is missing.
6. Device retry interval, backoff behavior, and local offline log retention when rejected (`401`/`403`/`404`/invalid body).
7. Whether the target firmware natively supports HTTPS with modern TLS 1.2/1.3 certificates.

---

## 3. Diagnostic Server Modifications (Phase 2)

Only diagnostic capture capabilities were added; **no authentication middleware or Phase 3 persistence was implemented.**

- **`pushcommkey-research/src/server.js`**:
  - Added a `verify: captureRawBody` hook across `express.json()`, `express.urlencoded()`, `express.text()`, `express.raw()`, and the headerless `/iclock` text fallback to capture exact unmodified wire bytes (bounded by `1mb`) without disrupting parsing.
  - Sanitized logged URLs in `console.error` via `sanitizeUrlForLogging`.
- **`pushcommkey-research/src/middleware/requestLogger.js`**:
  - Added structured Phase 2 fields to every log entry: `endpoint`, `rawBody`, `rawBodyByteLength`, `parsedBody`, `responseStatus`, `responseBody`, and `authFieldLocations` (`inHeaders`, `inQuery`, `inBody` key names only—never secret values).
  - Expanded redaction rules to cover `pushcommkey`, `commkey`/`comm-key`, `registrycode`, query strings inside logged URLs, JSON-encoded raw string payloads, plain-text `key=value`/`key:value` pairs, and outgoing response bodies.
  - Captured outgoing response bodies safely by wrapping `res.json` and `res.send` without modifying the wire response.
- **`server.ts` & Workbench UI**:
  - Kept the live preview server aligned with `captureRawBody` and exposed `docs/phase2-protocol-research.md` in **Project Files**.
  - Updated **Inspector** to display `Endpoint`, `Auth / Key Field Locations`, `Raw Request Body`, `Parsed Request Body`, and `Response Body`.

---

## 4. Physical Device Testing Procedure

Run the standalone diagnostic server on a controlled LAN reachable by the device (`cd pushcommkey-research && npm run dev`, listening on `0.0.0.0:8080`). Use a **disposable test key only** (never a production secret).

### Test A — Baseline Communication
1. Point the device's Cloud Server / ADMS setting to the diagnostic server's LAN IP and port `8080` (HTTP).
2. Leave `PushCommKey` blank/disabled if firmware permits.
3. Power-cycle or reconnect the device and record:
   - Initial handshake/registration requests (e.g., `GET /iclock/cdata`, `POST /iclock/registry`, `POST /iclock/push`).
   - Idle polling (`GET /iclock/getrequest`).
   - A test attendance punch (`POST /iclock/cdata`).
   - Any command acknowledgement (`POST /iclock/devicecmd`).

### Test B — PushCommKey Enabled
1. Configure a disposable test value (e.g., a temporary 6-digit or short alphanumeric test string) in the device's `PushCommKey` setting.
2. Repeat the exact actions from Test A (reboot/reconnect + test punch).
3. Inspect `Auth Keys Seen` (`inHeaders`, `inQuery`, `inBody`) and compare sanitized entries against Test A.
4. Confirm whether the key appears as plaintext, hashed, or encrypted (inspect length/encoding offline in a controlled packet capture only if needed—do not commit raw credentials).

### Test C — Incorrect Key
1. In a controlled test harness (or temporary branch/manual curl replay once format is confirmed), simulate or configure a mismatched key.
2. Record the server's HTTP response status/body (`401`, `403`, or plain-text rejection) and observe:
   - Device screen status icon/indicator.
   - Retry frequency and backoff timing.
   - Whether attendance logs remain queued locally on the device.

### Test D — Key Removed
1. Clear/disable `PushCommKey` on the device (if permitted by firmware).
2. Trigger a test punch and verify whether the device resumes baseline requests immediately or requires a reboot.

### Test E — Endpoint Coverage
Verify separately for each endpoint:
- `/iclock/cdata` (`GET` and `POST`)
- `/iclock/getrequest` (`GET`)
- `/iclock/devicecmd` (`POST`)
- `/iclock/registry` (`POST`, if sent by the device)

Record whether auth data is sent on **every** request or **only** during initial registration/handshake.

---

## 5. Protocol Comparison Report Template

Fill this table using actual captured evidence once Tests A–E are executed on the physical device.

| Parameter | Baseline (Test A) | PushCommKey Enabled (Test B) | Observation |
|---|---|---|---|
| Request headers | _Pending hardware capture_ | _Pending hardware capture_ | _UNVERIFIED_ |
| Query parameters | _Pending hardware capture_ | _Pending hardware capture_ | _UNVERIFIED_ |
| Request body | _Pending hardware capture_ | _Pending hardware capture_ | _UNVERIFIED_ |
| Device serial number | _Pending hardware capture_ | _Pending hardware capture_ | _UNVERIFIED_ |
| Authentication data | _Pending hardware capture_ | _Pending hardware capture_ | _UNVERIFIED_ |
| HTTP response | `200` diagnostic JSON placeholder | _Pending hardware capture_ | Confirm final plain-text format |
| Device retry behaviour | _Pending hardware capture_ | _Pending hardware capture_ | _UNVERIFIED_ |

---

## 6. Security Assessment

1. **Authentication vs. Identification:** If `pushcommkey` is merely a static shared string sent in a query parameter, it acts as a **weak shared secret**, not strong mutual authentication.
2. **Plaintext Exposure Risk:** Over HTTP, query parameters, headers, and bodies—including `PushCommKey` and attendance records—travel in plaintext. Query parameters are also commonly leaked into reverse-proxy access logs and monitoring tools.
3. **HTTPS Support:** Must be verified on the exact target firmware before assuming TLS is viable. If the firmware cannot use HTTPS directly, terminate TLS at a local VPN/IPsec tunnel or isolated VLAN gateway rather than exposing HTTP `/iclock/*` to the public internet.
4. **Replay Attack Risk:** Static keys sent in query strings (or static headers) are vulnerable to replay attacks unless paired with TLS and/or per-session nonces/timestamps.
5. **Serial-Number Allowlisting:** Keep an explicit allowlist of registered device serial numbers (`SN`) in addition to any key validation. Treat `SN` alone as **identification, not authentication**.
6. **Separation of Credentials:** Always keep **Device-to-Gateway** credentials (`PushCommKey`, LAN/VPN isolation, `SN` allowlist) strictly separate from **Gateway-to-Ping API** credentials (short-lived token / API key over HTTPS stored server-side).
7. **No Speculative Cryptography:** Do not invent custom hashing or signing schemes until the target firmware's actual protocol is verified.

---

## 7. Unresolved Questions for eSSL Technical Support

1. What is the exact ADMS / Push SDK protocol version on our target device model and firmware?
2. Does this firmware expose `PushCommKey` under *Cloud Server Settings*, and is it distinct from TCP/IP `Comm Key` (port 4370)?
3. When `PushCommKey` is configured, **which endpoints** carry it (`GET /iclock/cdata`, `POST /iclock/registry`, `POST /iclock/cdata`, `GET /iclock/getrequest`, `POST /iclock/devicecmd`)?
4. Is `PushCommKey` transmitted as plaintext, a hash (e.g., MD5/SHA), or encrypted ciphertext? What exact field name and location (query/header/body) are used?
5. What exact HTTP status code and plain-text response body does the firmware expect on success, invalid key, and missing key?
6. Does the firmware support HTTPS (TLS 1.2+) for ADMS cloud push, including SNI and standard public CA certificates (e.g., Let's Encrypt)?
7. Does this firmware support `RegistryCode` / session tokens as an alternative or companion to `PushCommKey`?

---

## 8. Recommended Implementation Approach for Phase 3 (Pending Hardware Evidence)

Do **not** write final authentication logic until Tests A–E fill the comparison table above. Once verified:

1. **Confirm & isolate ADMS handshake routes** (`GET /iclock/cdata`, `POST /iclock/registry` if used by the device) and replace temporary JSON placeholders with confirmed plain-text protocol responses.
2. **Implement layered device validation** on a separate Phase 3 branch:
   - Network isolation (LAN/VLAN/VPN or HTTPS reverse proxy stripping query secrets from access logs).
   - Device `SN` allowlist check.
   - Constant-time comparison (`crypto.timingSafeEqual`) against the verified `PushCommKey` (loaded strictly from server-side `process.env` / secret store—never hardcoded) **if** the firmware proves it transmits it reliably.
   - Separate, independent credential handling for any future Gateway-to-Ping forwarding.
3. **Add controlled persistence and retry testing** only after protocol acknowledgements are confirmed against the physical terminal.
