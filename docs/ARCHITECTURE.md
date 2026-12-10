# SohBat architecture

Status: local development design. Nothing in this document authorizes deployment. Deployment stays blocked until the user provides the target IP address and SSH key.

## Product shape

SohBat is a Persian-first gaming voice app for small squads and communities. The first release path is a web app plus a self-hosted backend and admin panel. Native Windows and Android clients come after the voice core is proven, because global push-to-talk, overlays, background calls, and device routing are platform work, not web work.

The design direction lives in `../DESIGN.md`. The phase 1 API and realtime contract lives in `CONTRACT.md` and is not changed by this document.

## Components

| Component | Responsibility | Notes |
| --- | --- | --- |
| Web client | Persian RTL app shell, communities, channels, chat, voice stage, settings | First client. Also the fastest way to test the full loop locally. |
| Desktop client, later | Windows app with global push-to-talk, overlay, tray behavior, device selection, auto-start option | Needs native hotkey and overlay work. Not a wrapped web page with promises it cannot keep. |
| Mobile client, later | Android app with background voice, notifications, audio routing, battery-aware reconnect | Background calling needs a foreground service and careful permission handling. |
| API service | Accounts, sessions, communities, membership, roles, channels, invites, messages, attachments metadata, moderation, admin endpoints, LiveKit token minting | The API authorizes. It never carries voice media. |
| WebSocket presence service | Online presence, typing and lightweight realtime events, channel and community change notifications | Can start inside the API process. Split only when load proves the need. |
| LiveKit SFU | WebRTC room media forwarding for voice, camera, and screen share | Self-hosted. Rooms map to voice channels or direct calls. |
| TURN service | Relay path when direct UDP or host and server-reflexive candidates fail | Required for real networks. Relayed media costs bandwidth and adds a hop, so it is a fallback, not the default path. |
| PostgreSQL | Durable source of truth for users, communities, messages, permissions, invites, audit, and moderation | Migrations are versioned and additive where possible. |
| Redis | Presence fan-out, rate limits, short-lived locks, cache, and coordination between API instances | Not the source of truth for durable product data. |
| Object storage | Avatars, attachments, community images, exported files | S3-compatible. Local development uses MinIO. Production choice waits for the deployment target. |
| Admin panel | User and community management, reports, bans, node health, audit review, feature flags | Separate authorization boundary from normal user roles. |
| Observability | Structured logs, metrics, traces where useful, health checks, alerts | Voice quality signals come from client and SFU stats, not guesses. |

## System flow

```text
Web / desktop / mobile client
        |
        | HTTPS API + WebSocket presence
        v
      API service ---- PostgreSQL
        |    \
        |     Redis
        |      \
        |       Object storage for files
        |
        | short-lived room token after membership check
        v
Client ---- WebRTC media ---- LiveKit SFU
   \                             /
    -------- TURN fallback ------
```

The important boundary is media. The API decides who may enter a room and mints a short-lived LiveKit token. After that, audio and video flow between the client and the SFU, or through TURN when the network requires a relay. Chat messages, permissions, and presence stay on the API and WebSocket path.

## Auth flow

1. The user registers or logs in through the API.
2. The API stores passwords only as a modern password hash, such as Argon2id, with per-password salt handled by the hashing library.
3. The API returns a session token. The server stores a hash of the session token, not the raw token, so a database leak does not directly hand out live sessions.
4. Every API request checks the session, then checks community membership and role permissions for the target resource.
5. WebSocket connections authenticate with the session token during upgrade, then receive only events for communities the user belongs to.
6. Admin endpoints require an admin role in addition to a valid session. Admin actions write audit records.
7. Voice token requests repeat the membership and channel permission check at mint time. A valid login alone is never enough to enter a voice room.

Later hardening can add refresh-token rotation for native clients, device session lists, passkeys, and two-factor authentication for admins. Those are roadmap items, not phase 1 claims.

## Chat flow

1. The client sends a message to the API with the channel id and a client-generated idempotency key.
2. The API checks membership, channel type, slow mode, mute state, and attachment ownership.
3. The message is written to PostgreSQL first. Only then is a realtime event published.
4. Other clients receive the event over WebSocket and reconcile by message id. If a client missed events while offline, it refetches history by cursor instead of trusting the socket.
5. Attachments upload to object storage through short-lived signed URLs. The API stores metadata and checks type and size before the attachment can be attached to a message.
6. Edits and deletes keep an audit-friendly record. Hard deletion policy for user data must be defined before public launch.

