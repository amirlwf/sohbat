# SohBat smart error logging

SohBat API 0.1 writes structured JSON logs for requests, authentication failures, voice-token failures, WebSocket presence, startup, shutdown, and unhandled errors. The goal is fast diagnosis without turning logs into a credential leak.

## Log format

Each line is one JSON object:

```json
{"timestamp":"2026-12-10T04:30:00.000Z","level":"warn","service":"sohbat-api","version":"0.1","event":"auth.failed","message":"request failed","requestId":"...","method":"POST","route":"/api/auth/login","status":401,"durationMs":42,"errorCode":"invalid_credentials"}
```

Fields:

- `timestamp`: ISO 8601 UTC time.
- `level`: `debug`, `info`, `warn`, `error`, or `fatal`.
- `service`: always `sohbat-api`.
- `version`: app version, currently `0.1`.
- `event`: stable machine-readable event name.
- `message`: short human-readable summary.
- `requestId`: correlation ID. Clients may send a safe `x-request-id` header; otherwise the API generates one. Error responses include `requestId` and the `x-request-id` response header.
- `method`, `route`, `status`, `durationMs`: request summary when applicable. `route` is the route template, for example `/api/invites/:code/join`, never the raw invite code or query string.
- `errorCode`: stable API error code when applicable.
- `context`: small sanitized context such as `userId`, online count, host, or port.
- `error`: sanitized error name, message, and stack for unhandled or process errors.

Important events include `app.started`, `app.listening`, `app.shutdown`, `request.completed`, `request.rejected`, `request.unhandled_error`, `auth.failed`, `voice.not_configured`, `voice.token_failed`, `websocket.connected`, `websocket.disconnected`, `websocket.error`, and `websocket.unauthorized`.

## Configuration

```bash
LOG_LEVEL=info
LOG_FILE=./logs/sohbat-api.log
LOG_MAX_BYTES=5242880
LOG_MAX_FILES=5
LOG_STDOUT=true
```

- `LOG_LEVEL`: minimum level to write. Invalid values fall back to `info`.
- `LOG_FILE`: rotating JSONL file. Set `LOG_FILE=none` to disable file logging.
- `LOG_MAX_BYTES`: rotate before a write would exceed this size.
- `LOG_MAX_FILES`: number of rotated files kept as `.1`, `.2`, and so on.
- `LOG_STDOUT`: set to `false` to disable stdout. File and admin summaries still work.

Local development defaults write to stdout and `./logs/sohbat-api.log`. Log files are ignored by Git in the API folder.

## Privacy rules

Logs must never contain:

- passwords or password hashes
- session tokens, LiveKit tokens, API keys, or LiveKit secrets
- `Authorization` or cookie headers
- invite codes
- raw request bodies
- raw query strings

The logger recursively redacts sensitive keys and credential-like strings, including bearer tokens, JWT-shaped values, `token=...` style pairs, and invite codes in URLs. Request logging uses route templates and only adds `userId` after authentication. Authentication failures do not log the attempted password or username.

Do not add new log context without checking it against these rules. Prefer IDs, counts, status codes, durations, and stable error codes over user content.

## Admin error summaries

Admins can read recent deduplicated warning/error summaries:

```http
GET /api/admin/errors?limit=50
Authorization: Bearer <admin-session-token>
```

`limit` must be an integer from 1 to 200. The response contains summaries sorted by `lastSeen`, with `event`, `errorCode`, `route`, `status`, `count`, `firstSeen`, `lastSeen`, and `lastRequestId`. Repeated identical errors increment `count` instead of flooding the panel.

This endpoint is intentionally in-memory for version 0.1. It is a live diagnostic view, not a permanent audit database. The rotating JSONL file is the durable local record.

## Future client error reports

Web, desktop, and Android clients should not send raw logs or secrets to the API. When a client-report endpoint is added, clients should send a small structured report after a user-visible failure:

```json
{
  "platform": "android",
  "appVersion": "0.1",
  "event": "voice.join_failed",
  "errorCode": "voice_not_configured",
  "requestId": "request-id-from-api-response",
  "route": "/api/voice/:channelId/token",
  "status": 503,
  "durationMs": 120,
  "context": {
    "network": "wifi",
    "osVersion": "14"
  }
}
```

Client rules:

- Include the API `requestId` whenever the failure came from an API response.
- Send stable event and error codes, not free-form user text.
- Never send passwords, tokens, invite codes, authorization headers, message content, or raw stack traces containing file paths from a user device.
- Batch and deduplicate repeated client errors locally; send counts instead of one report per retry.
- Respect offline/background limits on Android and desktop: queue a tiny report and send it later, but never keep a call alive only to upload logs.
- The server must authenticate, rate-limit, size-limit, sanitize, and deduplicate client reports before storing or displaying them.
