<div align="center">

**English** | [فارسی](README.md)

<img src="assets/brand/sohbat-logo-lockup.png" alt="SohBat" width="520">

# SohBat 0.1

**Persian-first, low-latency voice communication for gaming squads**

Version 0.1 is **alpha and local-first**. There is no official public server, but the server panel installs on your own Linux server with one command (see "One-command server install").

</div>

---

## What is SohBat?

SohBat is a Persian RTL voice app for small gaming groups. The first registered account becomes the server admin, and only admins create communities, channels, and invite codes. Regular users join with an invite and enter the call.

Voice media does not pass through the API. The API handles accounts, membership, presence, and authorization, then mints a short-lived LiveKit token. Audio flows directly between the client and the LiveKit SFU. That separation is the foundation of SohBat's low-latency design.

> Honest latency note: good code cannot remove physical distance. For users in Iran, a nearby voice server will usually have better ping than a far-away one. Version 0.1 makes no ping claim without a real measurement on a specific network path.

## Current status

| Area | Status in 0.1 |
| --- | --- |
| Register, login, and sessions | Implemented |
| Communities, membership, and invite codes | Implemented |
| Voice and text channels | Channel creation and listing implemented |
| WebSocket presence | Implemented |
| Admin panel | Admin overview, user-role management, and recent error summaries implemented |
| LiveKit voice | Web client and local LiveKit flow implemented |
| Mute, deafen, push-to-talk, and auto mode | Implemented |
| Microphone test and call stats | Implemented; ping, jitter, packet loss, and bitrate appear only when the browser reports them |
| Smart error logging | Implemented in API, desktop, and Android |
| Desktop | Electron shell with system tray; closing the window does not end the call |
| Android | Capacitor shell, microphone foreground service, and wired web bridge; final real-device verification is still required |
| Public ready-to-use server | None; one-command install on your own server is ready |
| Full text chat and files | Planned, not complete |
| Screen share and camera | Planned |
| Direct mesh and host mode | Phase 2.5, not implemented yet |
| Production TURN for NAT/CGNAT | Planned; the local config has no TURN |

## One-command server install (compact panel)

On any Linux server, with a domain (automatic HTTPS via Caddy; recommended for browser voice):

```bash
curl -fsSL https://raw.githubusercontent.com/amirlwf/sohbat/main/install.sh | sudo bash -s -- --domain voice.example.com
```

Or IP-only (panel on `http://IP:8080`; browsers block the microphone on plain HTTP, desktop/Android apps still work):

```bash
curl -fsSL https://raw.githubusercontent.com/amirlwf/sohbat/main/install.sh | sudo bash -s -- --ip 203.0.113.10
```

The installer installs Docker if missing, generates LiveKit secrets automatically (`.env`, mode 600, in `/opt/sohbat`), starts three compact containers (panel+API, LiveKit, Caddy), and installs the CLI. The first registered account becomes admin. The panel URL is the server address to enter in the apps.

Ports: domain mode `80/tcp` + `443/tcp`, IP mode `8080/tcp`; both need `7881/tcp` and `50000-50100/udp` for voice.

CLI commands:

```bash
sohbat status     # containers and panel URL
sohbat logs       # live logs (api | voice | panel)
sohbat restart    # restart
sohbat update     # update, keeping data and secrets
sohbat backup     # back up database and config (contains secrets; keep private)
sohbat doctor     # check Docker, health, ports
sohbat url        # panel URL
sohbat uninstall  # remove containers and CLI (data kept; --purge --yes deletes all)
```

## How it works

```text
                         accounts, communities, invites, presence
Web / desktop / Android client  -------------------------------->  API + WebSocket
          |                                                                |
          |                                                                | membership check
          |                                                                | short-lived token
          |                                                                v
          +--------------------- WebRTC audio -------------------->  LiveKit SFU
                                      |
                                      +-- production TURN fallback when direct paths fail
```

There are three separate paths:

1. **API and WebSocket:** accounts, communities, channels, invites, presence, and admin views.
2. **LiveKit SFU:** receives each participant's audio and forwards it to the channel.
3. **TURN:** a future production fallback for networks where direct WebRTC fails, including some mobile and CGNAT connections.

When a user joins a call:

1. The client asks the API for a voice token for that channel.
2. The API checks the session and community membership.
3. If LiveKit is not configured, the API returns the explicit `voice_not_configured` error instead of faking a call.
4. If authorization succeeds, the client connects to the LiveKit room with a short-lived token.
5. The microphone is published as mono Opus with echo cancellation, noise suppression, auto gain, DTX, and RED.