## Voice flow

1. The user opens a voice channel.
2. The client asks the API for a voice token for that channel.
3. The API checks session, membership, ban and mute state, channel capacity rules, and whether voice is configured.
4. If LiveKit is not configured in local development, the API returns the contract error instead of pretending voice works.
5. The API returns the LiveKit URL, room name, and a short-lived token scoped to that room and identity.
6. The client connects to LiveKit, publishes microphone audio, and subscribes to other participants.
7. Speaking state, mute state, connection quality, packet loss, jitter, and round-trip time come from WebRTC and LiveKit stats. The UI shows connection health from those signals.
8. Leaving the channel disconnects from the room. The API records voice session start and end for moderation and capacity review, without recording audio content.

Default voice profile from the contract: Opus, 48 kHz, mono for speech, DTX on, RED when supported, adaptive bitrate with a high-quality ceiling, echo cancellation and noise suppression in the client. Push-to-talk and voice activation are client input modes. The server does not need to know which one the user chose, except for moderation states such as server mute.

## Why SFU, not mesh, for squads

In a mesh call, every participant sends media directly to every other participant. That can work for two people and sometimes for very small groups, but upload load and connection count grow with each added person. One weak uplink can hurt the whole squad, NAT traversal has to succeed between many pairs, and moderation controls such as server mute, priority speaker, and capacity limits become harder to enforce consistently.

An SFU changes the shape. Each client sends one upstream to the SFU and receives the streams it needs. That gives the product one place to enforce room membership, observe connection quality, apply subscription policy, and scale by adding SFU nodes. The cost is real: the server location now matters for every participant, and the operator pays for bandwidth and CPU. For a gaming squad product with communities, channels, moderation, and screen share, that trade is the right default.

### Direct and host modes

SohBat should also support a hybrid path for small squads inside Iran. In direct mesh mode, clients exchange WebRTC media with each other and the SohBat API only handles accounts, room membership, and signaling. In host mode, one participant device runs an embedded SFU and the others connect to that device. Both can beat a far-away SFU when direct UDP paths work, because media stays on domestic routes.

Neither mode is magic. Iranian mobile networks and many home connections sit behind NAT or CGNAT, so inbound connections to a phone or PC often fail without hole punching or a TURN relay. Mesh multiplies upload copies as the squad grows. A host device carries aggregate upload and download, exposes its network address to peers, drains battery, and ends or degrades the call when it leaves, sleeps, or changes network.

The product rule is therefore automatic selection with honest fallback: try direct mesh for very small rooms, allow an explicit host mode on Windows first and Android later, measure RTT, jitter, and loss, and fall back to the SohBat SFU or TURN relay when direct paths fail. The user should see which path is active instead of guessing why a call is fast or broken.

## Latency budget and server location

No latency number is promised in this document. The budget below names where delay comes from so the team can measure each part instead of arguing from slogans.

| Budget item | What creates delay | How to control it |
| --- | --- | --- |
| Capture and device path | Microphone, driver, operating system audio buffer, Bluetooth headset mode | Prefer wired headsets in guidance, expose device selection, avoid extra client processing |
| Client processing | Echo cancellation, noise suppression, gain control, voice activation hangover | Keep processing purposeful and measurable, offer push-to-talk, tune hangover with real speech tests |
| Encoding | Opus frame duration and encoder settings | Use speech settings from the contract and test intelligibility under packet loss |
| Network path to SFU | Physical distance, routing, congestion, packet loss, jitter | Place the SFU close to users, prefer UDP, monitor loss and jitter per session |
| SFU forwarding | Packet handling, subscription policy, congestion control | Keep rooms small by product design, scale nodes before CPU saturation, avoid transcoding voice |
| Jitter buffer and decoding | Receiver buffering to smooth network variation | Let WebRTC adapt, surface quality state instead of hiding bad network conditions |
| Playback path | Output device, driver buffer, Bluetooth latency | Device selection and honest troubleshooting guidance |

Server location dominates the network part. A Sweden-hosted SFU will usually mean a longer path for users in Iran than an SFU inside Iran or in a nearby location with good routing to Iranian ISPs. Better code cannot remove physical distance or bad routing. The architecture therefore separates the SFU node from the API and panel. The API can live where operations are convenient. The voice node should live close to the players.

