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
- `PATCH /api/me` `{ displayName }` -> `{ user }` (own display name only)
- `POST /api/me/password` `{ currentPassword, newPassword }` -> `{ ok: true }`; wrong current -> HTTP 401, rate limited; every other session is revoked, the current one stays
- `PUT /api/me/avatar` bearer token, raw binary body (client-compressed JPEG/WebP/PNG, max 262144 bytes) -> `{ user, avatar: { hasAvatar: true, avatarVersion, contentType, byteSize } }`; oversized -> HTTP 413 `{ error: "avatar_too_large" }`, non-image or header/magic mismatch -> HTTP 400 `{ error: "invalid_avatar" }`
- `DELETE /api/me/avatar` bearer token -> `{ user, avatar: { hasAvatar: false, avatarVersion } }` (idempotent)
- `GET /api/users/:id/avatar` bearer token -> image bytes with `Content-Type`, strong `ETag`, `Cache-Control: private, no-cache`; `If-None-Match` -> HTTP 304; no avatar or unknown user -> HTTP 404 `{ error: "avatar_not_found" }`. Clients may append `?v=<avatarVersion>` as their cache key.
- `GET /api/communities` bearer token -> `{ communities: Community[] }`
- `POST /api/communities` admin only `{ name }` -> `{ community }`
- `GET /api/communities/:id/channels` -> `{ channels: Channel[] }`
- `PATCH /api/communities/:id` admin only `{ name }` -> `{ community }`
- `DELETE /api/communities/:id` admin only -> `{ ok: true }`; transactionally deletes its messages, channels, invites and memberships
- `GET /api/communities/:id/members` -> `{ members, myPermissions }`; admin sees everyone's permissions, a member only their own
- `PATCH /api/communities/:id/members/:userId/permissions` admin only, full permission object -> `{ permissions }`; a server admin cannot be limited (HTTP 403 `admin_protected`)
- `DELETE /api/communities/:id/members/:userId` admin only -> `{ ok: true }`; a server admin cannot be removed
- `POST /api/communities/:id/leave` -> `{ ok: true }`; ownership passes to the earliest remaining member, the last member gets HTTP 409 `last_member`
- `GET /api/communities/:id/invites` admin only -> `{ invites: [{ id, communityId, createdAt, expiresAt, active }] }` (codes are never stored or listed)
- `DELETE /api/communities/:id/invites/:inviteId` admin only -> `{ ok: true }` (revoke)
- `POST /api/communities/:id/channels` `manageChannels` permission or admin `{ name, type: "voice" | "text" }` -> `{ channel }`
- `PATCH /api/channels/:channelId` `manageChannels` permission or admin `{ name }` -> `{ channel }`
- `DELETE /api/channels/:channelId` `manageChannels` permission or admin -> `{ ok: true }`; its messages are deleted in the same transaction
- `POST /api/communities/:id/invites` `createInvites` permission or admin -> `{ invite: { code, communityId, expiresAt } }`
- `POST /api/invites/:code/join` -> `{ community }`
- `GET /api/channels/:channelId/messages?limit=50&before=<seq>|after=<seq>` -> `{ messages: ChatMessage[] }` chronological; text channels only, community members and server admins only. No cursor = latest page, `after` = newer than cursor (polling), `before` = older page. `limit` 1..100.
- `POST /api/channels/:channelId/messages` `{ body }` -> `201 { message }`; body trimmed, 1..2000 chars, rate limited to 30/minute/user. Voice channel -> HTTP 400 `{ error: "not_text_channel" }`, non-member -> HTTP 403. Message text is never logged.
- `PATCH /api/channels/:channelId/messages/:messageId` `{ body }` -> `{ message }`; author only (not even admin), sets `editedAt`
- `DELETE /api/channels/:channelId/messages/:messageId` -> `{ ok: true }`; author, `deleteOthersMessages` permission, or admin
- `POST /api/voice/:channelId/token` -> `{ url, token, room, canSpeak }`, or HTTP 503 `{ error: "voice_not_configured" }` when LiveKit env vars are absent
- `GET /api/admin/overview` admin only -> `{ users, communities, channels, online }`
- `GET /api/admin/users` admin only -> `{ users: User[] }`
- `PATCH /api/admin/users/:id/role` admin only `{ role: "user" | "admin" }` -> `{ user }`; demoting the last admin returns HTTP 409 `{ error: "last_admin" }`

The first registered account is admin. Admin-only routes return HTTP 403 `{ error: "admin_required" }`.

Member permissions are per community, stored on the membership and enforced by the server on every request: `{ sendMessages, joinVoice, speak, createInvites, deleteOthersMessages, manageChannels }`. Defaults for an ordinary member: send/join/speak on, the rest off. A server admin always has all of them and cannot be limited. Sending without `sendMessages`, a voice token without `joinVoice`, and invite/channel/message-deletion without the matching grant return HTTP 403 `{ error: "permission_denied", message: <Persian> }`. Without `speak` the voice token is listen-only (`canPublish: false` in the LiveKit grant, `canSpeak: false` in the response). `GET /api/communities` and invite join include `myPermissions` on each community so clients only show allowed actions.

User: `{ id, username, displayName, role: "user" | "admin", createdAt, hasAvatar, avatarVersion }`

Avatar rules: a user can only change or delete their own avatar; any logged-in user may fetch another user's avatar for display. The image is compressed in the app before upload and stored on the server the user selected, as a BLOB in the same SQLite database (so database backups include avatars and there is no filesystem path to traverse). The server validates magic bytes and basic trailer/size sanity, not just the declared `Content-Type`. `avatarVersion` starts at 0 and increments on every upload and on deletion.
Community: `{ id, name, ownerId, memberCount, createdAt, myPermissions? }`
Channel: `{ id, communityId, name, type, position, createdAt }`
ChatMessage: `{ id, seq, channelId, communityId, author: { id, username, displayName, hasAvatar, avatarVersion }, body, createdAt, editedAt }` where `editedAt` is null until the author edits and `seq` is the monotonic pagination/polling cursor.

## Realtime
WebSocket path: `/ws?token=<session-token>`
Server events: `presence.snapshot`, `presence.joined`, `presence.left`, `presence.updated`, `channel.created`, `channel.updated`, `channel.deleted`, `community.created`, `community.updated`, `community.deleted`, `member.removed`, `member.permissions_changed`, `message.created`, `message.updated`, `message.deleted` (message/member events go only to online members of that community, plus the author/target). Presence users contain only `id`, `username`, `displayName`, `role`, `hasAvatar`, and `avatarVersion`. `presence.updated` is broadcast when a user's avatar changes or is deleted.
Client may send `{ "type": "ping" }`; server replies `{ "type": "pong", "at": ISO }`.

## Voice decision
Use a self-hosted LiveKit SFU boundary. The API only mints short-lived room tokens after membership checks. Media never passes through the API. Default voice profile: Opus, 48 kHz, mono for speech, DTX on, RED on when supported, adaptive bitrate with a high-quality ceiling, echo cancellation and noise suppression in the client.