## How do I connect?

### Read this first

Version 0.1 has no official public server, but the server address can be changed in the app. The client defaults to:

```text
http://localhost:8787
```

That means the client looks for the API on the same device. It is correct for local development on a computer, but an Android phone using `localhost` connects to itself, not to your computer.

The API address can be saved from the sign-in screen in the app; `VITE_API_URL` only sets the build-time default. For multi-user use, run the API and LiveKit on a reachable host and enter that API address in each client.

### User flow, step by step

1. Make sure the API and LiveKit are running and the client was built with the correct API address.
2. Open the web, desktop, or Android app.
3. Register or log in. The first user registered in an empty database becomes admin.
4. The admin creates a community.
5. The admin creates a voice channel inside it.
6. The admin creates an invite code and sends it to teammates. Regular users cannot create communities, channels, or invite codes.
7. Teammates join the community with that code.
8. Select the voice channel and press the join-call button.
9. Allow microphone access. Without it, the call cannot start.
10. Use auto mode or push-to-talk. Mute and deafen controls are available in the call.
11. Press leave-call to end the call. Leaving the call is different from closing the window or leaving the app.

### Background behavior

**Desktop:** Closing or minimizing the window hides SohBat in the system tray and the call keeps running. Use **Quit** in the tray menu for a full exit. The current global push-to-talk shortcut is `Control+Shift+Space`.

**Android:** A microphone foreground service and persistent call notification are implemented so the call can continue while gaming. Media still lives in the WebView, so final behavior must be verified on a real phone. Swiping the app away from Recents may kill the WebView and the call, and aggressive battery optimization can restrict the service.

## Developer quick start

Main requirement: Node.js 24 or newer for the API. Android also needs JDK 21 and Android SDK 36.

### 1. Start local LiveKit

```bash
infra/run-local-voice.sh
```

The script uses the local `.tools/livekit/livekit-server` binary and `infra/livekit.local.yaml`. If the binary is missing, it prints official installation guidance.

### 2. Start the API

In a separate terminal:

```bash
cd apps/api
npm install
export LIVEKIT_URL=ws://127.0.0.1:7880
export LIVEKIT_API_KEY="<local-dev-key>"
export LIVEKIT_API_SECRET="<local-dev-secret>"
npm run dev
```

Local development values must match `infra/livekit.local.yaml`. Take the local sample values from the repository example files and never commit real secrets. The API listens on `127.0.0.1:8787` by default.

Health check:

```bash
curl http://127.0.0.1:8787/health
```

### 3. Start the web client

In a third terminal:

```bash
cd apps/web
npm install
npm run dev
```

Open the address Vite prints. If the API runs elsewhere, create `.env.local` before starting:

```bash
VITE_API_URL=http://localhost:8787
```

### 4. Test a two-person call

Use two browsers, two browser profiles, or two accounts. Both users must belong to the same community and join the same voice channel. Check audio, mute, deafen, push-to-talk, leaving, and rejoining.

More detail: [docs/LOCAL-VOICE.md](docs/LOCAL-VOICE.md)

## Desktop

```bash
cd apps/desktop
npm install
npm start
```

This builds the web client first, then launches Electron. The API is not bundled and must run separately.

Build packages:

```bash
npm run dist:linux
npm run dist:win
npm run pack
```

Building Windows targets on Linux requires Wine; otherwise build on Windows or a Windows CI runner. See [apps/desktop/README.md](apps/desktop/README.md).

## Android

Build the web client, sync it into Capacitor, then build the debug APK:

```bash
cd apps/android
npm install
npm --prefix ../web run build
npx cap sync android
cd android
./gradlew assembleDebug
```

Debug APK output:

```text
apps/android/android/app/build/outputs/apk/debug/app-debug.apk
```

See [apps/android/README.md](apps/android/README.md) for permissions, background service behavior, and WebView limits.

## Environment variables

### API

| Variable | Default or example | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | API port |
| `HOST` | `127.0.0.1` | API listen address |
| `DATABASE_PATH` | `./data/sohbat.sqlite` | Local SQLite database path |
| `LIVEKIT_URL` | empty | LiveKit WebSocket URL; required for voice |
| `LIVEKIT_API_KEY` | empty | LiveKit key; server-side only |
| `LIVEKIT_API_SECRET` | empty | LiveKit secret; server-side only, never in client or Git |
| `LOG_LEVEL` | `info` | Minimum log level |
| `LOG_FILE` | `./logs/sohbat-api.log` | Rotating log file; `none` disables file logging |
| `LOG_MAX_BYTES` | `5242880` | Maximum size per log file |
| `LOG_MAX_FILES` | `5` | Rotated files kept |
| `LOG_STDOUT` | `true` | Write logs to stdout |