That is also why deployment is blocked on the user decision. Until the target server is known, SohBat can prove correctness locally, but it cannot prove real ping for Iranian users. Any future speed claim needs measurements from the actual client networks to the actual SFU address, including packet loss and jitter during gaming hours.

## Scaling path

Start simple, then split at measured pressure points.

1. Local and first private test: one API process, PostgreSQL, Redis, one LiveKit node, TURN, object storage.
2. Small public beta: API behind a reverse proxy with TLS, managed backups, Redis for presence and rate limits, one SFU node sized by measured room load.
3. Growth: multiple API instances with Redis-backed presence fan-out, read indexes reviewed from slow-query logs, object storage separated from the app host.
4. Voice growth: multiple LiveKit nodes, room placement by region and load, node health in the admin panel, capacity limits per community plan if plans exist.
5. Regional voice: SFU nodes near user clusters, with the API returning the right regional endpoint after authorization. Cross-region rooms need a deliberate policy because one room still has one media home unless cascading is introduced.

Do not add microservices before the monolith hurts in a measured way. The API can stay a modular monolith while the SFU scales independently, because media load and product API load grow differently.

## Security model

- Transport: HTTPS for API and panel, WSS for presence, DTLS-SRTP for WebRTC media through LiveKit and TURN.
- Authentication: hashed passwords, hashed session tokens, session expiry, logout and session revocation, rate limits on login and invite joins.
- Authorization: membership checks on every community resource, role permissions for moderation and channel management, separate admin boundary, audit log for privileged actions.
- Voice tokens: short-lived, room-scoped, identity-bound, minted only after permission checks. LiveKit API secrets stay server-side.
- TURN credentials: short-lived and per-user where the TURN deployment supports it. Static shared TURN passwords are not acceptable for production.
- Files: signed upload and download URLs, size and type limits, malware scanning decision before public file sharing, private buckets by default.
- Abuse controls: invite expiry and use limits, report flow, bans at community and platform level, slow mode, message rate limits, new-account limits if abuse appears.
- Secrets: environment or secret manager only. No real secrets in Git, docs, screenshots, or client bundles.
- Privacy: no voice recording by default. If recording ever exists, it needs explicit product consent, visible state, retention rules, and legal review.
- Client safety: escape user content, isolate Latin usernames and codes in RTL UI, validate URLs, and treat display names as untrusted text.

## Observability

Minimum signals before any public test:

- API health, request rate, error rate, latency by route, database connection pool state.
- WebSocket connection count, reconnect rate, event publish failures.
- LiveKit node health, room count, participant count, CPU, memory, network throughput, TURN relay share.
- Client-reported voice quality aggregates: round-trip time, jitter, packet loss, connection type, device class. Collect the minimum needed and make telemetry policy explicit.
- Structured logs with request ids and user or community ids where appropriate. Never log passwords, raw session tokens, LiveKit secrets, or message bodies by default.
- Alerts for API down, database down, Redis down, SFU node down, disk pressure, backup failure, and certificate expiry once TLS exists.

Dashboards should answer operational questions: can users log in, can they join voice, which node is hot, are relays spiking, and did the last deploy break joins. Vanity charts do not help during an incident.

## Backups and recovery

- PostgreSQL: scheduled base backups plus write-ahead log archiving when the deployment target supports it. Test restore into a clean environment before calling backups real.
- Object storage: versioning or lifecycle policy decided by data type. Attachments and avatars need different retention from exports and temporary uploads.
- Redis: treated as rebuildable coordination state. Presence can be rebuilt from reconnects. Rate-limit state loss is acceptable if documented.
- Configuration: infrastructure files in Git, secrets outside Git, restore runbook with the exact order for database, storage, API, SFU, and TURN.
- Backups are not verified by the existence of files. A restore drill with row counts, login test, message history test, and voice join test is the exit criterion.

## Open decisions

- Final product name usage in Latin script is SohBat. Domain and package names wait for user approval.
- Production server location, especially SFU placement relative to Iranian users.
- Whether accounts require email, phone, or username only at public launch.
- File size limits, retention, and whether attachments launch with chat or after voice is stable.
- Whether one-to-one direct calls are in scope after channel voice works.
- Recording, streaming, bots, and public discovery are out of scope until the core squad voice loop is reliable.
