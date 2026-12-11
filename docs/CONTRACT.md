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
- `PUT /api/me/avatar` bearer token, raw binary body (client-compressed JPEG/WebP/PNG, max 262144 bytes) -> `{ user, avatar: { hasAvatar: true, avatarVersion, contentType, byteSize } }`; oversized -> HTTP 413 `{ error: "avatar_too_large" }`, non-image or header/magic mismatch -> HTTP 400 `{ error: "invalid_avatar" }`
- `DELETE /api/me/avatar` bearer token -> `{ user, avatar: { hasAvatar: false, avatarVersion } }` (idempotent)
- `GET /api/users/:id/avatar` bearer token -> image bytes with `Content-Type`, strong `ETag`, `Cache-Control: private, no-cache`; `If-None-Match` -> HTTP 304; no avatar or unknown user -> HTTP 404 `{ error: "avatar_not_found" }`. Clients may append `?v=<avatarVersion>` as their cache key.
- `GET /api/communities` bearer token -> `{ communities: Community[] }`
- `POST /api/communities` admin only `{ name }` -> `{ community }`
- `GET /api/communities/:id/channels` -> `{ channels: Channel[] }`
- `POST /api/communities/:id/channels` admin only `{ name, type: "voice" | "text" }` -> `{ channel }`
- `POST /api/communities/:id/invites` admin only -> `{ invite: { code, communityId, expiresAt } }`
- `POST /api/invites/:code/join` -> `{ community }`
- `GET /api/channels/:channelId/messages?limit=50&before=<seq>|after=<seq>` -> `{ messages: ChatMessage[] }` chronological; text channels only, community members and server admins only. No cursor = latest page, `after` = newer than cursor (polling), `before` = older page. `limit` 1..100.
- `POST /api/channels/:channelId/messages` `{ body }` -> `201 { message }`; body trimmed, 1..2000 chars, rate limited to 30/minute/user. Voice channel -> HTTP 400 `{ error: "not_text_channel" }`, non-member -> HTTP 403. Message text is never logged.
- `POST /api/voice/:channelId/token` -> `{ url, token, room }`, or HTTP 503 `{ error: "voice_not_configured" }` when LiveKit env vars are absent
- `GET /api/admin/overview` admin only -> `{ users, communities, channels, online }`
- `GET /api/admin/users` admin only -> `{ users: User[] }`
- `PATCH /api/admin/users/:id/role` admin only `{ role: "user" | "admin" }` -> `{ user }`; demoting the last admin returns HTTP 409 `{ error: "last_admin" }`

The first registered account is admin. Regular users who try admin-only creation or user-management routes receive HTTP 403 `{ error: "admin_required" }`. Members can still join by invite and use voice channels.

User: `{ id, username, displayName, role: "user" | "admin", createdAt, hasAvatar, avatarVersion }`

Avatar rules: a user can only change or delete their own avatar; any logged-in user may fetch another user's avatar for display. The image is compressed in the app before upload and stored on the server the user selected, as a BLOB in the same SQLite database (so database backups include avatars and there is no filesystem path to traverse). The server validates magic bytes and basic trailer/size sanity, not just the declared `Content-Type`. `avatarVersion` starts at 0 and increments on every upload and on deletion.
Community: `{ id, name, ownerId, memberCount, createdAt }`
Channel: `{ id, communityId, name, type, position, createdAt }`
ChatMessage: `{ id, seq, channelId, communityId, author: { id, username, displayName, hasAvatar, avatarVersion }, body, createdAt }` where `seq` is the monotonic pagination/polling cursor.

## Realtime
WebSocket path: `/ws?token=<session-token>`
Server events: `presence.snapshot`, `presence.joined`, `presence.left`, `presence.updated`, `channel.created`, `community.created`, `message.created` (sent only to online members of the message's community, plus the author). Presence users contain only `id`, `username`, `displayName`, `role`, `hasAvatar`, and `avatarVersion`. `presence.updated` is broadcast when a user's avatar changes or is deleted.
Client may send `{ "type": "ping" }`; server replies `{ "type": "pong", "at": ISO }`.

## Voice decision
Use a self-hosted LiveKit SFU boundary. The API only mints short-lived room tokens after membership checks. Media never passes through the API. Default voice profile: Opus, 48 kHz, mono for speech, DTX on, RED on when supported, adaptive bitrate with a high-quality ceiling, echo cancellation and noise suppression in the client.
