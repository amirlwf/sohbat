# SohBat web 0.1

Persian RTL React client and admin view for SohBat.

```bash
npm install
npm run dev
```

## Server address

The login screen, settings modal, and admin view let the user change the
SohBat API address. It is stored in `localStorage` under `sohbat.apiUrl` and
read dynamically for REST and WebSocket calls. `VITE_API_URL` only sets the
first-run default, which falls back to `http://localhost:8787`. Changing the
server clears the session token and signs the user out.

## Voice and background bridges

Voice channels connect to LiveKit with a token from
`POST /api/voice/:channelId/token`. The LiveKit client loads lazily on join.
Microphone publish uses mono Opus with echo cancellation, noise suppression,
auto gain, DTX and RED. Call stats come from WebRTC reports and show a dash
when the browser does not report a value.

On Android, a successful call starts the Capacitor
`SohBatCallService.startCallService` foreground service and disconnect,
error, channel change, and logout stop it. On desktop, the global
push-to-talk shortcut is consumed through `window.sohbatDesktop.onPushToTalk`
when present, otherwise through the `sohbat:push-to-talk` DOM event. The
shortcut toggles mute in auto mode and toggles the held state in
push-to-talk mode.

## Smart client logging

The client keeps at most 200 sanitized log entries in `localStorage` under
`sohbat.clientLogs`: window errors, unhandled rejections, API failures with
the backend `requestId` when returned, and voice connect, reconnect, and
disconnect events. Passwords, tokens, invite codes, authorization values,
and JWTs are redacted. The admin view shows backend errors from
`GET /api/admin/errors` plus local logs, with JSON download, copy, and clear
controls. Settings also exposes the local log controls.

Scripts: `dev`, `build`, `preview`, `test`.
