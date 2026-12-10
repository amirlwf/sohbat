# SohBat API

Phase 1 local backend for SohBat. It implements the contract in `../../docs/CONTRACT.md` with Fastify, TypeScript, SQLite, Argon2id password hashing, hashed opaque session tokens, WebSocket presence, and a LiveKit token boundary.

## Local commands

```bash
npm install
npm run dev
npm test
npm run build
npm start
```

The API listens on `127.0.0.1:8787` by default. SQLite data is stored at `./data/sohbat.sqlite` unless `DATABASE_PATH` is set.

Voice token minting stays disabled with HTTP 503 `voice_not_configured` until all three variables are present:

```bash
LIVEKIT_URL=ws://127.0.0.1:7880
LIVEKIT_API_KEY=...
LIVEKIT_API_SECRET=...
```

Do not commit real secrets. Media is handled by LiveKit, never by this API.

## Smart error logging

The API writes structured JSON logs to stdout and `./logs/sohbat-api.log` by default, with rotation and recursive redaction of passwords, tokens, invite codes, authorization headers, and secrets. Error responses include `requestId` for tracing. Admins can read deduplicated recent error summaries from `GET /api/admin/errors?limit=50`.

See `../../docs/LOGGING.md` for the format, environment variables, privacy rules, and future client error-report contract.
