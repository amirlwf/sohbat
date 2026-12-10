# SohBat phase 1 contract

Local development only. Do not deploy to any server.

## Product
SohBat (صحبت) is a Persian-first gaming voice app. Phase 1 is a vertical slice: account, community, text/voice channels, invite, presence, admin overview, and a LiveKit token boundary for voice.

## API
Base URL in local development: `http://localhost:8787`

- `GET /health` -> `{ ok: true, service: "sohbat-api", version: string }`
- `POST /api/auth/register` `{ username, displayName, password }` -> `{ token, user }`
- `POST /api/auth/login` `{ username, password }` -> `{ token, user }`
- `GET /api/me` bearer token -> `{ user }`
- `GET /api/communities` bearer token -> `{ communities: Community[] }`
- `POST /api/communities` admin only `{ name }` -> `{ community }`
- `GET /api/communities/:id/channels` -> `{ channels: Channel[] }`
- `POST /api/communities/:id/channels` admin only `{ name, type: "voice" | "text" }` -> `{ channel }`
- `POST /api/communities/:id/invites` admin only -> `{ invite: { code, communityId, expiresAt } }`
- `POST /api/invites/:code/join` -> `{ community }`
- `POST /api/voice/:channelId/token` -> `{ url, token, room }`, or HTTP 503 `{ error: "voice_not_configured" }` when LiveKit env vars are absent
- `GET /api/admin/overview` admin only -> `{ users, communities, channels, online }`
- `GET /api/admin/users` admin only -> `{ users: User[] }`
- `PATCH /api/admin/users/:id/role` admin only `{ role: "user" | "admin" }` -> `{ user }`; demoting the last admin returns HTTP 409 `{ error: "last_admin" }`

The first registered account is admin. Regular users who try admin-only creation or user-management routes receive HTTP 403 `{ error: "admin_required" }`. Members can still join by invite and use voice channels.

User: `{ id, username, displayName, role: "user" | "admin", createdAt }`
Community: `{ id, name, ownerId, memberCount, createdAt }`
Channel: `{ id, communityId, name, type, position, createdAt }`

## Realtime
WebSocket path: `/ws?token=<session-token>`
Server events: `presence.snapshot`, `presence.joined`, `presence.left`, `channel.created`, `community.created`. Presence users contain only `id`, `username`, `displayName`, and `role`.
Client may send `{ "type": "ping" }`; server replies `{ "type": "pong", "at": ISO }`.

## Voice decision
Use a self-hosted LiveKit SFU boundary. The API only mints short-lived room tokens after membership checks. Media never passes through the API. Default voice profile: Opus, 48 kHz, mono for speech, DTX on, RED on when supported, adaptive bitrate with a high-quality ceiling, echo cancellation and noise suppression in the client.
