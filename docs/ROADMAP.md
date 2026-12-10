# SohBat roadmap

Local development only until the deployment phase is unblocked by the user. Each phase ends with exit criteria. A phase is not done because screens exist. It is done when the listed behavior is tested.

## Phase 0: Foundation

Goal: agree on the product boundary before code spreads.

- Persian-first product summary and no-deploy rule in `README.md`.
- Architecture, data model, and roadmap documents.
- Design direction in `../DESIGN.md`: warm night-room identity, saffron speaking state, Vazirmatn, RTL shell, phone layout with large call controls.
- Phase 1 contract in `CONTRACT.md`.
- Local infrastructure files for PostgreSQL, Redis, LiveKit, and MinIO.

Exit criteria:

- A new contributor can explain what SohBat is, what is local only, and why deployment is blocked.
- The phase 1 API, realtime events, and voice token boundary are written down.
- No document promises a ping, user count, or launch date without evidence.

## Phase 1: Accounts and communities

Goal: the smallest useful product loop without real media quality claims.

- Register, login, current user, session handling.
- Create community, list joined communities, owner membership.
- Create text and voice channels with position ordering.
- Create invite, join by invite, invite expiry.
- WebSocket presence snapshot, join and leave events, ping and pong.
- Admin overview for users, communities, channels, and online count.
- Voice token endpoint returns a real LiveKit token when configured and the contract error when voice is not configured.

Exit criteria:

- Two local accounts can register, one creates a community and channels, the other joins by invite.
- Presence updates without page refresh.
- Non-members cannot list channels, create channels, create invites, or mint voice tokens for a community.
- Admin overview rejects normal users.
- API tests cover auth failure, membership failure, invite expiry, and voice-not-configured behavior.

## Phase 2: Voice MVP

Goal: a squad can actually talk while gaming.

- LiveKit room join from voice channels.
- Microphone publish, remote audio playback, speaking indicators.
- Mute, deafen, leave, reconnect state, device selection for microphone and speaker where the browser allows it.
- Push-to-talk and voice activation modes in the web client.
- Echo cancellation, noise suppression, and automatic gain control settings with honest labels.
- Per-user volume control.
- Connection quality display from WebRTC stats: round-trip time, jitter, packet loss, relay or direct path when available.
- Server mute and channel capacity checks enforced by the API and reflected in the client.

Exit criteria:

- Two or more local clients join the same voice channel and hear each other.
- Mute and deafen states are visible to the user and consistent for other participants where the product promises it.
- Leaving and rejoining does not duplicate participants.
- A dropped network connection shows a reconnecting state and recovers or fails clearly.
- Voice quality is measured in a real test session. Notes record network type, server location, and observed stats. No marketing number is derived from a localhost test.

## Phase 2.5: Direct and host voice modes

Goal: small squads in Iran can avoid a far media server when their own connections allow it.

- Direct WebRTC mesh for very small rooms, with API signaling and membership checks.
- Explicit host mode: one Windows device first, Android later, runs an embedded SFU for the room.
- NAT and CGNAT detection, STUN, UDP hole punching where possible, and TURN or SFU fallback when direct paths fail.
- Path display in the call UI: direct, host, relay, or server, with measured RTT, jitter, and packet loss.
- Host handover or clear call end when the host leaves; battery, heat, upload, and IP exposure warnings before hosting.

Exit criteria:

- Two to five clients on different Iranian ISPs can test direct mode and see the real path and stats.
- A failed direct path falls back without losing the room.
- Host mode never starts silently and never claims to be faster without measurements.

## Phase 3: Chat and files

Goal: text communication that survives refresh, reconnect, and normal abuse.

- Channel message history with cursor pagination.
- Send, edit, delete, reply, reactions, mentions, unread state.
- Direct messages only if product scope confirms them in this phase.
- Attachment upload through signed URLs, image preview, file download, size and type limits.
- Typing indicators and message realtime events with offline refetch reconciliation.
- Search inside a community with permission-aware results.
- Slow mode, message rate limits, and attachment ownership checks.

Exit criteria:

- Messages persist after refresh and appear for other members without refresh.
- A client that was offline refetches missed history and does not duplicate messages.
- Users cannot read or post in channels they do not belong to.
- Oversized or disallowed files are rejected before they become message attachments.
- Deleted and edited messages behave according to the written policy.

## Phase 4: Screen share and camera

Goal: visual sharing without damaging the voice-first experience.

- Camera publish and subscribe with device selection.
- Screen share with browser picker, stop sharing state, and viewer layout.
- Simulcast or adaptive subscription policy where LiveKit and clients support it.
- Priority speaker and focused share layout.
- Bandwidth and quality settings that degrade video before harming voice.
- Permission rules for who may share in a channel.

Exit criteria:

- A user can share screen and camera separately and stop each cleanly.
- Viewers can choose a focused stream without losing voice controls.
- Turning video off releases devices and removes tiles for other participants.
- Voice remains usable while screen share is active in a local multi-client test.
- Unsupported browsers show a clear limitation message instead of a dead button.

