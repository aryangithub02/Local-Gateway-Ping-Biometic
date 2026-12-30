# Device Compatibility Matrix & Hardware Validation Workflow

> **Important:** Capabilities below MUST NOT be marked `VERIFIED` based on marketing claims (such as "Wi-Fi", "Push Data", or "Cloud Ready"). Verification requires direct inspection of device menus/firmware and captured live traffic from physical hardware.

## Allowed Status Values

- **`VERIFIED`** — Confirmed directly on physical hardware with captured evidence.
- **`PARTIALLY_VERIFIED`** — Some behavior confirmed, but key details (auth/ACK/fields) remain unconfirmed.
- **`NOT_SUPPORTED`** — Confirmed absent on the tested model and firmware.
- **`UNKNOWN`** — Not yet tested against physical hardware.

## Target Hardware Matrix

| Model | Exact Firmware | ADMS `/iclock/*` Push | PushCommKey Auth | Direct TCP/IP Pull | TCP Port | Comm Key | Payload Format | Server ACK Format | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **eSSL WL20 WiFi** | `UNKNOWN` | `UNKNOWN` | `UNKNOWN` | `UNKNOWN` | `UNKNOWN` | `UNKNOWN` | `UNKNOWN` | `UNKNOWN` | `UNKNOWN` |
| **eSSL K30 Pro** | `UNKNOWN` | `UNKNOWN` | `UNKNOWN` | `UNKNOWN` | `UNKNOWN` | `UNKNOWN` | `UNKNOWN` | `UNKNOWN` | `UNKNOWN` |

> Note: Do **not** assume WL20 WiFi and K30 Pro share identical firmware, protocols, ports (e.g. TCP `4370`), authentication headers, or PushCommKey support.

## Hardware Validation Workflow (12 Steps)

When a physical device becomes available, execute and record each step per model:

1. **Exact Model:** Record the hardware label and full model variant.
2. **Firmware Version:** Capture exact firmware build, platform, and algorithm version from device system info.
3. **Network Interfaces:** Record Ethernet, Wi-Fi, and whether static IP or DHCP reservation is supported.
4. **Communication Menu Settings:** Photograph/record every menu option under `Comm.` / `Network` / `Cloud Server`.
5. **ADMS / Server Push Availability:** Confirm whether server address, port, domain/HTTPS, and push path options exist.
6. **Direct TCP/IP Support:** Confirm whether direct TCP communication is exposed and what port is configured.
7. **PushCommKey Support:** Verify whether a PushCommKey / Cloud Key field exists and whether it applies to ADMS or TCP.
8. **Capture Real Traffic:** Point the device at the Phase 1–6 diagnostic server in an isolated lab LAN and capture raw requests (method, path, headers, query params, body, Content-Type).
9. **Identify Credential Transport:** Confirm where any key/token appears (header, query parameter, body, or absent). **Never** paste plaintext keys into committed docs.
10. **Identify Attendance Payload Format:** Save redacted sample payloads for `ATTLOG`, `OPERLOG`, heartbeats, and multi-record uploads before writing an eSSL-specific parser.
11. **Verify Acknowledgement Requirements:** Confirm exact HTTP status, headers, and plain-text/JSON body expected by the device so it clears its local queue without loops.
12. **End-to-End Attendance Test:** Submit real punches, confirm SQLite persistence (`PROCESSED`), verify normalized fields match reality (no invented values), and confirm duplicate retries are handled safely.

## Remaining Steps Before Production eSSL Integration

- Populate the matrix above with captured evidence for each target model.
- Implement a dedicated verified eSSL parser in `src/devices/parsers/` and register it via `registerDeviceParser(...)` inside the central `EventParserRegistry`.
- Replace `DevelopmentCredentialExtractor` with a verified device credential extractor matching the captured protocol (or confirm hardware requires compensating network isolation).
- If TCP/IP pull is verified for a specific model, vet a maintained transport library or verified protocol spec and inject it into `TcpDeviceAdapter`.