### Web

| Variable | Default | Purpose |
| --- | --- | --- |
| `VITE_API_URL` | `http://localhost:8787` | Default API address at build time; users can change it in the app |

Example files: [apps/api/.env.example](apps/api/.env.example), [apps/web/.env.example](apps/web/.env.example), and [infra/.env.example](infra/.env.example).

## Local ports

| Port | Purpose |
| --- | --- |
| `8787/tcp` | API and presence WebSocket |
| `5173/tcp` | Vite dev server, if the port is free |
| `7880/tcp` | Local LiveKit WebSocket and API |
| `7881/tcp` | WebRTC media over TCP for local testing |
| `50000-50100/udp` | WebRTC media UDP range for local testing |

The local LiveKit config is for localhost and has no TLS or TURN. Do not use it directly as a public-server configuration.

## Project structure

```text
sohbat/
  apps/
    api/       API, presence WebSocket, LiveKit tokens, smart logging
    web/       Persian web client and admin view
    desktop/   Electron shell, system tray, background call behavior
    android/   Capacitor shell and Android foreground service
  assets/
    brand/     SohBat logo and icon assets
  docs/        Architecture, roadmap, contract, logging, local voice testing
  infra/       Local LiveKit config, runner script, environment examples
```

## Tests

```bash
cd apps/api && npm test && npm run build
cd ../web && npm test && npm run build
cd ../desktop && npm run check
```

The current Android check is building the debug APK; it does not replace a real-device call test.

## Smart logging and privacy

The API writes structured JSON logs and assigns a `requestId` to each request so a user-visible error can be traced in server logs. Repeated errors are deduplicated for admins:

```text
GET /api/admin/errors?limit=50
```

Passwords, session tokens, LiveKit tokens, keys, Authorization headers, cookies, invite codes, and raw request bodies must not enter logs; the logger redacts them. Desktop and Android logs stay on the device, are size-bounded, and rotate.

Full detail: [docs/LOGGING.md](docs/LOGGING.md)

## Troubleshooting

| Problem | Likely cause | Fix |
| --- | --- | --- |
| `voice_not_configured` | One of the three LiveKit API variables is missing | Set `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET`, then restart the API |
| Login fails | Wrong API address or API is not running | Check the in-app server address and test `GET /health` |
| `localhost` fails on a phone | The phone connects to itself, not your computer | Enter a reachable API address in the app; no official public server exists yet |
| Microphone permission denied | Browser or OS permission was rejected | Allow microphone access in site or app settings and rejoin |
| In call but no audio | Muted mic, deafened output, or blocked autoplay | Check mute/deafen and press the enable-audio button if it appears |
| Call fails on mobile internet | NAT/CGNAT blocks direct media and production TURN is not deployed | Test another network; the complete fix requires TURN deployment |
| Android background call stops | Battery optimization, Recents swipe, or WebView limits | Check the call notification, relax battery restrictions, and do not swipe the app away |
| Closing desktop window does not quit | Intentional tray behavior | Use Quit in the tray menu |
| Call stats show dashes | The browser did not report that WebRTC value | No number is invented; wait a few seconds or try another browser/network |

## Security

- Passwords are hashed with Argon2id.
- Raw session tokens are not stored in the database.
- Voice tokens are short-lived, room-scoped, and minted only after membership checks.
- LiveKit key and secret must stay server-side.
- Real deployment requires HTTPS/WSS, real secrets, firewall rules, TURN with short-lived credentials, backups, and monitoring.
- Never use local sample values in production.

## Roadmap

- **Phase 2.5:** Direct mesh for very small groups and host mode, with visible real path and SFU/TURN fallback.
- **Phase 3:** Full text chat and files.
- **Phase 4:** Screen share and camera.
- **Phase 5:** Deeper admin and moderation.
- **Later:** Hardening, load tests, deployment pack, and a voice node near users.

See [docs/ROADMAP.md](docs/ROADMAP.md) for phase exit criteria and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for architecture.

## Contributing

Read the phase 1 contract in [docs/CONTRACT.md](docs/CONTRACT.md) and the design direction in [DESIGN.md](DESIGN.md) before changing behavior. Changes need tests. Do not add speed or feature claims to the README without real verification. Never commit secrets, tokens, `.env` files, local databases, or user logs.

## License

There is currently no `LICENSE` file in the repository root. Until the project owner adds a specific license, ask the owner for permission before using, copying, or distributing the code.