## Phase 5: Admin and moderation

Goal: the operator can run the service and community owners can keep rooms usable.

- Admin panel for users, communities, channels, invites, reports, bans, nodes, and audit log.
- Community roles and permissions: owner, admin, moderator, member, custom roles if needed.
- Kick, ban, timeout, server mute, channel lock, invite revocation.
- Report flow from message, user, and voice channel context.
- Audit records for privileged actions with actor, target, reason, and time.
- Feature flags for risky or staged features.
- Node health view for API, database, Redis, LiveKit, TURN, and storage.

Exit criteria:

- A moderator can act on a report and the action is visible in audit history.
- Banned users cannot rejoin through an old invite.
- Role changes take effect without requiring the target user to guess why access changed.
- Admin actions require admin authorization and are rejected for normal users in tests.
- The panel shows empty, loading, and error states for its data views.

## Phase 6: Windows app

Goal: gaming features the browser cannot honestly provide.

- Native Windows shell decision recorded before build: Tauri, Electron, or another stack with reasons tied to size, hotkeys, overlay, and update flow.
- Global push-to-talk that works while a game has focus.
- In-game overlay or always-on-top mini voice panel with speaking state.
- Tray behavior, start with Windows option, device routing, update channel.
- Crash reporting with user consent and a clear privacy note.
- Installer and uninstaller tested on a clean Windows machine or VM.

Exit criteria:

- Push-to-talk works while another full-screen or borderless game window has focus.
- Overlay does not steal focus during normal play.
- The app reconnects after sleep, network change, and device unplug with clear state.
- Installer, update, and uninstall paths are tested and documented.
- CPU and memory use are measured during a voice session beside a game. Results are recorded with hardware details.

## Phase 7: Android app

Goal: voice that survives real phone behavior.

- Native Android or cross-platform decision recorded before build, with background call behavior as the deciding factor.
- Login, communities, channels, chat, voice join, mute, deafen, speaker and Bluetooth routing.
- Foreground service for active voice, notification controls, permission flows for microphone and notifications.
- Push notifications for mentions and invites, with a provider decision that works for target users.
- Battery and data use measurement during voice sessions.

Exit criteria:

- Voice continues with the screen off and while switching apps, within Android platform rules.
- Notification controls can mute and leave without opening the full app.
- Bluetooth and wired headset routing changes do not kill the call.
- Permission denial states explain what is blocked and how to fix it.
- A physical device test is recorded. Emulator-only success is not enough.

## Phase 8: Hardening and load tests

Goal: prove limits before users find them.

- Threat model for auth, invites, file upload, admin actions, voice tokens, TURN abuse, and spam.
- Dependency and secret scanning in CI.
- Rate limits, lockouts, and abuse tests for login, register, invite join, message send, and token minting.
- Load tests for API, WebSocket presence, message fan-out, and voice room joins.
- SFU capacity test with synthetic participants and recorded CPU, memory, bandwidth, packet loss, and join failure rate.
- Backup restore drill for PostgreSQL and object storage.
- Accessibility pass for keyboard use, focus visibility, contrast, reduced motion, and RTL layout.
- Persian copy review for error states and moderation actions.

Exit criteria:

- Known capacity limits are written with test conditions, not guessed.
- Restore drill succeeds in a clean local or staging environment.
- Critical security findings are fixed or explicitly accepted by the user with a reason.
- Load test reports name the bottleneck and the next scaling step.
- No production secret exists in Git history, docs, or client bundles.

## Phase 9: Deployment pack

Status: blocked.

This phase does not start until the user provides the target IP address and SSH key and confirms the server may be used. Sweden servers are not to be touched under the current instruction. No other server is to be used either.

Planned work after unblock:

- Server inventory and operating system check.
- Domain and TLS decision.
- Production Docker Compose or systemd units, separated by component.
- Reverse proxy, firewall rules, TURN ports, LiveKit UDP and TCP ports, backup schedule, log rotation.
- Secret generation on the server or through a secret manager. Secrets are not pasted into chat or committed.
- Migration run, smoke tests, voice join test from outside the server network, rollback plan.
- Monitoring and alert routing.
- Written runbook for restart, backup, restore, certificate renewal, and node replacement.

Exit criteria:

- A user outside the server network can register, join a community, enter voice, and be heard.
- Admin panel is reachable only through the intended protected path.
- Backups run and one restore is tested.
- Firewall exposes only intended ports.
- Rollback steps are written before the first public invite is sent.

## Later candidates

These are not promised phases. They enter the roadmap only after the core loop is reliable and the user chooses them.

- Public community discovery.
- Bots and integrations.
- Voice recording or streaming.
- Paid plans and billing.
- iOS app.
- End-to-end encrypted direct messages or voice, with a separate threat model because SFU features and moderation change under true end-to-end encryption.
